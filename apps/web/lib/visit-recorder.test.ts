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
  const { recordVisits, forgetVisits } = await import('./visit-recorder');
  stop = recordVisits();
  vi.runOnlyPendingTimers();
  return { forgetVisits };
}

function show(state: DocumentVisibilityState) {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(state);
  document.dispatchEvent(new Event('visibilitychange'));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] });
  recordUsage.mockReset().mockResolvedValue(undefined);
  localStorage.clear();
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

it('見ている間の読み込み直しでは送らず、30 分より長く離れたタブに戻ったら送る', async () => {
  await load('/');
  await load('/', { type: 'reload' });
  expect(sent()).toMatchObject([{ from: 'direct' }]);
  show('hidden');
  vi.advanceTimersByTime(AWAY_MS);
  show('visible');
  expect(sent()).toHaveLength(1);
  show('hidden');
  vi.advanceTimersByTime(AWAY_MS + 1);
  show('visible');
  expect(sent()).toMatchObject([{ from: 'direct' }, { from: 'direct' }]);
});

it('ログインの画面では送らず、ログインしたあとに、はじめのきっかけで 1 回だけ送る', async () => {
  await load(`/login?next=${encodeURIComponent('/notes/1?via=mail')}`);
  expect(sent()).toEqual([]);
  await load('/notes/1?via=mail', { referrer: `${window.location.origin}/login` });
  await load('/notes/1', { type: 'reload' });
  expect(sent()).toMatchObject([{ from: 'mail' }]);
  expect(sent()).toHaveLength(1);
});

it('開いたと数えないままログインし直し、SSO のサイトから戻っても、ほかのサイトから来たと数えない', async () => {
  await load('/');
  await load('/login', { referrer: `${window.location.origin}/` });
  await load('/', { referrer: 'https://sso.example.com/' });
  expect(sent()).toMatchObject([{ from: 'direct' }]);
  expect(sent()).toHaveLength(1);
});

it('送れなければ、次に読み込んだときに同じ ID で送り直す', async () => {
  recordUsage.mockRejectedValueOnce(new Error('401'));
  await load('/');
  await Promise.resolve();
  await load('/login');
  await load('/');
  const [first, again] = sent();
  expect(sent()).toHaveLength(2);
  expect(again).toEqual(first);
});

it('端末に残せないブラウザーでも落ちず、タブに戻るたびには送らない', async () => {
  vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => {
    throw new DOMException('禁止', 'SecurityError');
  });
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new DOMException('禁止', 'SecurityError');
  });
  await load('/');
  show('hidden');
  show('visible');
  expect(sent()).toMatchObject([{ from: 'direct' }]);
  expect(sent()).toHaveLength(1);
});

it('ログインの画面のまま離れ、翌日に戻ってログインしたら数える', async () => {
  await load('/');
  await load('/login', { referrer: `${window.location.origin}/` });
  show('hidden');
  vi.advanceTimersByTime(15 * 60 * 60 * 1000);
  show('visible');
  await load('/', { referrer: `${window.location.origin}/login` });
  expect(sent()).toMatchObject([{ from: 'direct' }, { from: 'direct' }]);
});

it('ログインの画面を、翌日にブラウザーを起動し直して開いても、ログインしたら数える', async () => {
  await load('/');
  await load('/login', { referrer: `${window.location.origin}/` });
  show('hidden');
  vi.advanceTimersByTime(15 * 60 * 60 * 1000);
  await load('/login', { type: 'reload' });
  await load('/', { referrer: `${window.location.origin}/login` });
  expect(sent()).toMatchObject([{ from: 'direct' }, { from: 'direct' }]);
});

it('メールから来てログインしないまま離れても、はじめのきっかけで数える', async () => {
  await load(`/login?next=${encodeURIComponent('/notes/1?via=mail')}`);
  show('hidden');
  vi.advanceTimersByTime(AWAY_MS + 1);
  show('visible');
  await load('/notes/1?via=mail', { referrer: `${window.location.origin}/login` });
  expect(sent()).toMatchObject([{ from: 'mail' }]);
  expect(sent()).toHaveLength(1);
});

it('見えたままのタブで使い続けてから、ほかのタブを開いても、戻ってきたと数えない', async () => {
  await load('/');
  for (let i = 0; i < 4; i++) {
    vi.advanceTimersByTime(AWAY_MS / 3);
    document.dispatchEvent(new Event('scroll'));
  }
  await load('/notes/1', { referrer: `${window.location.origin}/` });
  expect(sent()).toHaveLength(1);
});

it('見えたままのタブでも、30 分より長く離れてから操作したら数える', async () => {
  await load('/');
  vi.advanceTimersByTime(AWAY_MS + 1);
  document.dispatchEvent(new Event('pointermove'));
  document.dispatchEvent(new Event('pointermove'));
  expect(sent()).toMatchObject([{ from: 'direct' }, { from: 'direct' }]);
  expect(sent()).toHaveLength(2);
});

it('ブラウザーが先読みしただけの画面は数えず、見せたときに数える', async () => {
  Object.defineProperty(document, 'prerendering', { value: true, configurable: true });
  try {
    await load('/notes/1?via=mail');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(sent()).toEqual([]);
    expect(localStorage.length).toBe(0);
    document.dispatchEvent(new Event('prerenderingchange'));
    expect(sent()).toMatchObject([{ from: 'mail' }]);
  } finally {
    Reflect.deleteProperty(document, 'prerendering');
  }
});

it('ログアウトしたら、同じ端末で続けてログインした次の人も数える', async () => {
  const { forgetVisits } = await load('/');
  forgetVisits();
  show('hidden');
  await load('/login', { referrer: `${window.location.origin}/` });
  await load('/', { referrer: `${window.location.origin}/login` });
  expect(sent()).toMatchObject([{ from: 'direct' }, { from: 'direct' }]);
});
