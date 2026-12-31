import { IncomingMessage } from 'node:http';
import { Socket } from 'node:net';
import { getCloneableBody } from 'next/dist/server/body-streams';
import { expect, it, vi } from 'vitest';

async function replay() {
  const socket = new Socket();
  const request = new IncomingMessage(socket);
  request.method = 'POST';
  const body = getCloneableBody(request);
  const copy = body.cloneBodyStream();
  request.push(Buffer.from('本文'));
  request.complete = true;
  request.push(null);
  await body.finalize();
  expect(copy.read().toString()).toBe('本文');
  return request;
}

it('中継後、応答前に接続が切れたら、読み直し用の本文も HTTP の中断として閉じる', async () => {
  const request = await replay();
  request.socket.destroy();
  const closed = new Promise<void>((resolve) => request.once('close', resolve));
  const aborted = vi.fn();
  request.on('aborted', aborted);
  request.destroy(Object.assign(new Error('aborted'), { code: 'ECONNRESET' }));
  await closed;
  expect(aborted).toHaveBeenCalledTimes(1);
});

it('本文を読み直せて、監視中のエラーは呼び出し元に届く', async () => {
  const request = await replay();
  expect(request.read().toString()).toBe('本文');
  request.socket.destroy();
  const failed = new Promise<Error>((resolve) => request.once('error', resolve));
  const failure = new Error('stream failed');
  request.destroy(failure);
  expect(await failed).toBe(failure);
});
