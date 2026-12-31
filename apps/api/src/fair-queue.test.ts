import { tooManyWaiting } from '@knowledge/contract';
import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from './authenticate.js';
import { IDLE_MS, shareFairly } from './fair-queue.js';

/** 応答を返す時をテストが決める API。started は処理を始めた順の要求 */
function setup() {
  const started: string[] = [];
  const finish = new Map<string, () => void>();
  const app = new Hono();
  app.use(
    '*',
    shareFairly(
      { webReaderSecret: 'web' },
      (c) => /^\/api\/v1\/(?:attachments\/uploads|downloads)\/(.+)$/.exec(c.req.path)?.[1] ?? null,
    ),
  );
  app.all('*', async (c) => {
    const name = c.req.query('n') ?? '';
    started.push(name);
    await new Promise<void>((resolve) => finish.set(name, resolve));
    if (name.startsWith('fail')) throw new Error('失敗');
    if (!name.startsWith('stream'))
      return c.text(name, 200, { 'content-length': `${name.length}` });
    let close = () => {};
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('a'));
        close = () => controller.close();
      },
    });
    finish.set(`${name}:end`, () => close());
    return c.body(body, 200, c.req.path === '/mcp' ? { 'content-type': 'text/event-stream' } : {});
  });
  app.onError((_, c) => c.text('', 500));
  /** 待っている処理を、始められるところまで進める */
  const settle = () => new Promise((resolve) => setImmediate(resolve));
  return {
    started,
    settle,
    end: async (name: string) => {
      finish.get(name)?.();
      await settle();
    },
    send: async (
      name: string,
      as: { cookie?: string; bearer?: string } = {},
      { path = '/notes', ...init }: { path?: string; method?: string; signal?: AbortSignal } = {},
    ) => {
      const headers = {
        ...(as.cookie && { cookie: `${SESSION_COOKIE}=${as.cookie}` }),
        ...(as.bearer && { authorization: `Bearer ${as.bearer}` }),
      };
      const response = Promise.resolve(app.request(`${path}?n=${name}`, { headers, ...init }));
      await settle();
      return { response };
    },
  };
}

afterEach(() => {
  vi.useRealTimers();
});

