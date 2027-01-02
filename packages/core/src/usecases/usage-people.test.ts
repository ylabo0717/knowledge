import { expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import type { UsageStatsRepository } from '../ports/index.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { getUsagePeople } from './usage-people.js';

const now = new Date('2026-12-22T00:30:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };

const person = (userId: string, disabled = false) => ({ userId, day: '2026-01-05', disabled });
const used = (userId: string, reads: number, published: number) => ({
  ...{ userId, days: 1, reads, published, quests: 0, found: 0 },
});

const setup = (answers: Partial<UsageStatsRepository> = {}) => ({
  stats: {
    activeRange: async () => null,
    firstVisitDay: async () => null,
    registrations: async () => [],
    totals: async () => [],
    actors: async () => [],
    visitors: async () => [],
    ...answers,
  } as Partial<UsageStatsRepository> as UsageStatsRepository,
  clock: { now: () => now },
  siteSettings: memorySiteSettings(),
});

it('使った人・したことがある人・開いたきっかけを、人数と回数で返す', async () => {
  const deps = setup({
    activeRange: async () => ({ from: '2026-01-05', to: '2026-12-22' }),
    firstVisitDay: async () => '2026-12-09',
    registrations: async () => [
      ...['writer', 'reader', 'looker', 'absent'].map((id) => person(id)),
      person('left', true),
    ],
    totals: async () => [
      used('writer', 3, 1),
      used('reader', 2, 0),
      used('looker', 0, 0),
      used('left', 5, 5),
    ],
    actors: async () => [
      { userId: 'writer', act: 'like', during: true },
      { userId: 'reader', act: 'like', during: false },
      { userId: 'left', act: 'like', during: true },
    ],
    visitors: async () => [
      { userId: 'writer', direct: 4, mail: 2, link: 0 },
      { userId: 'reader', direct: 0, mail: 1, link: 0 },
      { userId: 'left', direct: 0, mail: 9, link: 0 },
    ],
  });
  const never = { during: 0, before: 0, never: 4 };
  expect(await getUsagePeople(deps, admin, {})).toEqual({
    from: '2026-11-24',
    to: '2026-12-21',
    recordedSince: '2026-01-05',
    people: 4,
    used: { published: 1, readOnly: 1, neither: 1 },
    acts: [
      { act: 'read', ...never },
      { act: 'publish', ...never },
      { act: 'like', during: 1, before: 1, never: 2 },
      { act: 'comment', ...never },
      { act: 'bookmark', ...never },
    ],
    visits: {
      recordedSince: '2026-12-09',
      sources: [
        { from: 'direct', people: 1, count: 4 },
        { from: 'mail', people: 2, count: 3 },
        { from: 'link', people: 0, count: 0 },
      ],
      mailOnly: 1,
    },
  });
});

it('だれもいなくても、0 と空の始まりで返す', async () => {
  expect(await getUsagePeople(setup(), admin, {})).toMatchObject({
    recordedSince: null,
    people: 0,
    used: { published: 0, readOnly: 0, neither: 0 },
    visits: { recordedSince: null, mailOnly: 0 },
  });
});

it('管理者でない人には返さない', async () => {
  const member: Viewer = { kind: 'session', userId: 'alice', role: 'member' };
  expect(await getUsagePeople(setup(), member, {})).toBe('forbidden');
});
