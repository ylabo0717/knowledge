import type { Worker } from 'node:worker_threads';

/**
 * 使い終えたか、待つのをやめたスレッドを捨てる。
 * スレッドがその直前に出した誤りは、止めたあとにも届く。受け手のない 'error' はプロセスごと落とすので、受け取って捨てる
 */
export function discardWorker(worker: Worker): void {
  worker.on('error', () => undefined);
  void worker.terminate();
}
