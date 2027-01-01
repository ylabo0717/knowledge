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
    expect(await local().read(`${origin}/posts/1`)).toEqual({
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

  it('画像を読めないか大きすぎても、ページは読めたことにする', async () => {
    const page = { kind: 'page', title: '題', description: null, image: null };
    for (const image of ['/none.png', '/big.png', 'ftp://a.example.com/a.png', 'http://[']) {
      routes['/'] = html(`<title>題</title><meta property="og:image" content="${image}">`);
      routes['/big.png'] = bytes(Buffer.alloc(IMAGE_MAX_BYTES + 1));
      expect(await local().read(`${origin}/`), image).toEqual(page);
    }
    routes['/big.png'] = bytes(Buffer.alloc(IMAGE_MAX_BYTES));
    routes['/'] = html('<title>題</title><meta property="og:image" content="/big.png">');
    expect(await local().read(`${origin}/`)).toMatchObject({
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
    expect(await local().read(`${origin}/`)).toMatchObject({ kind: 'page', title: '題' });
    await closed;
  });

  it('転送は 3 回まで追う', async () => {
    routes['/end'] = html('<title>題</title>');
    routes['/1'] = redirect('/end');
    routes['/2'] = redirect('/1');
    routes['/3'] = redirect(`${origin}/2`);
    routes['/4'] = redirect('/3');
    expect(await local().read(`${origin}/3`)).toMatchObject({ kind: 'page', title: '題' });
    expect(await local().read(`${origin}/4`)).toEqual(failed('TOO_MANY_REDIRECTS'));
  });

  it('転送先と画像も、つなぐ前に確かめる。許していないアドレス・ポート・ホストには 1 度もつながない', async () => {
    const { port } = new URL(origin);
    const inside = `http://localhost:${port}/secret`;
    routes['/secret'] = html('<title>内部</title>');
    routes['/go'] = redirect(inside);
    routes['/page'] = html(`<title>題</title><meta property="og:image" content="${inside}">`);
    const outbound = { allows: (url: string) => new URL(url).hostname === '127.0.0.1' };
    expect(await local({ outbound }).read(`${origin}/go`)).toEqual(failed('HOST_NOT_ALLOWED'));
    expect(await local({ outbound }).read(`${origin}/page`)).toMatchObject({ image: null });
    const isAllowedPort = (written: string) => written !== port;
    expect(await local({ isAllowedPort }).read(`${origin}/go`)).toEqual(
      failed('ADDRESS_NOT_ALLOWED'),
    );
    routes['/ftp'] = redirect('ftp://a.example.com/');
    expect(await local().read(`${origin}/ftp`)).toEqual(failed('ADDRESS_NOT_ALLOWED'));
    expect(paths()).toEqual(['/go', '/page', '/ftp']);
  });

  it('転送で内部のアドレスを指されても、つながない', async () => {
    // 始めの 1 回だけを許すと、転送先の確かめ直しが抜けたときに気づける
    let checks = 0;
    const isAllowed = () => checks++ === 0;
    routes['/go'] = redirect('/secret');
    expect(await local({ isAllowed }).read(`${origin}/go`)).toEqual(failed('ADDRESS_NOT_ALLOWED'));
    expect(paths()).toEqual(['/go']);
  });

  it('既定では、内部のアドレスを直に書いても、名前で指しても、決まったポートのほかでもつながない', async () => {
    const reader = new HttpLinkPageReader({ outbound: anyHost });
    const anyPort = new HttpLinkPageReader({ outbound: anyHost, isAllowedPort: () => true });
    const { port } = new URL(origin);
    for (const host of ['127.0.0.1', '[::ffff:127.0.0.1]', '2130706433', 'localhost']) {
      expect(await reader.read(`http://${host}:${port}/`)).toEqual(failed('ADDRESS_NOT_ALLOWED'));
      expect(await anyPort.read(`http://${host}:${port}/`)).toEqual(failed('ADDRESS_NOT_ALLOWED'));
    }
    expect(await reader.read('http://a.example.com:99999/')).toEqual(failed('ADDRESS_NOT_ALLOWED'));
    expect(received).toEqual([]);
  });

  it('転送先に書かれた利用者名とパスワードは送らない', async () => {
    routes['/go'] = redirect(`${origin.replace('//', '//user:pass@')}/end`);
    routes['/end'] = html('<title>題</title>');
    expect(await local().read(`${origin}/go`)).toMatchObject({ title: '題' });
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
    const read = (path: string) => local().read(origin + path);
    expect(await read('/a.pdf')).toEqual(failed('NOT_HTML'));
    expect(await read('/busy')).toEqual(failed('HTTP_503'));
    expect(await read('/gone')).toEqual(failed('HTTP_404'));
    expect(await read('/nowhere')).toEqual(failed('HTTP_302'));
    expect(await read('/cut')).toEqual(failed('CONNECTION_FAILED'));
    expect(await read('/half')).toEqual(failed('CONNECTION_FAILED'));
    const { url } = await stoppedServer();
    expect(await local().read(url)).toEqual(failed('CONNECTION_FAILED'));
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
    const result = local({ timers }).read(`${origin}/`);
    await arrived;
    timers.advance(LINK_PAGE_TIMEOUT_MS);
    expect(await result).toEqual(failed('TIMEOUT'));
    await closed;
  });
});
