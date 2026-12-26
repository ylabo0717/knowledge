import type { ContentReader, ContentReading } from '@knowledge/core';
import { type Env, httpUrlFromEnv } from '../env.js';
import { postFile } from '../isolated/server.js';
import { realTimers, type Timers } from '../timers.js';
import { READ_TIMEOUT_MS, WorkerContentReader } from './pdf.js';
import { type ReadingMessage, UNREADABLE_STATUS } from './reader-server.js';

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

/** 応答の本文を読んだ結果にする。決めた形でなければ null */
function parseReading(body: Uint8Array): ContentReading | null {
  let message: Partial<ReadingMessage> | null;
  try {
    message = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  if (typeof message?.text !== 'string') return null;
  const { text } = message;
  if (message.pdf === null) return { text, pdf: null };
  const { pageCount, cover } = message.pdf ?? {};
  if (!isSize(pageCount) || !isSize(cover?.width) || !isSize(cover.height)) return null;
  if (typeof cover.base64 !== 'string') return null;
  const bytes = new Uint8Array(Buffer.from(cover.base64, 'base64'));
  return { text, pdf: { pageCount, cover: { bytes, width: cover.width, height: cover.height } } };
}

/**
 * 別のコンテナで動く、添付ファイルを読むサーバー（reader-server.ts）に読ませる。
 * サーバーは、開いたファイルに乗っ取られているかもしれないので、応答の時間・大きさ・形を確かめる。
 * 2 つのジョブ（中身を読む・変換した PDF の表紙を作る）から呼ばれても 1 件ずつ送る。一緒に送ると、サーバーが落ちたときに、
 * まだ読んでいなかったファイルまで途中で切れたと数えてしまう
 */
export class HttpContentReader implements ContentReader {
  private previous: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly url: string,
    private readonly timers: Timers = realTimers,
  ) {}

  read(bytes: Uint8Array, contentType: string): Promise<ContentReading | 'interrupted' | null> {
    const reading = this.previous.then(() => this.send(bytes, contentType));
    this.previous = reading.then(
      () => {},
      () => {},
    );
    return reading;
  }

  private async send(
    bytes: Uint8Array,
    contentType: string,
  ): Promise<ContentReading | 'interrupted' | null> {
    const reply = await postFile(
      this.url,
      // ストレージから読んだ中身は SharedArrayBuffer でない
      { headers: { 'content-type': contentType }, body: bytes as Uint8Array<ArrayBuffer> },
      { timeoutMs: READER_TIMEOUT_MS, maxBytes: MAX_RESPONSE_BYTES, timers: this.timers },
    );
    if (reply === 'interrupted') return reply;
    if (reply.status === UNREADABLE_STATUS) return null;
    if (reply.status !== 200) {
      throw new Error(`添付ファイルを読むサーバーが ${reply.status} を返した`);
    }
    return (reply.body && parseReading(reply.body)) ?? 'interrupted';
  }
}

/** 環境変数（CONTENT_READER_URL）で決めた読むサーバーを使う。空なら、このプロセスの中で読む（手元の開発用） */
export const contentReaderFromEnv = (env: Env): ContentReader =>
  env.CONTENT_READER_URL?.trim()
    ? new HttpContentReader(httpUrlFromEnv(env, 'CONTENT_READER_URL'))
    : new WorkerContentReader();
