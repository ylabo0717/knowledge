import { Worker } from 'node:worker_threads';
import type { SecretFinding, SecretScan, SecretScanner } from '@knowledge/core';
import { discardWorker } from '../discard-worker.js';
import { FairTurns } from '../fair-turns.js';
import { realTimers, type Timers } from '../timers.js';

/** 1 回の検査の時間の上限。ふつうのノート（数十 KB）は 0.1 秒ほどで終わる */
const SCAN_TIMEOUT_MS = 3000;

/** 検査のスレッドの数。1 人が使うのは 1 本までなので、重い本文を続けて送る人がいても、もう 1 本でほかの人の検査が進む */
const THREADS = 2;

const INCOMPLETE: SecretScan = { findings: [], complete: false };

/**
 * Gitleaks の既定のルールで本文を調べる（中身は gitleaks-worker.ts）。
 * 正規表現を JavaScript で動かすので、キーワードを並べた長い本文では数十秒かかる。
 * API のイベントループを止めないよう、検査は worker スレッドで、1 本に 1 件、1 人に 1 件ずつ動かし、
 * 時間の上限を超えたらスレッドを止めて作り直し、調べきれなかったと返す。
 * 上限は頼まれたときから数える。前の重い検査を待つうちに過ぎたら、調べずに調べきれなかったと返す。
 * ルールを読み込んでいる途中（0.4 秒ほど）のスレッドは、時間切れでも止めない。止めると、作り直しのたびに時間切れが続く
 */
export class GitleaksSecretScanner implements SecretScanner {
  /** 検査を待っている worker（ルールを読み込んでいる途中のものもある）。順番が来たときに空なら作るので、合わせて THREADS 本を超えない */
  private readonly idle: Promise<Worker>[] = [];
  /** 動いている worker のすべて（検査中のものも）。close で止める */
  private readonly workers = new Set<Worker>();
  /** close のあとは、残った時間切れや順番待ちが worker を作り直さない */
  private closed = false;
  private readonly turns = new FairTurns<string | null>(THREADS, 1);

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

  scan(text: string, requestedBy: string | null): Promise<SecretScan> {
    const deadline = this.timers.now() + this.timeoutMs;
    return this.turns.run(requestedBy, () => this.run(text, deadline));
  }

  /** worker スレッドを止める。テストの後片付けに使う（待っていない worker はプロセスの終了を止めない） */
  async close(): Promise<void> {
    this.closed = true;
    this.idle.length = 0;
    await Promise.all([...this.workers].map((worker) => worker.terminate()));
  }

  /** worker を作り、ルールを読み込み終えるのを待つ */
  private spawn(): Promise<Worker> {
    const worker = new Worker(this.workerUrl);
    this.workers.add(worker);
    worker.once('exit', () => this.workers.delete(worker));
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
    if (this.closed || deadline <= this.timers.now()) return INCOMPLETE;
    const worker = await (this.idle.pop() ?? this.spawn());
    const remaining = Math.max(deadline - this.timers.now(), 0);
    if (remaining === 0) {
      this.idle.push(Promise.resolve(worker));
      return INCOMPLETE;
    }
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
        this.idle.push(Promise.resolve(worker));
        resolve({ findings, complete: true });
      };
      const onError = (error: Error) => {
        done();
        discardWorker(worker);
        reject(error);
      };
      const timer = this.timers.setTimeout(() => {
        done();
        resolve(INCOMPLETE);
        // 走っている検査は途中で止められないので、スレッドごと捨て、次のスレッドを作り始めておく
        discardWorker(worker);
        if (this.closed) return;
        const next = this.spawn();
        next.catch(() => undefined);
        // 読み込み終えたスレッドがあれば、そちらを先に使う
        this.idle.unshift(next);
      }, remaining);
      worker.on('message', onMessage);
      worker.on('error', onError);
      worker.postMessage(text);
    });
  }
}
