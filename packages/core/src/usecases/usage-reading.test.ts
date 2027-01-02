import { describe, expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import type { UsageStatsRepository } from '../ports/index.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { getUsageReading, getUsageSearches } from './usage-reading.js';

/** 日本時間の 2026-12-22（火）の 0 時 30 分。UTC ではまだ 21 日 */
const now = new Date('2026-12-22T00:30:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };
const recent = { from: '2026-11-24', to: '2026-12-21' };

/** 渡したものを返す接続口。渡していない口を呼ぶと失敗する */
const setup = (answers: Partial<UsageStatsRepository>) => ({
  stats: {
    activeRange: async () => ({ from: '2026-01-05', to: '2026-12-22' }),
    ...answers,
  } as UsageStatsRepository,
  siteSettings: memorySiteSettings(),
  clock: { now: () => now },
});

const reading = (answers: Partial<UsageStatsRepository> = {}) =>
  setup({
    viewingSeconds: async () => [],
    entrances: async () => [],
    stumbles: async () => [],
    featureDays: async () => [],
    ...answers,
  });

async function read(answers: Partial<UsageStatsRepository>) {
  const result = await getUsageReading(reading(answers), admin, {});
  if (result === 'forbidden') throw new Error('管理者なのに断られた');
  return result;
}

it('管理者の画面のセッションでなければ、どちらも返さない', async () => {
  const viewers: Viewer[] = [
    { kind: 'session', userId: 'member', role: 'member' },
    { kind: 'token', userId: 'admin', tokenId: 'token', scopes: ['notes:read'] } as Viewer,
  ];
  for (const viewer of viewers) {
    expect(await getUsageSearches(setup({}), viewer, { limit: 5 })).toBe('forbidden');
    expect(await getUsageReading(setup({}), viewer, {})).toBe('forbidden');
  }
});

describe('getUsageSearches', () => {
  it('昨日までの 28 日の終わり方と言葉を返す', async () => {
    const quests = { direct: 3, retried: 1, notOpened: 2, noResults: 1 };
    const word = { q: 'VPN', quests, people: 4, unfoundPeople: 2 };
    const pair = { first: 'オンボ', found: 'オンボーディング', count: 1, people: 1 };
    const asked: unknown[] = [];
    const deps = setup({
      searches: async (...args) => {
        asked.push(args);
        return {
          quests,
          words: { total: 1200, items: [word] },
          retried: { total: 1, items: [pair] },
        };
      },
    });
    expect(await getUsageSearches(deps, admin, { limit: 5 })).toEqual({
      ...recent,
      recordedSince: '2026-01-05',
      quests,
      words: { total: 1200, items: [word] },
      retried: { total: 1, items: [pair] },
    });
    expect(asked).toEqual([[recent, 5]]);
  });
});

describe('getUsageReading', () => {
  it.each([
    [{}, recent],
    // 今日はまだ途中なので、昨日までにする
    [{ to: '2026-12-22' }, recent],
    [{ to: '2026-06-30' }, { from: '2026-06-03', to: '2026-06-30' }],
    [
      { from: '2026-01-10', to: '2026-06-30' },
      { from: '2026-01-10', to: '2026-06-30' },
    ],
    [
      { from: '2026-07-10', to: '2026-06-30' },
      { from: '2026-06-30', to: '2026-06-30' },
    ],
  ])('%o を頼まれたら %o で数える', async (query, range) => {
    expect(await getUsageReading(reading(), admin, query)).toMatchObject(range);
  });

  it('記事を見ていた時間を、区切りごとに数え、平均を出す', async () => {
    const { openings } = await read({
      viewingSeconds: async () => [
        { seconds: 0, count: 2 },
        { seconds: 9, count: 1 },
        { seconds: 10, count: 1 },
        { seconds: 60, count: 3 },
        { seconds: 601, count: 1 },
      ],
      entrances: async () => [
        { userId: 'a', from: 'search', count: 5 },
        { userId: 'a', from: 'feed', count: 1 },
        { userId: 'b', from: 'search', count: 2 },
      ],
    });
    expect(openings).toEqual({
      count: 8,
      people: 2,
      averageSeconds: 100,
      seconds: [
        { min: 0, max: 9, count: 3 },
        { min: 10, max: 59, count: 1 },
        { min: 60, max: 179, count: 3 },
        { min: 180, max: 599, count: 0 },
        { min: 600, max: null, count: 1 },
      ],
    });
    expect((await read({})).openings).toMatchObject({ count: 0, people: 0, averageSeconds: null });
  });

  it('入口ごとに、1 回でも開いた人を多い順に数える', async () => {
    const { entrances } = await read({
      entrances: async () => [
        { userId: 'a', from: 'feed', count: 9 },
        { userId: 'a', from: 'search', count: 1 },
        { userId: 'b', from: 'search', count: 1 },
        { userId: 'b', from: 'bookmarks', count: 1 },
      ],
    });
    expect(entrances).toEqual([
      { from: 'search', people: 2 },
      { from: 'bookmarks', people: 1 },
      { from: 'feed', people: 1 },
    ]);
  });

  it('読む人のつまずきを、起きたことごとに数える。書く操作と管理者の操作は含めず、ログインの前の人は人数に入れない', async () => {
    const stumble = (userId: string | null, operation: string | null, code: string, count = 1) => ({
      userId,
      operation,
      code,
      count,
    });
    const { stumbles } = await read({
      stumbles: async () => [
        stumble('a', null, 'PAGE_NOT_FOUND', 3),
        stumble('b', null, 'PAGE_NOT_FOUND'),
        stumble('a', 'comments.create', 'FORBIDDEN'),
        stumble(null, 'auth.login', 'LOGIN_FAILED', 9),
        stumble('c', 'notes.publish', 'SECRETS_FOUND', 5),
        stumble('c', null, 'FILE_TOO_LARGE', 5),
        stumble('c', 'admin.users.setRole', 'OWN_ROLE', 5),
      ],
    });
    expect(stumbles).toEqual({
      people: 2,
      items: [
        { operation: 'auth.login', code: 'LOGIN_FAILED', people: 0, count: 9 },
        { operation: null, code: 'PAGE_NOT_FOUND', people: 2, count: 4 },
        { operation: 'comments.create', code: 'FORBIDDEN', people: 1, count: 1 },
      ],
    });
  });

  it('機能ごとに、1 日だけ使った人と 2 日以上使った人を分ける', async () => {
    const { features } = await read({
      featureDays: async () => [
        { userId: 'a', feature: 'like', days: 1 },
        { userId: 'b', feature: 'like', days: 2 },
        { userId: 'c', feature: 'like', days: 9 },
        { userId: 'a', feature: 'follow', days: 1 },
      ],
    });
    expect(features).toEqual([
      { feature: 'like', once: 1, repeated: 2 },
      { feature: 'bookmark', once: 0, repeated: 0 },
      { feature: 'comment', once: 0, repeated: 0 },
      { feature: 'follow', once: 1, repeated: 0 },
    ]);
  });
});
