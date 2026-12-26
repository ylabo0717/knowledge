import { AsyncLocalStorage } from 'node:async_hooks';
import { getLogger, setupLogger } from '@knowledge/logger';
import { recordMetrics } from '@knowledge/metrics/testing';
import { Hono } from 'hono';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type RequestLogEnv, requestLog } from './request-log.js';

/** 書き出した行。console のメソッドの別（標準出力・標準エラー）は見ない */
let lines: { level: string; message: string; properties: Record<string, unknown> }[];

beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'production');
  lines = [];
  for (const method of ['info', 'warn', 'error'] as const) {
    vi.spyOn(console, method).mockImplementation((line) => {
      lines.push(JSON.parse(String(line)));
    });
  }
  setupLogger({ contextLocalStorage: new AsyncLocalStorage() });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

function appWith(routes: (app: Hono<RequestLogEnv>) => void) {
  const app = new Hono<RequestLogEnv>();
  app.use('*', requestLog());
  routes(app);
  return app;
}

describe('要求の記録', () => {
  it('要求ごとに 1 行、経路の型・状態コード・時間を書き、応答の x-request-id と同じ ID を付ける', async () => {
    const app = appWith((a) => a.get('/files/:id/:name', (c) => c.text('ok')));

    const res = await app.request('/files/file-1/salary.pdf?q=secret');

    expect(lines).toHaveLength(1);
    expect(lines[0]?.properties).toEqual({
      requestId: res.headers.get('x-request-id'),
      method: 'GET',
      route: '/files/:id/:name',
      status: 200,
      ms: expect.any(Number),
    });
    expect(res.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(lines)).not.toMatch(/file-1|salary|secret/);
  });

  it('処理の途中で書いたログにも、その要求の ID を付ける。同時の要求とは混ざらない', async () => {
    let release = () => {};
    const bothArrived = new Promise<void>((resolve) => {
      release = resolve;
    });
    let arrived = 0;
    const app = appWith((a) =>
      a.get('/work/:n', async (c) => {
        arrived += 1;
        if (arrived === 2) release();
        await bothArrived;
        getLogger(['api']).warn('途中', { n: c.req.param('n') });
        return c.text('ok');
      }),
    );

    const [one, two] = await Promise.all([app.request('/work/1'), app.request('/work/2')]);

    const idOf = (n: string) => lines.find((line) => line.properties.n === n)?.properties.requestId;
    expect(idOf('1')).toBe(one?.headers.get('x-request-id'));
    expect(idOf('2')).toBe(two?.headers.get('x-request-id'));
    expect(idOf('1')).not.toBe(idOf('2'));
  });

  it('経路の型と状態コードごとに、要求の時間を計測に記録する。実際のパスは入れない', async () => {
    const recorded = recordMetrics();
    const app = appWith((a) => a.get('/files/:id', (c) => c.text('ok')));

    await app.request('/files/secret1');
    await app.request('/files/secret2');

    expect(await recorded.read('http.server.request.duration')).toEqual([
      {
        attributes: {
          'http.request.method': 'GET',
          'http.route': '/files/:id',
          'http.response.status_code': 200,
        },
        value: 2,
      },
    ]);
    await recorded.stop();
  });

  it('要求に付いてきた x-request-id は使わない', async () => {
    const app = appWith((a) => a.get('/a', (c) => c.text('ok')));

    const res = await app.request('/a', { headers: { 'x-request-id': 'forged' } });

    expect(res.headers.get('x-request-id')).not.toBe('forged');
    expect(JSON.stringify(lines)).not.toContain('forged');
  });

  it('どの経路にも当たらない要求は、パスを書かない', async () => {
    const app = appWith(() => {});

    const res = await app.request('/no-such/secret');

    expect(res.status).toBe(404);
    expect(lines[0]?.properties).toMatchObject({ route: '/*', status: 404 });
    expect(JSON.stringify(lines)).not.toContain('secret');
  });

  it('経路の処理が投げても、エラーの応答の状態コードを書く', async () => {
    const app = appWith((a) => {
      a.get('/boom', () => {
        throw new Error('失敗');
      });
      a.onError((_error, c) => c.text('error', 500));
    });

    const res = await app.request('/boom');

    expect(res.headers.get('x-request-id')).not.toBeNull();
    expect(lines[0]?.properties).toMatchObject({ route: '/boom', status: 500 });
  });
});
