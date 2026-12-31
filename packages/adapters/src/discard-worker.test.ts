import { Worker } from 'node:worker_threads';
import { expect, it } from 'vitest';
import { discardWorker } from './discard-worker.js';

it('捨てたスレッドの誤りがあとから届いても、プロセスを落とさない', async () => {
  const worker = new Worker(new URL('./testing/blocking-worker.ts', import.meta.url));
  const exited = new Promise((resolve) => worker.once('exit', resolve));
  discardWorker(worker);
  // 受け手がなければ、emit がその誤りを投げる（Node はそれをプロセスの想定外の誤りにする）
  expect(() => worker.emit('error', new Error('遅れた誤り'))).not.toThrow();
  await exited;
});