const alice = { cookie: 'alice' };
const names = (prefix: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${prefix}${i + 1}`);

describe('1 人の要求が、ほかの人の要求を待たせない', () => {
  it('同じログインの要求は 6 件まで同時に進め、残りは届いた順に待たせる。ほかの人とトークンは待たない', async () => {
    const s = setup();
    for (const name of names('a', 8)) await s.send(name, alice);
    expect(s.started).toEqual(names('a', 6));

    await s.send('b', { cookie: 'bob' });
    await s.send('t', { bearer: 'token' });
    expect(s.started.slice(6)).toEqual(['b', 't']);

    await s.end('a3');
    expect(s.started.at(-1)).toBe('a7');
    await s.end('a1');
    expect(s.started.at(-1)).toBe('a8');
  });

  it('失敗した要求も、終わったら次に譲る', async () => {
    const s = setup();
    for (const name of [...names('fail', 6), 'next']) await s.send(name, alice);
    await s.end('fail1');
    expect(s.started.at(-1)).toBe('next');
  });

  it('待っている間に切れた要求は、処理しない', async () => {
    const s = setup();
    for (const name of names('a', 6)) await s.send(name, alice);
    const gone = new AbortController();
    await s.send('gone', alice, { signal: gone.signal });
    await s.send('next', alice);
    gone.abort();
    await s.end('a1');
    expect(s.started.at(-1)).toBe('next');
    await s.end('a2');
    expect(s.started).not.toContain('gone');
  });

  it('300 件を超えて待たせず、429 で断る。空けば、また受ける', async () => {
    const s = setup();
    for (const name of names('a', 306)) void s.send(name, alice);
    await s.settle();
    const { response } = await s.send('over', alice);
    const refused = await response;
    expect(refused.status).toBe(429);
    expect(refused.headers.get('retry-after')).toBe('1');
    expect(await refused.json()).toMatchObject({
      code: 'TOO_MANY_REQUESTS',
      title: tooManyWaiting.message,
    });
    await s.end('a1');
    await s.send('again', alice);
    for (const name of names('a', 306).slice(1)) await s.end(name);
    expect(s.started.at(-1)).toBe('again');
  });

  it('一括の書き出しは 1 つずつで、送り終えるか受け取る側がやめるまで次を始めない。ほかの要求は待たせない', async () => {
    const s = setup();
    const zip = { path: '/api/v1/notes.zip' };
    const first = await s.send('stream1', alice, zip);
    const second = await s.send('stream2', alice, { path: '/api/v1/me/notes.zip', method: 'POST' });
    // 本人が許した書き出し（一時 URL の中の要求が通るパス）も同じ列に並ぶ
    const approved = { path: '/api/v1/operation-requests/01a2-b/file' };
    await s.send('stream3', alice, approved);
    await s.send('page', alice);
    await s.end('stream1');
    const body = (await first.response).text();
    await s.settle();
    expect(s.started).toEqual(['stream1', 'page']);

    await s.end('stream1:end');
    expect(await body).toBe('a');
    await s.settle();
    expect(s.started.at(-1)).toBe('stream2');

    await s.end('stream2');
    await (await second.response).body?.cancel();
    await s.settle();
    expect(s.started.at(-1)).toBe('stream3');
  });

  it('本文を送らない HEAD の書き出しは、30 秒待たずに次に譲る', async () => {
    const s = setup();
    const path = '/api/v1/notes.zip';
    await s.send('stream1', alice, { path, method: 'HEAD' });
    await s.send('stream2', alice, { path });
    expect(s.started).toEqual(['stream1']);
    await s.end('stream1');
    expect(s.started).toEqual(['stream1', 'stream2']);
  });

  it('大きなファイルは 6 件まで同時に送り、残りは順番に送り始める。その間も、小さな画像とほかの要求は待たない', async () => {
    const s = setup();
    const sent: { got: Promise<Response>; begun: () => boolean }[] = [];
    // 長さの分からないものも、大きいとみなす。送っている数と待っている数のどちらも、小さな画像を並べて進める数に届かせる
    for (const [i, name] of names('stream', 13).entries()) {
      const { response } = await s.send(name, alice, {
        path: i % 2 ? '/html/h1' : '/files/f1/a.mp4',
      });
      let headers = false;
      const got = response.then((res) => {
        headers = true;
        return res;
      });
      sent.push({ got, begun: () => headers });
      await s.end(name);
    }
    const begun = () => sent.filter((one) => one.begun()).length;
    expect(begun()).toBe(6);
    await s.send('image', alice, { path: '/files/f2/b.png' });
    await s.send('page', alice);
    expect(s.started.slice(13)).toEqual(['image', 'page']);

    const body = (await sent[0]?.got)?.text();
    await s.end('stream1:end');
    await body;
    await s.settle();
    expect(begun()).toBe(7);
    expect(sent[6]?.begun()).toBe(true);
  });

  it('大きなファイルの HEAD は、本文を送らないので、送る順番を待たない', async () => {
    const s = setup();
    const path = '/files/f1/a.mp4';
    for (const name of names('stream', 6)) {
      await s.send(name, alice, { path });
      await s.end(name);
    }
    const { response } = await s.send('stream-head', alice, { path, method: 'HEAD' });
    let status = 0;
    void response.then((res) => {
      status = res.status;
    });
    await s.end('stream-head');
    expect(status).toBe(200);
  });

  it('小さなファイルは、送り終えるのを待たずに次に譲る', async () => {
    const s = setup();
    const path = '/files/f1/a.png';
    for (const name of names('a', 7)) await s.send(name, alice, { path });
    expect(s.started).toEqual(names('a', 6));
    await s.end('a1');
    expect(s.started.at(-1)).toBe('a7');
  });

  it('大きなファイルのアップロードが続いても、同じ人のほかの要求は待たない', async () => {
    const s = setup();
    const upload = { path: '/api/v1/attachments' };
    for (const name of names('u', 4)) await s.send(name, alice, upload);
    await s.send('page', alice);
    expect(s.started).toEqual([...names('u', 3), 'page']);
  });

  it('一時 URL へのアップロードは URL ごとに分ける', async () => {
    const s = setup();
    for (const name of names('u', 4))
      await s.send(name, {}, { path: '/api/v1/attachments/uploads/one' });
    await s.send('other', {}, { path: '/api/v1/attachments/uploads/two' });
    expect(s.started).toEqual([...names('u', 3), 'other']);
  });

  it('一時 URL からのダウンロードも URL ごとに分け、ファイルと同じ件数までにする', async () => {
    const s = setup();
    for (const name of names('d', 7)) {
      await s.send(name, {}, { path: '/api/v1/downloads/one' });
    }
    await s.send('other', {}, { path: '/api/v1/downloads/two' });
    expect(s.started).toEqual([...names('d', 6), 'other']);
  });

  it('送りながら処理する MCP の応答は、送り終えるまでを 1 つと数える', async () => {
    const s = setup();
    const agent = { bearer: 'token' };
    const sent = [];
    for (const name of names('stream', 7)) sent.push(await s.send(name, agent, { path: '/mcp' }));
    for (const name of names('stream', 6)) await s.end(name);
    expect(s.started).toEqual(names('stream', 6));
    const [first] = sent;
    const body = (await first?.response)?.text();
    await s.end('stream1:end');
    await body;
    await s.settle();
    expect(s.started.at(-1)).toBe('stream7');
  });

  it('受け取る側が止めた書き出しは、30 秒進まなければ次を待たせない。続きは送る', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = setup();
    const zip = { path: '/api/v1/notes.zip' };
    const first = await s.send('stream1', alice, zip);
    await s.end('stream1');
    for (const name of ['stream2', 'stream3']) await s.send(name, alice, zip);
    vi.advanceTimersByTime(IDLE_MS - 1);
    await s.settle();
    expect(s.started).toEqual(['stream1']);
    vi.advanceTimersByTime(1);
    await s.settle();
    expect(s.started).toEqual(['stream1', 'stream2']);
    // 再開して終わっても、もう 1 つ分は譲らない
    const body = (await first.response).text();
    await s.end('stream1:end');
    expect(await body).toBe('a');
    await s.settle();
    expect(s.started).toEqual(['stream1', 'stream2']);
  });

  it('みんなの分を送る画面サーバーと、だれのものか分からない要求（ログインなど）は待たせない', async () => {
    const s = setup();
    for (const name of names('w', 8)) await s.send(name, { bearer: 'web' });
    for (const name of names('n', 8)) await s.send(name, {}, { path: '/api/v1/auth/code' });
    expect(s.started).toHaveLength(16);
  });
});
