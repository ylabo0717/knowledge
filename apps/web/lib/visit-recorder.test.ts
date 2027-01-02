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
