import type {
  ContentReader,
  ContentReading,
  DrawnImage,
  ImageShrinker,
  ShrinkableContentType,
} from '@knowledge/core';
import { type Env, httpUrlFromEnv } from '../env.js';
import { postFile } from '../isolated/server.js';
import { realTimers, type Timers } from '../timers.js';
import { READ_TIMEOUT_MS, WorkerContentReader } from './pdf.js';
import {
  type ImageMessage,
  type ReadingMessage,
  SHRINK_WIDTH_HEADER,
  UNREADABLE_STATUS,
} from './reader-server.js';

/**
 * 1 件の応答を待つ上限。ジョブ処理だけが起動し直すと、サーバーは前に受け取った 1 件を読み終えてから読むので、
 * その 1 件が上限まで掛かっても待てる長さにする
 */
export const READER_TIMEOUT_MS = READ_TIMEOUT_MS * 2 + 30_000;

/** 応答の大きさの上限（バイト）。上限まで入った文字（CONTENT_TEXT_MAX）を JSON で逃がした大きさと、表紙が入る */
const MAX_RESPONSE_BYTES = 32 * 1024 ** 2;

/** 数の上限。PostgreSQL の integer に入らないと、保存が失敗し続け、いつまでも読み直す */
const MAX_INTEGER = 2 ** 31 - 1;
const isSize = (value: unknown): value is number =>
  Number.isInteger(value) && Number(value) > 0 && Number(value) <= MAX_INTEGER;

/** 応答の JSON。読めなければ null。形は信じずに、読む側が項目ごとに確かめる */
function parseJson<Message>(body: Uint8Array): Partial<Message> | null {
  try {
    return JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
}

/** 応答の画像。決めた形でなければ null */
function toImage(message: Partial<ImageMessage> | null | undefined): DrawnImage | null {
  const { base64, width, height } = message ?? {};
  if (!isSize(width) || !isSize(height) || typeof base64 !== 'string') return null;
  return { bytes: new Uint8Array(Buffer.from(base64, 'base64')), width, height };
}

/** 応答の本文を読んだ結果にする。決めた形でなければ null */
function parseReading(body: Uint8Array): ContentReading | null {
  const message = parseJson<ReadingMessage>(body);
  if (typeof message?.text !== 'string') return null;
  const { text } = message;
  if (message.pdf === null) return { text, pdf: null };
  const pageCount = message.pdf?.pageCount;
  const cover = toImage(message.pdf?.cover);
  return isSize(pageCount) && cover ? { text, pdf: { pageCount, cover } } : null;
}

/**
 * 別のコンテナで動く、添付ファイルを読むサーバー（reader-server.ts）に読ませる。
 * サーバーは、開いたファイルに乗っ取られているかもしれないので、応答の時間・大きさ・形を確かめる。
 * いくつものジョブ（中身を読む・変換した PDF の表紙を作る・写真を小さくする）から呼ばれても 1 件ずつ送る。一緒に送ると、サーバーが落ちたときに、
 * まだ読んでいなかったファイルまで途中で切れたと数えてしまう
 */
export class HttpContentReader implements ContentReader, ImageShrinker {
  private previous: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly url: string,
    private readonly timers: Timers = realTimers,
  ) {}

  read(bytes: Uint8Array, contentType: string): Promise<ContentReading | 'interrupted' | null> {
    return this.inTurn(() => this.send(bytes, { 'content-type': contentType }, parseReading));
  }

  shrink(
    bytes: Uint8Array,
    contentType: ShrinkableContentType,
    width: number,
  ): Promise<DrawnImage | 'interrupted' | null> {
    const headers = { 'content-type': contentType, [SHRINK_WIDTH_HEADER]: `${width}` };
    return this.inTurn(() =>
      this.send(bytes, headers, (body) => toImage(parseJson<ImageMessage>(body))),
    );
  }

  private inTurn<Result>(send: () => Promise<Result>): Promise<Result> {
    const result = this.previous.then(send);
    this.previous = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private async send<Result>(
    bytes: Uint8Array,
    headers: Record<string, string>,
    parse: (body: Uint8Array) => Result | null,
  ): Promise<Result | 'interrupted' | null> {
    const reply = await postFile(
      this.url,
      // ストレージから読んだ中身は SharedArrayBuffer でない
      { headers, body: bytes as Uint8Array<ArrayBuffer> },
      { timeoutMs: READER_TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES, timers: this.timers },
    );
    if (reply === 'interrupted') return reply;
    if (reply.status === UNREADABLE_STATUS) return null;
    if (reply.status !== 200) {
      throw new Error(`添付ファイルを読むサーバーが ${reply.status} を返した`);
    }
    return (reply.body && parse(reply.body)) ?? 'interrupted';
  }
}

/** 環境変数（CONTENT_READER_URL）で決めた読むサーバーを使う。空なら、このプロセスの中で読む（手元の開発用） */
export const contentReaderFromEnv = (env: Env): ContentReader & ImageShrinker =>
  env.CONTENT_READER_URL?.trim()
    ? new HttpContentReader(httpUrlFromEnv(env, 'CONTENT_READER_URL'))
    : new WorkerContentReader();
