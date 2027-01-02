import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ManualTimers } from '../testing/manual-timers.js';
import { stoppedServer } from '../testing/stopped-server.js';
import {
  HttpLinkPageReader,
  IMAGE_MAX_BYTES,
  LINK_PAGE_TIMEOUT_MS,
  PAGE_MAX_BYTES,
} from './http.js';

const anyHost = { allows: () => true };
/** 管理者が、どのサイトも除いていない */
const anySite = () => true;

describe('HttpLinkPageReader', () => {
  /** 受け取った要求。届いた順 */
  let received: { path: string; headers: IncomingHttpHeaders }[];
  let routes: Record<string, (res: ServerResponse) => void>;
  let server: Server;
  let origin: string;

  beforeEach(async () => {
    received = [];
    routes = {};
    server = createServer((req, res) => {
      const path = req.url ?? '';
      received.push({ path, headers: req.headers });
      const route = routes[path];
      if (route === undefined) res.writeHead(404).end();
      else route(res);
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  const html = (body: string) => (res: ServerResponse) =>
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(body);
  const bytes = (body: Uint8Array) => (res: ServerResponse) => res.writeHead(200).end(body);
  const redirect = (location: string) => (res: ServerResponse) =>
    res.writeHead(302, { location }).end();
  /** テストのサーバーは自分自身（127.0.0.1）の決まっていないポートで待つので、そこを読むのを許す */
  const local = (options: Partial<ConstructorParameters<typeof HttpLinkPageReader>[0]> = {}) =>
    new HttpLinkPageReader({
      outbound: anyHost,
      isAllowed: (address) => address === '127.0.0.1',
      isAllowedPort: () => true,
      ...options,
    });
  const failed = (reason: string) => ({ kind: 'failed', reason });
  const paths = () => received.map(({ path }) => path);

  it('題・説明と、相対の URL で書かれた画像を読む。Cookie も参照元も送らない', async () => {
    routes['/posts/1'] = html(
      '<meta property="og:title" content="題"><meta property="og:description" content="説明"><meta property="og:image" content="../cover.png">',
    );
    routes['/cover.png'] = bytes(Buffer.from('画像'));
    expect(await local().read(`${origin}/posts/1`, anySite)).toEqual({
      kind: 'page',
      title: '題',
      description: '説明',
      image: Buffer.from('画像'),
    });
    expect(paths()).toEqual(['/posts/1', '/cover.png']);
    for (const { headers } of received) {
      expect(Object.keys(headers).sort()).toEqual([
        'accept',
        'accept-encoding',
        'connection',
        'host',
        'user-agent',
      ]);
    }
  });

  it('画像を読めないか大きすぎても、ページは読めたことにし、読めなかったわけを返す', async () => {
    const images = {
      '/none.png': 'HTTP_404',
      'ftp://a.example.com/a.png': 'ADDRESS_NOT_ALLOWED',
      '/big.png': null,
      'http://[': null,
    };
    for (const [image, read] of Object.entries(images)) {
      routes['/'] = html(`<title>題</title><meta property="og:image" content="${image}">`);
      routes['/big.png'] = bytes(Buffer.alloc(IMAGE_MAX_BYTES + 1));
      expect(await local().read(`${origin}/`, anySite), image).toEqual({
        kind: 'page',
        title: '題',
        description: null,
        image: read,
      });
    }
    routes['/big.png'] = bytes(Buffer.alloc(IMAGE_MAX_BYTES));
    routes['/'] = html('<title>題</title><meta property="og:image" content="/big.png">');
    expect(await local().read(`${origin}/`, anySite)).toMatchObject({
      image: { byteLength: IMAGE_MAX_BYTES },
    });
  });

  it('ページは上限まで読んで接続を切り、終わらない本文を待たない', async () => {
    const closed = new Promise<void>((resolve) => {
      routes['/'] = (res) => {
        res.on('close', resolve);
        res.writeHead(200, { 'content-type': 'text/html' });
        res.write(
          `<title>題</title>${' '.repeat(PAGE_MAX_BYTES)}<meta property="og:title" content="届かない">`,
        );
      };
    });
    expect(await local().read(`${origin}/`, anySite)).toMatchObject({ kind: 'page', title: '題' });
    await closed;
  });

  it('画像も、つなぐ前に確かめる。許していないホストにはつながない（転送先は http.oracle.test.ts）', async () => {
    const inside = `http://localhost:${new URL(origin).port}/secret.png`;
    routes['/page'] = html(`<title>題</title><meta property="og:image" content="${inside}">`);
    const outbound = { allows: (url: string) => new URL(url).hostname === '127.0.0.1' };
    expect(await local({ outbound }).read(`${origin}/page`, anySite)).toMatchObject({
      image: 'HOST_NOT_ALLOWED',
    });
    expect(paths()).toEqual(['/page']);
  });

  it('画像だけが管理者の除いたサイトにあれば、そこにはつながず、ページは読めたことにする', async () => {
    const image = `http://localhost:${new URL(origin).port}/a.png`;
    routes['/page'] = html(`<title>題</title><meta property="og:image" content="${image}">`);
    const allows = (url: string) => new URL(url).hostname !== 'localhost';
    expect(await local().read(`${origin}/page`, allows)).toMatchObject({
      title: '題',
      image: 'HOST_EXCLUDED',
    });
    expect(paths()).toEqual(['/page']);
  });

  it('既定では、内部のアドレスを直に書いても、名前で指しても、決まったポートのほかでもつながない', async () => {
    const reader = new HttpLinkPageReader({ outbound: anyHost });
    const anyPort = new HttpLinkPageReader({ outbound: anyHost, isAllowedPort: () => true });
    const { port } = new URL(origin);
    for (const host of ['127.0.0.1', '[::ffff:127.0.0.1]', '2130706433', 'localhost']) {
      expect(await reader.read(`http://${host}:${port}/`, anySite)).toEqual(
        failed('ADDRESS_NOT_ALLOWED'),
      );
      expect(await anyPort.read(`http://${host}:${port}/`, anySite)).toEqual(
        failed('ADDRESS_NOT_ALLOWED'),
      );
    }
    expect(await reader.read('http://a.example.com:99999/', anySite)).toEqual(
      failed('ADDRESS_NOT_ALLOWED'),
    );
    expect(received).toEqual([]);
  });

  it('転送先に書かれた利用者名とパスワードは送らない', async () => {
    routes['/go'] = redirect(`${origin.replace('//', '//user:pass@')}/end`);
    routes['/end'] = html('<title>題</title>');
    expect(await local().read(`${origin}/go`, anySite)).toMatchObject({ title: '題' });
    expect(received[1]?.headers.authorization).toBeUndefined();
  });

  it('HTML でないもの、200 でない応答、つながらない相手は、わけを付けて失敗にする', async () => {
    routes['/a.pdf'] = (res) =>
      res.writeHead(200, { 'content-type': 'application/pdf' }).end('%PDF');
    routes['/busy'] = (res) => res.writeHead(503).end('混んでいる');
    routes['/cut'] = (res) => res.destroy();
    routes['/half'] = (res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-length': '100' });
      res.write('<title>題', () => res.destroy());
    };
    routes['/nowhere'] = (res) => res.writeHead(302).end();
    const read = (path: string) => local().read(origin + path, anySite);
    expect(await read('/a.pdf')).toEqual(failed('NOT_HTML'));
    expect(await read('/busy')).toEqual(failed('HTTP_503'));
    expect(await read('/gone')).toEqual(failed('HTTP_404'));
    expect(await read('/nowhere')).toEqual(failed('HTTP_302'));
    expect(await read('/cut')).toEqual(failed('CONNECTION_FAILED'));
    expect(await read('/half')).toEqual(failed('CONNECTION_FAILED'));
    const { url } = await stoppedServer();
    expect(await local().read(url, anySite)).toEqual(failed('CONNECTION_FAILED'));
  });

  it.each([
    ['応答', () => {}],
    [
      '本文の続き',
      (res: ServerResponse) =>
        res.writeHead(200, { 'content-type': 'text/html' }).write('<title>題'),
    ],
  ])('時間の上限までに%sが届かなければ、接続を切って TIMEOUT にする', async (_, answer) => {
    const timers = new ManualTimers();
    let closed: Promise<void> | undefined;
    const arrived = new Promise<void>((resolve) => {
      routes['/'] = (res) => {
        closed = new Promise((close) => res.on('close', close));
        answer(res);
        resolve();
      };
    });
    const result = local({ timers }).read(`${origin}/`, anySite);
    await arrived;
    timers.advance(LINK_PAGE_TIMEOUT_MS);
    expect(await result).toEqual(failed('TIMEOUT'));
    await closed;
  });
});
