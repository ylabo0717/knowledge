import { once } from 'node:events';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DRAIN_LIMIT_MS, drain } from './drain.js';

let server: Server;
let url: string;

beforeEach(async () => {
  // 時間の上限は、テストが進めるまで来ない
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  // 応答は、テストが request の出来事から受け取って返す
  server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  vi.useRealTimers();
  server.closeAllConnections();
});

/** 要求を送り、サーバーに届くまで待つ */
async function send() {
  const received = once(server, 'request');
  const answered = fetch(url);
  const [, response] = (await received) as [unknown, ServerResponse];
  return { answered, response };
}

describe('drain', () => {
  it('新しい接続を断り、受けていた要求に応え終えてから返る', async () => {
    const { answered, response } = await send();

    const drained = drain(server);
    await expect(fetch(url)).rejects.toThrow('fetch failed');
    response.end('公開した');

    expect(await (await answered).text()).toBe('公開した');
    expect(await drained).toBe(true);
  });

  it('上限まで待っても応え終えない要求は、接続を切って返る', async () => {
    const { answered } = await send();

    const drained = drain(server);
    vi.advanceTimersByTime(DRAIN_LIMIT_MS);

    await expect(answered).rejects.toThrow('fetch failed');
    expect(await drained).toBe(false);
  });
});
