import { expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import type { DayRange, UsageFeature } from '../domain/usage-stats.js';
import type { UsageStatsRepository } from '../ports/index.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { getUsageWriting } from './usage-writing.js';

/** 日本時間の 2026-12-22（火）の 0 時 30 分。UTC ではまだ 21 日 */
const now = new Date('2026-12-22T00:30:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };

const setup = (answers: Partial<UsageStatsRepository> = {}) => ({
  stats: {
    activeRange: async () => ({ from: '2026-01-05', to: '2026-12-22' }),
    totals: async () => [],
    stumbles: async () => [],
    featureDays: async () => [],
    publishChecks: async () => ({ direct: 0, reopened: 0, unpublished: 0 }),
    publishedNotes: async () => [],
    ...answers,
  } as UsageStatsRepository,
  siteSettings: memorySiteSettings(),
  clock: { now: () => now },
});

async function written(answers: Partial<UsageStatsRepository>) {
  const result = await getUsageWriting(setup(answers), admin, {});
  if (result === 'forbidden') throw new Error('管理者なのに断られた');
  return result;
}

it('管理者の画面のセッションでなければ返さない', async () => {
  const viewers: Viewer[] = [
    { kind: 'session', userId: 'member', role: 'member' },
    { kind: 'token', userId: 'admin', tokenId: 'token', scopes: ['notes:read'] } as Viewer,
  ];
  for (const viewer of viewers) {
    expect(await getUsageWriting(setup(), viewer, {})).toBe('forbidden');
  }
});

it('公開した数は昨日までの 28 日で、そのあとの 7 日を追うものは、7 日前までの 28 日で数える', async () => {
  const asked: Record<string, DayRange> = {};
  const checks = { direct: 5, reopened: 2, unpublished: 1 };
  const total = { days: 1, reads: 0, quests: 0, found: 0 };
  const writing = await written({
    totals: async (range) => {
      asked.totals = range;
      return [
        { userId: 'a', ...total, published: 3 },
        { userId: 'b', ...total, published: 1 },
        { userId: 'c', ...total, published: 0 },
      ];
    },
    publishChecks: async (range) => {
      asked.checks = range;
      return checks;
    },
    publishedNotes: async (range) => {
      asked.notes = range;
      return [];
    },
  });
  const recent = { from: '2026-11-24', to: '2026-12-21' };
  const followed = { from: '2026-11-17', to: '2026-12-14' };
  expect(asked).toEqual({ totals: recent, checks: followed, notes: followed });
  expect(writing).toMatchObject({
    ...recent,
    recordedSince: '2026-01-05',
    publications: { count: 4, people: 2 },
    followed: { ...followed, checks },
  });
});

it('公開したノートを、7 日のうちに読んだ人の数と、最初の反応までの日数で分ける', async () => {
  const { followed } = await written({
    publishedNotes: async () => [
      { readers: 0, reactedAfterDays: null },
      { readers: 2, reactedAfterDays: 0 },
      { readers: 3, reactedAfterDays: 0 },
      { readers: 10, reactedAfterDays: 6 },
      { readers: 0, reactedAfterDays: 7 },
    ],
  });
  expect(followed).toMatchObject({
    notes: 5,
    readers: [
      { min: 0, max: 0, notes: 2 },
      { min: 1, max: 2, notes: 1 },
      { min: 3, max: 9, notes: 1 },
      { min: 10, max: null, notes: 1 },
    ],
    reactions: {
      days: [
        { min: 0, max: 0, notes: 2 },
        { min: 1, max: 6, notes: 1 },
        { min: 7, max: null, notes: 1 },
      ],
      none: 1,
    },
  });
});

it('書く操作のつまずきだけを数える', async () => {
  const stumble = (operation: string | null, code: string) => ({
    ...{ userId: 'a', operation, code, count: 1 },
  });
  const { stumbles } = await written({
    stumbles: async () => [
      stumble('notes.publish', 'SECRETS_FOUND'),
      stumble(null, 'FILE_TOO_LARGE'),
      stumble(null, 'PAGE_NOT_FOUND'),
      stumble('comments.create', 'FORBIDDEN'),
      stumble('admin.users.setRole', 'OWN_ROLE'),
    ],
  });
  expect(stumbles.people).toBe(1);
  expect(stumbles.items.map((i) => i.code).toSorted()).toEqual(['FILE_TOO_LARGE', 'SECRETS_FOUND']);
});

it('書く機能を、1 日だけ使った人と 2 日以上使った人に分ける', async () => {
  const asked: (readonly UsageFeature[])[] = [];
  const { features } = await written({
    featureDays: async (_, features) => {
      asked.push(features);
      return [
        { userId: 'a', feature: 'tag', days: 1 },
        { userId: 'b', feature: 'tag', days: 3 },
        { userId: 'a', feature: 'ai', days: 2 },
      ];
    },
  });
  expect(asked).toEqual([['attachment', 'tag', 'daily_note', 'ai']]);
  expect(features).toEqual([
    { feature: 'attachment', once: 0, repeated: 0 },
    { feature: 'tag', once: 1, repeated: 1 },
    { feature: 'daily_note', once: 0, repeated: 0 },
    { feature: 'ai', once: 0, repeated: 1 },
  ]);
});
