import { Worker } from 'node:worker_threads';
import type { SecretFinding, SecretScan, SecretScanner } from '@knowledge/core';
import { realTimers, type Timers } from '../timers.js';

/** 1 回の検査の時間の上限。ふつうのノート（数十 KB）は 0.1 秒ほどで終わる */
const SCAN_TIMEOUT_MS = 3000;

const INCOMPLETE: SecretScan = { findings: [], complete: false };

/**
 * Gitleaks の既定のルールで本文を調べる（中身は gitleaks-worker.ts）。
 * 正規表現を JavaScript で動かすので、キーワードを並べた長い本文では数十秒かかる。
 * API のイベントループを止めないよう、検査は worker スレッドで 1 件ずつ動かし、
 * 時間の上限を超えたらスレッドを止めて作り直し、調べきれなかったと返す。
 * 上限は頼まれたときから数える。前の重い検査を待つうちに過ぎたら、調べずに調べきれなかったと返す。
 * ルールを読み込んでいる途中（0.4 秒ほど）のスレッドは、時間切れでも止めない。止めると、作り直しのたびに時間切れが続く
 */
export class GitleaksSecretScanner implements SecretScanner {
  /** ルールを読み込み終えた worker。時間切れで止めたら、すぐに次を作り始める */
  private worker: Promise<Worker> | null = null;
  /** 前の検査が終わるのを待つ鎖。検査は 1 件ずつ */
  private queue: Promise<unknown> = Promise.resolve();

  private readonly timeoutMs: number;
  private readonly timers: Timers;
  private readonly workerUrl: URL;

  constructor({
    timeoutMs = SCAN_TIMEOUT_MS,
    timers = realTimers,
    workerUrl = new URL('./gitleaks-worker.ts', import.meta.url),
  }: {
    timeoutMs?: number;
    /** テストが時計と時間の上限を手で進めるときに差し替える */
    timers?: Timers;
    /** テストが検査の代わりのスレッド（testing/blocking-worker.ts）を使うときに差し替える */
    workerUrl?: URL;
  } = {}) {
    this.timeoutMs = timeoutMs;
    this.timers = timers;
    this.workerUrl = workerUrl;
  }

  scan(text: string): Promise<SecretScan> {
    const deadline = this.timers.now() + this.timeoutMs;
    const result = this.queue.then(() => this.run(text, deadline));
    this.queue = result.catch(() => undefined);
    return result;
  }

  /** worker スレッドを止める。テストの後片付けに使う（待っていない worker はプロセスの終了を止めない） */
  async close(): Promise<void> {
    const worker = this.worker;
    this.worker = null;
    await (await worker?.catch(() => null))?.terminate();
  }

  /** worker を作り、ルールを読み込み終えるのを待つ */
  private spawn(): Promise<Worker> {
    const worker = new Worker(this.workerUrl);
    return new Promise<Worker>((resolve, reject) => {
      worker.once('message', () => {
        worker.off('error', reject);
        // 読み込み終えたら、検査を待っていないあいだはプロセスの終了を止めない
        worker.unref();
        resolve(worker);
      });
      worker.once('error', reject);
    });
  }

  private async run(text: string, deadline: number): Promise<SecretScan> {
    if (deadline <= this.timers.now()) return INCOMPLETE;
    this.worker ??= this.spawn();
    const pending = this.worker;
    let worker: Worker;
    try {
      worker = await pending;
    } catch (error) {
      if (this.worker === pending) this.worker = null;
      throw error;
    }
    const remaining = Math.max(deadline - this.timers.now(), 0);
    if (remaining === 0) return INCOMPLETE;
    // 待っているあいだは worker がプロセスの終了を止めないよう、要求のあいだだけ参照する
    worker.ref();
    return new Promise<SecretScan>((resolve, reject) => {
      const done = () => {
        this.timers.clearTimeout(timer);
        worker.off('message', onMessage);
        worker.off('error', onError);
        worker.unref();
      };
      const onMessage = (findings: SecretFinding[]) => {
        done();
        resolve({ findings, complete: true });
      };
      const onError = (error: Error) => {
        done();
        this.worker = null;
        reject(error);
      };
      const timer = this.timers.setTimeout(() => {
        done();
        // 走っている検査は途中で止められないので、スレッドごと捨て、次のスレッドを作り始めておく
        void worker.terminate();
        this.worker = this.spawn();
        this.worker.catch(() => undefined);
        resolve(INCOMPLETE);
      }, remaining);
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.postMessage(text);
    });
  }
}
