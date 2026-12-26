import type { ContentReader, ContentReading } from '@knowledge/core';
import { type Env, httpUrlFromEnv } from '../env.js';
import { isDropped, readUpTo, whenReachable } from '../isolated/server.js';
import { realTimers, type Timers } from '../timers.js';
import { READ_TIMEOUT_MS, WorkerContentReader } from './pdf.js';
import { type ReadingMessage, UNREADABLE_STATUS } from './reader-server.js';

/**
 * 1 件の応答を待つ上限。ジョブ処理は 2 つのジョブ（中身を読む・変換した PDF の表紙を作る）から同時に送り、サーバーは 1 件ずつ読むので、
 * 前の 1 件が上限まで掛かっても待てる長さにする
 */
export const READER_TIMEOUT_MS = READ_TIMEOUT_MS * 2 + 30_000;

/** 応答の大きさの上限（バイト）。上限まで入った文字（CONTENT_TEXT_MAX）を JSON で逃がした大きさと、表紙が入る */
const MAX_RESPONSE_BYTES = 32 * 1024 ** 2;

const isSize = (value: unknown): value is number => Number.isInteger(value) && Number(value) > 0;

/** 応答の本文を読んだ結果にする。決めた形でなければ null */
function parseReading(body: Uint8Array): ContentReading | null {
  let message: Partial<ReadingMessage> | null;
  try {
    message = JSON.parse(new TextDecoder().decode(body));
  } catch {
    return null;
  }
  if (typeof message?.text !== 'string') return null;
  // 保存が失敗し続けないよう、PostgreSQL の text に入らない NUL は、受け取った側でも除く
  const text = message.text.replaceAll('\u0000', '');
  if (message.pdf === null) return { text, pdf: null };
  const { pageCount, cover } = message.pdf ?? {};
  if (!isSize(pageCount) || !isSize(cover?.width) || !isSize(cover.height)) return null;
  if (typeof cover.base64 !== 'string') return null;
  const bytes = new Uint8Array(Buffer.from(cover.base64, 'base64'));
  return { text, pdf: { pageCount, cover: { bytes, width: cover.width, height: cover.height } } };
}

/**
 * 別のコンテナで動く、添付ファイルを読むサーバー（reader-server.ts）に読ませる。
 * サーバーは、開いたファイルに乗っ取られているかもしれないので、応答の時間・大きさ・形を確かめる
 */
export class HttpContentReader implements ContentReader {
  constructor(
    private readonly url: string,
    private readonly timers: Timers = realTimers,
  ) {}

  read(bytes: Uint8Array, contentType: string) {
    return whenReachable(() => this.request(bytes, contentType), this.timers);
  }

  private async request(
    bytes: Uint8Array,
    contentType: string,
  ): Promise<ContentReading | 'interrupted' | null> {
    const controller = new AbortController();
    const timer = this.timers.setTimeout(() => controller.abort(), READER_TIMEOUT_MS);
    try {
      const response = await fetch(this.url, {
        method: 'POST',
        headers: { 'content-type': contentType },
        // ストレージから読んだ中身は SharedArrayBuffer でない
        body: bytes as Uint8Array<ArrayBuffer>,
        redirect: 'error',
        signal: controller.signal,
      });
      if (response.ok) {
        const body = await readUpTo(response, MAX_RESPONSE_BYTES);
        return (body && parseReading(body)) ?? 'interrupted';
      }
      await response.body?.cancel();
      if (response.status === UNREADABLE_STATUS) return null;
      throw new Error(`添付ファイルを読むサーバーが ${response.status} を返した`);
    } catch (error) {
      if (controller.signal.aborted || isDropped(error)) return 'interrupted';
      throw error;
    } finally {
      this.timers.clearTimeout(timer);
    }
  }
}

/** 環境変数（CONTENT_READER_URL）で決めた読むサーバーを使う。空なら、このプロセスの中で読む（手元の開発用） */
export const contentReaderFromEnv = (env: Env): ContentReader =>
  env.CONTENT_READER_URL?.trim()
    ? new HttpContentReader(httpUrlFromEnv(env, 'CONTENT_READER_URL'))
    : new WorkerContentReader();
