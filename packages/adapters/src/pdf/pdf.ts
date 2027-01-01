import { Worker } from 'node:worker_threads';
import {
  type ContentReader,
  type ContentReading,
  type DrawnImage,
  type ImageShrinker,
  isReadableContentType,
  isShrinkableContentType,
  type ReadableContentType,
  type ShrinkableContentType,
} from '@knowledge/core';
import { discardWorker } from '../discard-worker.js';
import { realTimers, type Timers } from '../timers.js';

/** 1 件を読む時間の上限。100 MiB・数百ページの PDF も読みきれる長さにする */
export const READ_TIMEOUT_MS = 120_000;

/**
 * 1 件を読むあいだに増えてよいプロセスのメモリー（バイト）。画像やページの中身は圧縮されていて、数 MB のファイルでも数 GB に
 * 広がりうる。広がった分は V8 のヒープの外にあり、スレッドの resourceLimits では止まらないので、プロセスの使用量を見て止める
 */
const MAX_MEMORY_GROWTH = 2 * 1024 ** 3;
/** メモリーの使用量を見る間隔 */
const MEMORY_CHECK_MS = 100;

const PDF_WORKER = new URL('./pdf-worker.ts', import.meta.url);
const IMAGE_WORKER = new URL('./image-worker.ts', import.meta.url);
const DOCUMENT_WORKER = new URL('./document-worker.ts', import.meta.url);

/** 種類ごとの、読む本体（worker スレッドで動くファイル） */
const WORKERS: Record<ReadableContentType, URL> = {
  'application/pdf': PDF_WORKER,
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': DOCUMENT_WORKER,
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': DOCUMENT_WORKER,
  'text/html': DOCUMENT_WORKER,
  'text/plain': DOCUMENT_WORKER,
};

/**
 * 添付ファイルの中身を、種類ごとの本体（WORKERS）を worker スレッドで動かして読む。写真を小さくするのも同じ仕組みで動かす（IMAGE_WORKER）。悪意のあるファイルでジョブ処理のイベントループと
 * メモリーを道連れにしないよう、1 件ごとにスレッドを作って読み終えたら捨てる。
 * 時間とメモリーの上限は読み始めてから数え、超えたらスレッドを止めて、読めなかったと null を返す。読み始めたあとにスレッドが落ちても null。
 * スレッドを起動できない（読む処理の読み込みに失敗した）ときは、ファイルのせいではないので reject する
 */
export class WorkerContentReader implements ContentReader, ImageShrinker {
  private readonly timeoutMs: number;
  private readonly maxMemoryGrowth: number;
  private readonly memoryUsed: () => number;
  private readonly timers: Timers;
  private readonly workerUrl: URL | undefined;

  constructor({
    timeoutMs = READ_TIMEOUT_MS,
    maxMemoryGrowth = MAX_MEMORY_GROWTH,
    memoryUsed = () => process.memoryUsage.rss(),
    timers = realTimers,
    workerUrl,
  }: {
    timeoutMs?: number;
    maxMemoryGrowth?: number;
    /** テストがメモリーの使用量を決めるときに差し替える */
    memoryUsed?: () => number;
    /** テストが時間の上限を手で進めるときに差し替える */
    timers?: Timers;
    /** テストが読む代わりのスレッド（testing/blocking-worker.ts）を使うときに差し替える */
    workerUrl?: URL;
  } = {}) {
    this.timeoutMs = timeoutMs;
    this.maxMemoryGrowth = maxMemoryGrowth;
    this.memoryUsed = memoryUsed;
    this.timers = timers;
    this.workerUrl = workerUrl;
  }

  async read(bytes: Uint8Array, contentType: string): Promise<ContentReading | null> {
    if (!isReadableContentType(contentType)) throw new Error(`${contentType} の中身は読みません`);
    return this.run<ContentReading>(WORKERS[contentType], contentType, bytes);
  }

  async shrink(
    bytes: Uint8Array,
    contentType: ShrinkableContentType,
    width: number,
  ): Promise<DrawnImage | null> {
    // 送ってきた種類を信じずに確かめる（reader-server.ts）
    if (!isShrinkableContentType(contentType)) throw new Error(`${contentType} は小さくしません`);
    return this.run<DrawnImage>(IMAGE_WORKER, width, bytes);
  }

  /** 本体のスレッドを 1 つ起動して bytes を渡し、返したものを返す */
  private run<Result>(url: URL, data: unknown, bytes: Uint8Array): Promise<Result | null> {
    const worker = new Worker(this.workerUrl ?? url, { workerData: data });
    return new Promise<Result | null>((resolve, reject) => {
      // 読み始める（ready が届く）と時間の上限のタイマーを入れる。入れる前の失敗は起動の失敗
      let timer: unknown = null;
      let memoryTimer: unknown = null;
      const stop = () => {
        if (timer !== null) this.timers.clearTimeout(timer);
        if (memoryTimer !== null) this.timers.clearTimeout(memoryTimer);
        worker.removeAllListeners();
        discardWorker(worker);
      };
      const finish = (result: Result | null) => {
        stop();
        resolve(result);
      };
      const failed = (error: unknown) => {
        if (timer !== null) {
          finish(null);
          return;
        }
        stop();
        reject(new Error('添付ファイルを読むスレッドを起動できませんでした', { cause: error }));
      };
      const watchMemory = (limit: number) => {
        memoryTimer = this.timers.setTimeout(() => {
          if (this.memoryUsed() > limit) finish(null);
          else watchMemory(limit);
        }, MEMORY_CHECK_MS);
      };
      worker.on('message', (message: 'ready' | Result | null) => {
        if (message !== 'ready') {
          finish(message);
          return;
        }
        timer = this.timers.setTimeout(() => finish(null), this.timeoutMs);
        watchMemory(this.memoryUsed() + this.maxMemoryGrowth);
        worker.postMessage(bytes);
      });
      worker.on('error', failed);
      worker.on('exit', failed);
    });
  }
}
