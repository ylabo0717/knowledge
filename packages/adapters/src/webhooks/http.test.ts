import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import type { WebhookMessage } from '@knowledge/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ManualTimers } from '../testing/manual-timers.js';
import { HttpWebhookSender, WEBHOOK_TIMEOUT_MS } from './http.js';

const secret = `whsec_${Buffer.from('k'.repeat(32)).toString('base64')}`;
const message: WebhookMessage = {
  id: 'msg_1',
  type: 'notes.changed',
  at: new Date('2026-12-23T10:00:00.789+09:00'),
};

describe('HttpWebhookSender', () => {
  /** 受け取った要求。届いた順 */
  let received: { method: string; path: string; headers: IncomingHttpHeaders; body: string }[];
  let respond: (res: ServerResponse) => void;
  let server: Server;
  let origin: string;

  beforeEach(async () => {
    received = [];
    respond = (res) => res.writeHead(204).end();
    server = createServer(async (req, res) => {
      let body = '';
      for await (const chunk of req) body += chunk;
      received.push({ method: req.method ?? '', path: req.url ?? '', headers: req.headers, body });
      respond(res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  /** テストのサーバーは自分自身（127.0.0.1）で待つので、そこへの送信を許す */
  const local = (timers?: ManualTimers) =>
    new HttpWebhookSender({ isDeliverable: () => true, timers });
  const failed = (reason: string, code: string | null = null) => ({
    kind: 'failed',
    reason,
    code,
  });

  it('変更があったことだけを、署名を付けた JSON の POST で送る', async () => {
    expect(
      await local().send({ url: `${origin}/hooks?key=1`, secrets: [secret] }, message),
    ).toEqual({
      kind: 'delivered',
    });
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      method: 'POST',
      path: '/hooks?key=1',
      headers: {
        'content-type': 'application/json',
        'webhook-id': 'msg_1',
        'webhook-timestamp': '1797987600',
        // 鍵 kkk…（32 バイト）と「msg_1.1797987600.<本文>」から、別の実装（Python の hmac）で求めた値
        'webhook-signature': 'v1,t8YIuXShmGB/C7aAwRiP6bbsbBCRlpeYXxcl6yt2DpU=',
      },
      body: '{"type":"notes.changed","at":"2026-12-23T01:00:00.789Z"}',
    });
  });

  it('秘密の値が 2 つあれば（交換してすぐ）、両方の署名を空白で区切って付ける', async () => {
    const newer = `whsec_${Buffer.from('n'.repeat(32)).toString('base64')}`;
    await local().send({ url: origin, secrets: [newer] }, message);
    await local().send({ url: origin, secrets: [newer, secret] }, message);
    const [only, both] = received.map(({ headers }) => headers['webhook-signature']);
    expect(both).toBe(`${only} v1,t8YIuXShmGB/C7aAwRiP6bbsbBCRlpeYXxcl6yt2DpU=`);
  });

  it.each([400, 404, 410, 500, 503])(
    '2xx でない応答（%i）は、状態を分類にした失敗',
    async (status) => {
      respond = (res) => res.writeHead(status).end('受け取る側の説明');
      expect(await local().send({ url: origin, secrets: [secret] }, message)).toEqual(
        failed(`HTTP_${status}`),
      );
    },
  );

  it.each([301, 302, 307, 308])('転送（%i）は追わずに失敗にする', async (status) => {
    respond = (res) => res.writeHead(status, { location: `${origin}/moved` }).end();
    expect(await local().send({ url: `${origin}/hooks`, secrets: [secret] }, message)).toEqual(
      failed(`HTTP_${status}`),
    );
    expect(received.map(({ path }) => path)).toEqual(['/hooks']);
  });

  it('応答の本文は読まない。終わらない本文でも、状態が分かれば結果を返して接続を切る', async () => {
    const closed = new Promise<void>((resolve) => {
      respond = (res) => {
        res.on('close', resolve);
        res.writeHead(200).write('終わらない本文');
      };
    });
    expect(await local().send({ url: origin, secrets: [secret] }, message)).toEqual({
      kind: 'delivered',
    });
    await closed;
  });

  it('時間の上限までに応答がなければ、接続を切って TIMEOUT にする', async () => {
    const timers = new ManualTimers();
    let closed: Promise<void> | undefined;
    const arrived = new Promise<void>((resolve) => {
      respond = (res) => {
        closed = new Promise((close) => res.on('close', close));
        resolve();
      };
    });
    let settled = false;
    const result = local(timers)
      .send({ url: origin, secrets: [secret] }, message)
      .finally(() => {
        settled = true;
      });
    await arrived;
    timers.advance(WEBHOOK_TIMEOUT_MS - 1);
    // 上限の手前では待ち続ける（次の処理の番まで回しても終わらない）
    await new Promise((resolve) => setImmediate(resolve));
    expect(settled).toBe(false);
    timers.advance(1);
    expect(await result).toEqual(failed('TIMEOUT'));
    await closed;
  });

  it('つながらなければ CONNECTION_FAILED にし、原因のコードを添える', async () => {
    const stopped = createServer();
    await new Promise<void>((resolve) => stopped.listen(0, '127.0.0.1', resolve));
    const { port } = stopped.address() as AddressInfo;
    await new Promise<void>((resolve) => stopped.close(() => resolve()));
    expect(
      await local().send({ url: `http://127.0.0.1:${port}/`, secrets: [secret] }, message),
    ).toEqual(failed('CONNECTION_FAILED', 'ECONNREFUSED'));
  });

  it('https の送り先には TLS でつなぎ、相手が TLS を話さなくても平文では送らない', async () => {
    const url = origin.replace('http:', 'https:');
    expect(await local().send({ url, secrets: [secret] }, message)).toMatchObject({
      kind: 'failed',
      reason: 'CONNECTION_FAILED',
    });
    expect(received).toEqual([]);
  });

  it('応答を返さずに切られても、HTTP でない切り替え（101）を返されても、待ち続けずに失敗にする', async () => {
    respond = (res) => res.destroy();
    expect(await local().send({ url: origin, secrets: [secret] }, message)).toEqual(
      failed('CONNECTION_FAILED', 'ECONNRESET'),
    );
    respond = (res) => {
      res.writeHead(101, { connection: 'upgrade', upgrade: 'websocket' });
      res.end();
    };
    expect(await local().send({ url: origin, secrets: [secret] }, message)).toMatchObject({
      kind: 'failed',
      reason: 'CONNECTION_FAILED',
    });
  });

  it('既定では、URL に書いたアドレスでも、名前を引いた先でも、自分自身には送らない', async () => {
    const { port } = new URL(origin);
    for (const host of ['127.0.0.1', '[::ffff:127.0.0.1]', '2130706433', 'localhost']) {
      expect(
        await new HttpWebhookSender().send(
          { url: `http://${host}:${port}/`, secrets: [secret] },
          message,
        ),
      ).toEqual(failed('ADDRESS_NOT_ALLOWED'));
    }
    expect(received).toEqual([]);
  });

  it('名前を引いた先は確かめたアドレスにだけつなぎ、Host には URL の名前を入れる', async () => {
    const checked: string[] = [];
    const sender = new HttpWebhookSender({
      isDeliverable: (address) => {
        checked.push(address);
        return address === '127.0.0.1';
      },
    });
    const url = origin.replace('127.0.0.1', 'localhost');
    expect(await sender.send({ url, secrets: [secret] }, message)).toEqual({ kind: 'delivered' });
    expect(checked).toContain('127.0.0.1');
    expect(received[0]?.headers.host).toBe(new URL(url).host);
  });
});
