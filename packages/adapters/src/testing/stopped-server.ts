import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onTestFinished } from 'vitest';
import { RETRY_MS } from '../isolated/server.js';
import type { Timers } from '../timers.js';

/** 止まっているサーバー。start を呼ぶと、同じ場所で動き始める。テストが終わると止める */
export async function stoppedServer(listener: RequestListener = () => {}) {
  const server = createServer(listener);
  const listen = (port: number) =>
    new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
  await listen(0);
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  onTestFinished(() => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${port}`, start: () => listen(port) };
}

/** 次に試すまでの時間を待たないタイマー。待つ代わりに whileWaiting をする。時間の上限のタイマーは鳴らさない */
export const retryingAtOnce = (whileWaiting: () => Promise<void> = async () => {}): Timers => ({
  now: () => 0,
  setTimeout: (callback, ms) => {
    if (ms === RETRY_MS) void whileWaiting().then(callback);
  },
  clearTimeout: () => {},
});
