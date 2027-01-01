import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { NextRequest } from 'next/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config, proxy } from './proxy';

vi.mock('server-only', () => ({}));

/** API サーバーの代わり。受け取った要求を記録し、決まった応答を返す */
let received: { method?: string; url?: string; headers: IncomingHttpHeaders; body: string };
let server: Server;
/** 終わらない応答（ZIP の書き出し）の接続を、画面サーバーが切ったときに呼ぶ */
let gaveUp = () => {};

beforeAll(async () => {
  server = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      received = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: Buffer.concat(chunks).toString(),
      };
      if (req.url === '/api/v1/notes.zip' || req.url === '/api/v1/me/notes.zip') {
        res.on('close', () => gaveUp());
        res.write('a');
        return;
      }
      if (req.url?.startsWith('/html/')) {
        res.writeHead(302, { location: '/attachments/a1' }).end();
        return;
      }
      if (req.url === '/files/f1/packed.txt') {
        const packed = gzipSync('あ'.repeat(100));
        res
          .writeHead(200, { 'content-encoding': 'gzip', 'content-length': packed.length })
          .end(packed);
        return;
      }
      if (req.url?.startsWith('/files/')) {
        res
          .writeHead(206, { 'content-length': 3, 'content-range': 'bytes 2-4/10' })
          .end(req.headers.range === 'bytes=2-4' ? '234' : '???');
        return;
      }
      res.writeHead(409, [
        ['content-type', 'application/problem+json'],
        ['etag', '"4"'],
        ['set-cookie', 'a=1; Path=/; HttpOnly'],
        ['set-cookie', 'b=2; Path=/; HttpOnly'],
      ]);
      res.end('{"status":409}');
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  vi.stubEnv('API_URL', `http://127.0.0.1:${(server.address() as AddressInfo).port}`);
});

afterAll(() => {
  vi.unstubAllEnvs();
  server.close();
});

const patch = () =>
  proxy(
    new NextRequest('http://localhost:3000/api/v1/notes/n1?format=none', {
      method: 'PATCH',
      headers: { cookie: 'session=s1', 'if-match': '"3"', 'content-type': 'application/json' },
      body: '{"title":"題"}',
    }),
  );

describe('proxy', () => {
  it.each([
    ['/api/v1/notes/n1', true],
    ['/files/01234567-89ab-7def-8123-456789abcdef/%E5%9B%B3.png', true],
    ['/avatars/01234567-89ab-7def-8123-456789abcdef', true],
    ['/link-cards/01234567-89ab-7def-8123-456789abcdef', true],
    ['/html/01234567-89ab-7def-8123-456789abcdef', true],
    ['/drawio/1/index.html', true],
    ['/mcp', true],
    ['/mcp-guide', false],
    ['/notes/n1', false],
    ['/', false],
  ])('%s が proxy を通るか: %s', (url, expected) => {
    expect(unstable_doesMiddlewareMatch({ config, url })).toBe(expected);
  });

  it.each([
    [undefined, 'http://localhost:3000'],
    ['https://notes.example.com:8443/', 'https://notes.example.com:8443'],
  ])(
    '図のエディターを隔離し、公開先だけに接続を許す（WEB_ORIGIN=%s）',
    async (origin, expected) => {
      vi.stubEnv('WEB_ORIGIN', origin);
      const res = await proxy(new NextRequest('http://web:3000/drawio/1/index.html'));
      const policy = res.headers.get('Content-Security-Policy');
      const directives = new Map(
        policy?.split('; ').map((directive) => {
          const [name, ...values] = directive.split(' ');
          return [name, values];
        }),
      );
      expect(directives.get('sandbox')).toContain('allow-scripts');
      expect(directives.get('sandbox')).not.toContain('allow-same-origin');
      expect(directives.get('sandbox')).not.toContain('allow-popups');
      expect(directives.get('script-src')).toEqual(["'self'"]);
      expect(directives.get('connect-src')).toEqual(["'self'", expected]);
      expect(directives.get('frame-ancestors')).toEqual(["'self'"]);
    },
  );

  it('応答に API サーバーの URL を出さない', async () => {
    const res = await patch();
    expect(res.headers.get('x-middleware-rewrite')).toBeNull();
    expect([...res.headers.values()].join('\n')).not.toContain('127.0.0.1');
  });

  it('要求をそのまま API サーバーへ送る', async () => {
    await patch();
    expect(received).toMatchObject({
      method: 'PATCH',
      url: '/api/v1/notes/n1?format=none',
      headers: { cookie: 'session=s1', 'if-match': '"3"', 'content-type': 'application/json' },
      body: '{"title":"題"}',
    });
  });

  it('API サーバーの応答をそのまま返す', async () => {
    const res = await patch();
    expect(res.status).toBe(409);
    expect(res.headers.get('etag')).toBe('"4"');
    expect(res.headers.getSetCookie()).toEqual(['a=1; Path=/; HttpOnly', 'b=2; Path=/; HttpOnly']);
    expect(await res.text()).toBe('{"status":409}');
  });

  it('一部だけの要求（Range）と応答を、長さのヘッダーごとそのまま渡す', async () => {
    const res = await proxy(
      new NextRequest('http://localhost:3000/files/f1/a.mp4', { headers: { range: 'bytes=2-4' } }),
    );
    expect(res.status).toBe(206);
    expect(res.headers.get('content-range')).toBe('bytes 2-4/10');
    expect(res.headers.get('content-length')).toBe('3');
    expect(await res.text()).toBe('234');
  });

  it('圧縮した応答はほどいて返すので、圧縮と、合わなくなる長さのヘッダーを外す', async () => {
    const res = await proxy(new NextRequest('http://localhost:3000/files/f1/packed.txt'));
    expect(res.headers.get('content-encoding')).toBeNull();
    expect(res.headers.get('content-length')).toBeNull();
    expect(await res.text()).toBe('あ'.repeat(100));
  });

  it('API サーバーの相対の行き先は、画面の URL にして返す（Next.js は相対のままだと 500 にする）', async () => {
    const res = await proxy(new NextRequest('http://localhost:3000/html/a1'));
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('http://localhost:3000/attachments/a1');
  });

  it('Expect 付きの要求も API サーバーへ送る', async () => {
    const res = await proxy(
      new NextRequest('http://localhost:3000/api/v1/health', {
        headers: { expect: '100-continue' },
      }),
    );
    expect(res.status).toBe(409);
    expect(received.url).toBe('/api/v1/health');
  });

  it.each([
    ['GET', '/api/v1/notes.zip'],
    ['POST', '/api/v1/me/notes.zip'],
  ])('読む人が途中でやめたら、API サーバーへの要求もやめる（%s %s）', async (method, path) => {
    const stopped = new Promise<void>((resolve) => {
      gaveUp = resolve;
    });
    const reader = new AbortController();
    const res = await proxy(
      new NextRequest(`http://localhost:3000${path}`, { method, signal: reader.signal }),
    );
    expect(res.status).toBe(200);
    reader.abort();
    await stopped;
  });

  it('書き込みは、書いた人がページを離れても API サーバーへ届ける', async () => {
    const res = await proxy(
      new NextRequest('http://localhost:3000/api/v1/notes/n1', {
        method: 'PATCH',
        body: '{}',
        signal: AbortSignal.abort(),
      }),
    );
    expect(res.status).toBe(409);
  });
});
