import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import { startOrder } from './testing.js';
import { limitUploads, MULTIPART_OVERHEAD_BYTES } from './uploads.js';

/** 本文を読んだあと、open を呼ぶまで処理が終わらない API。started は、本文を読み終えた順の要求 */
function setup() {
  const uploads = limitUploads();
  const started = startOrder();
  let open = () => {};
  const opened = new Promise<void>((resolve) => {
    open = resolve;
  });
  const running = new Map<string, number>();
  const peak = new Map<string, number>();
  const count = (key: string, change: number) => {
    const now = (running.get(key) ?? 0) + change;
    running.set(key, now);
    peak.set(key, Math.max(peak.get(key) ?? 0, now));
  };
  const app = new Hono();
  app.use('/:user/:name', (c, next) => uploads.enter(c.req.param('user'), c, next));
  app.use(
    '/:user/:name',
    uploads.receive({ maxSize: 10, onError: (c) => c.text('大きすぎる', 413) }),
  );
  app.post('/:user/:name', async (c) => {
    const { user, name } = c.req.param();
    // 名前が s で始まるものは小さく、合計に数えない
    const keys = name.startsWith('s') ? [] : [user, 'all'];
    for (const key of keys) count(key, 1);
    const text = await c.req.text();
    started.add(name);
    await opened;
    for (const key of keys) count(key, -1);
    if (name === 'fail') throw new Error('失敗');
    return c.text(text);
  });
  app.onError((_, c) => c.text('', 500));
  return {
    started,
    peak,
    open: () => open(),
    send: (user: string, name: string, bytes: number | null, body: BodyInit = name) =>
      app.request(`/${user}/${name}`, {
        method: 'POST',
        body,
        headers: bytes === null ? {} : { 'content-length': `${bytes}` },
        ...(body instanceof ReadableStream ? { duplex: 'half' } : {}),
      }),
  };
}

const small = IMAGE_MAX_BYTES + MULTIPART_OVERHEAD_BYTES;
const large = small + 1;

describe('アップロードの順番', () => {
  it('大きなファイルをメモリーに読むのは、1 人 2 件、全体で 4 件まで。小さなファイルは、その順番を待たない', async () => {
    const s = setup();
    const sent = ['a1', 'a2', 'a3'].map((name) => s.send('alice', name, large));
    await s.started.reached(2);
    // 長さの分からないものも、大きいとみなす
    sent.push(...['b1', 'b2', 'b3'].map((name) => s.send('bob', name, null)));
    await s.started.reached(4);
    sent.push(s.send('carol', 'c1', large), s.send('carol', 's1', small));
    await s.started.reached(5);
    expect(s.started.names[4]).toBe('s1');

    s.open();
    const bodies = await Promise.all(sent.map(async (res) => (await res).text()));
    expect(bodies).toEqual(['a1', 'a2', 'a3', 'b1', 'b2', 'b3', 'c1', 's1']);
    expect(Object.fromEntries(s.peak)).toEqual({ alice: 2, bob: 2, carol: 1, all: 4 });
  });

  it('長さの分からない本文は、上限を超えたところで受け取るのをやめて断り、次に譲る', async () => {
    const s = setup();
    s.open();
    for (let i = 0; i < 4; i++) {
      let sent = 0;
      const endless = new ReadableStream<Uint8Array>(
        { pull: (controller) => controller.enqueue(new Uint8Array(++sent && 4)) },
        { highWaterMark: 0 },
      );
      expect((await s.send('alice', 'big', null, endless)).status).toBe(413);
      expect(sent).toBe(3);
    }
    expect(s.started.names).toEqual([]);
    expect(await (await s.send('alice', 'ok', null, '0123456789')).text()).toBe('0123456789');
  });

  it('届く途中で切れたら、処理せずに次に譲る。失敗した処理も次に譲る', async () => {
    const s = setup();
    s.open();
    const cut = () =>
      new ReadableStream({
        pull(controller) {
          controller.error(new Error('接続が切れた'));
        },
      });
    const broken = ['x', 'y', 'z'].map((name) => s.send('alice', name, large, cut()));
    expect((await Promise.all(broken)).map((res) => res.status)).toEqual([500, 500, 500]);
    expect(s.started.names).toEqual([]);

    for (let i = 0; i < 3; i++) expect((await s.send('alice', 'fail', large)).status).toBe(500);
    expect(await (await s.send('alice', 'next', large)).text()).toBe('next');
  });
});
