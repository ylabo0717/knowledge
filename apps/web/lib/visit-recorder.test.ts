// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { AWAY_MS } from './visit';

const recordUsage = vi.hoisted(() => vi.fn());
vi.mock('./api', () => ({ browserApi: { recordUsage } }));

const sent = () => recordUsage.mock.calls.map(([event]) => event);
let stop = () => {};

/** ページを読み込む。タブごとの状態を持つので、毎回読み込み直す */
async function load(path: string, { referrer = '', type = 'navigate' } = {}) {
  stop();
  vi.resetModules();
  window.history.replaceState(null, '', path);
  vi.spyOn(document, 'referrer', 'get').mockReturnValue(referrer);
  vi.spyOn(performance, 'getEntriesByType').mockReturnValue([{ type } as never]);
  const { recordVisits } = await import('./visit-recorder');
  stop = recordVisits();
  vi.runOnlyPendingTimers();
}

/** アプリの中のリンクで移る。ページは読み込み直さない */
const move = (path: string) => window.history.pushState(null, '', path);
const leave = () => window.dispatchEvent(new Event('pagehide'));
const use = () => document.dispatchEvent(new Event('pointermove'));
const LOGIN = `${window.location.origin}/login`;

function show(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  recordUsage.mockReset().mockResolvedValue(undefined);
  sessionStorage.clear();
});
afterEach(() => {
  stop();
  stop = () => {};
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it('メールのリンクで開いたことを送り、URL から印だけを外す', async () => {
  await load('/notes/1?comment=c-1&via=mail#part');
  expect(sent()).toMatchObject([{ kind: 'visit', from: 'mail' }]);
  expect(window.location.href).toBe(`${window.location.origin}/notes/1?comment=c-1#part`);
});

it('30 分より長く使わなかったタブをまた使ったら送る。隠れていたかは問わない', async () => {
  await load('/');
  vi.advanceTimersByTime(AWAY_MS);
  use();
  expect(sent()).toHaveLength(1);
  vi.advanceTimersByTime(AWAY_MS + 1);
  show('hidden');
  expect(sent()).toHaveLength(1);
  show('visible');
  use();
  expect(sent()).toMatchObject([{ from: 'direct' }, { from: 'direct' }]);
  expect(sent()).toHaveLength(2);
});

it('使い続けている間は、何時間たっても送らない', async () => {
  await load('/');
  for (let i = 0; i < 10; i++) {
    vi.advanceTimersByTime(AWAY_MS);
    use();
  }
  expect(sent()).toHaveLength(1);
});

it('ログインの画面では送らず、ログインしたあとに、はじめのきっかけで 1 回だけ送る', async () => {
  await load(`/login?next=${encodeURIComponent('/notes/1?via=mail')}`);
  vi.advanceTimersByTime(AWAY_MS + 1);
  use();
  expect(sent()).toEqual([]);
  leave();
  await load('/notes/1?via=mail', { referrer: LOGIN });
  expect(sent()).toMatchObject([{ from: 'mail' }]);
  expect(sent()).toHaveLength(1);
});

it('使っている途中でログインが切れ、SSO のサイトから戻っても、ほかのサイトのリンクで来たと数えない', async () => {
  await load('/');
  move('/login?next=%2F');
  leave();
  await load('/', { referrer: 'https://sso.example.com/' });
  expect(sent()).toMatchObject([{ from: 'direct' }, { from: 'direct' }]);
  expect(sent()).toHaveLength(2);
});

it('ログアウトしたあと、同じタブで次の人がログインしたら送る', async () => {
  await load('/');
  await load('/login', { referrer: `${window.location.origin}/` });
  leave();
  await load('/', { referrer: LOGIN });
  expect(sent()).toMatchObject([{ from: 'direct' }, { from: 'direct' }]);
});

it('ログインしていなくても開ける画面から入り、アプリの中で移ったら、はじめのきっかけで送る', async () => {
  await load('/usage-records', { referrer: 'https://portal.example.com/' });
  use();
  expect(sent()).toEqual([]);
  move('/');
  use();
  expect(sent()).toMatchObject([{ from: 'link' }]);
  expect(sent()).toHaveLength(1);
});

it('ログインしていなくても開ける画面から移ったあと、操作しないまま 30 分たっても、はじめのきっかけで送る', async () => {
  await load('/usage-records', { referrer: 'https://portal.example.com/' });
  move('/');
  vi.advanceTimersByTime(31 * 60_000);
  use();
  expect(sent()).toMatchObject([{ from: 'link' }]);
  expect(sent()).toHaveLength(1);
});

it('送れなければ、1 分たってから使ったときか、次に読み込んだときに、同じ ID で送り直す', async () => {
  recordUsage.mockRejectedValue(new Error('通信できない'));
  await load('/');
  await Promise.resolve();
  use();
  expect(sent()).toHaveLength(1);
  vi.advanceTimersByTime(60_000);
  use();
  await Promise.resolve();
  expect(sent()).toHaveLength(2);
  recordUsage.mockResolvedValue(undefined);
  await load('/', { type: 'reload' });
  const [first, ...again] = sent();
  expect(again).toEqual([first, first]);
  vi.advanceTimersByTime(60_000);
  use();
  expect(sent()).toHaveLength(3);
});

it('端末に残せないブラウザーでも落ちず、ページの中だけで覚える', async () => {
  for (const method of ['getItem', 'setItem', 'removeItem'] as const) {
    vi.spyOn(Storage.prototype, method).mockImplementation(() => {
      throw new DOMException('禁止', 'SecurityError');
    });
  }
  await load('/usage-records');
  move('/');
  use();
  expect(sent()).toMatchObject([{ from: 'direct' }]);
});

it('ブラウザーが先読みしただけの画面は数えず、見せたときに送る', async () => {
  Object.defineProperty(document, 'prerendering', { value: true, configurable: true });
  try {
    await load('/notes/1?via=mail');
    show('visible');
    use();
    expect(sent()).toEqual([]);
    expect(sessionStorage.length).toBe(0);
    document.dispatchEvent(new Event('prerenderingchange'));
    expect(sent()).toMatchObject([{ from: 'mail' }]);
  } finally {
    Reflect.deleteProperty(document, 'prerendering');
  }
});

it('ログアウトしたあとのタブで、ほかのサイトやメールのリンクから開き直したら、そのきっかけで送る', async () => {
  for (const [path, from] of [
    ['/login?next=%2Fnotes%2F1', 'link'],
    [`/login?next=${encodeURIComponent('/notes/1?via=mail')}`, 'mail'],
  ] as const) {
    recordUsage.mockClear();
    await load('/login', { referrer: `${window.location.origin}/` });
    leave();
    await load(path, { referrer: 'https://portal.example.com/' });
    leave();
    await load('/notes/1', { referrer: 'https://sso.example.com/' });
    expect(sent()).toMatchObject([{ from }]);
  }
});

it('応答だけが届かなかったあと、30 分より長く離れてまた使ったら、別の 1 件として送る', async () => {
  recordUsage.mockRejectedValueOnce(new Error('応答が届かない'));
  await load('/notes/1?via=mail');
  await Promise.resolve();
  vi.advanceTimersByTime(AWAY_MS + 1);
  use();
  const [first, second, ...rest] = sent();
  expect([first.from, second.from, rest]).toEqual(['mail', 'direct', []]);
  expect(second.id).not.toBe(first.id);
});

it.each([
  [
    'ログインしなくても開ける画面を読み込んでから離れた',
    '/usage-records',
    () => {
      move('/');
      vi.advanceTimersByTime(AWAY_MS + 1);
      use();
    },
    0,
  ],
  ['離れたあとにページを開き直した', '/', () => {}, AWAY_MS + 1],
])(
  '応答だけが届かなかったものを残したまま、%sときも、別の 1 件として送る',
  async (_, path, after, away) => {
    recordUsage.mockRejectedValueOnce(new Error('応答が届かない'));
    await load('/');
    await Promise.resolve();
    vi.advanceTimersByTime(away);
    await load(path);
    after();
    const [first, second, ...rest] = sent();
    expect([first.from, second.from, rest]).toEqual(['direct', 'direct', []]);
    expect(second.id).not.toBe(first.id);
  },
);

it('送れなかったあと、30 分たたないうちに読み込み直したら、はじめのきっかけのまま送り直す', async () => {
  recordUsage.mockRejectedValueOnce(new Error('通信できない'));
  await load('/notes/1?via=mail');
  await Promise.resolve();
  await load('/notes/1', { type: 'reload' });
  const [first, second, ...rest] = sent();
  expect([first.from, rest]).toEqual(['mail', []]);
  expect(second).toEqual(first);
});

it('応答だけが届かなかったあと、ちょうど 30 分でまた使ったら、同じ 1 件を送り直す', async () => {
  recordUsage.mockRejectedValueOnce(new Error('応答が届かない'));
  await load('/notes/1?via=mail');
  await Promise.resolve();
  vi.advanceTimersByTime(AWAY_MS);
  use();
  const [first, ...again] = sent();
  expect(again).toEqual([first]);
});
