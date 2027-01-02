import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import type { Viewer } from '../domain/note.js';
import type { VisitSource } from '../domain/usage.js';
import type { UsageStatsRepository } from '../ports/index.js';
import { memorySiteSettings } from './memory-site-settings.js';
import { getUsagePeople } from './usage-people.js';

/** 期間は 2026-12-01 から 12-10 まで */
const range = { from: '2026-12-01', to: '2026-12-10' };
/** きっかけの記録の始まり。利用の記録より遅く始めた */
const VISITS_SINCE = '2026-12-04';
const admin: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };

/** 1 人についてありうること。used の null は、期間に使っていないこと */
const joins = [
  { day: range.to, disabled: false, counted: true },
  { day: '2026-12-11', disabled: false, counted: false },
  { day: '2026-11-01', disabled: true, counted: false },
];
const uses = [
  null,
  { reads: 0, published: 0 },
  { reads: 1, published: 0 },
  { reads: 0, published: 1 },
  { reads: 2, published: 3 },
];
const openings: VisitSource[][] = [[], ['direct'], ['mail'], ['direct', 'mail'], ['mail', 'link']];
const likes = [null, { during: false }, { during: true }];

const histories = joins.flatMap((join) =>
  uses.flatMap((used) =>
    openings.flatMap((visits) => likes.map((liked) => ({ join, used, visits, liked }))),
  ),
);

/** 較正に使う、はじめに当てはまる場面の番号 */
const where = (test: (h: (typeof histories)[number]) => boolean) => histories.findIndex(test);

type Seen = {
  people: number;
  used: number[];
  like: number[];
  /** きっかけごとの、人数と回数 */
  visits: Record<VisitSource, [people: number, count: number]>;
  visitsSince: string | null;
  recordedSince: string | null;
  mailOnly: number;
};

const change = (corrupt: (seen: Seen) => Seen) => (trace: readonly Observation[]) =>
  trace.map(({ checkpoint, value }) => ({ checkpoint, value: corrupt(value as Seen) }));

oracleProperty({
  id: 'usage-people-split',
  owns: ['src/usecases/usage-people.ts#getUsagePeople'],
  law: {
    statement:
      '数えるのは、期間の終わりまでに登録した、無効でない人だけ。期間に使った人は、公開した・読んだだけ・どちらもしていない、のちょうど 1 つに入り、行いは、期間にした・前にだけした・したことがない、のちょうど 1 つに入る。開いた人数と回数は、きっかけごとに合わせ、いつからの記録かを添える。通知メールからだけ開いた人は、ほかのきっかけが 1 つもない人',
    authority: '契約の usagePeople',
    limits:
      '行いはいいねで代表させる。行いときっかけの記録から行を作るところは、接続口の共通テストで確かめる。',
  },
  histories,
  label: (h) => JSON.stringify(h),
  // いつもいる 1 人（読んだだけ・前にいいねした・自分で開いた）に、調べる 1 人を足す
  model: ({ join: { counted }, used, visits, liked }): Seen => {
    const one = (yes: boolean) => (counted && yes ? 1 : 0);
    return {
      people: 1 + one(true),
      used: [
        one(used !== null && used.published > 0),
        1 + one(used !== null && used.published === 0 && used.reads > 0),
        one(used !== null && used.published === 0 && used.reads === 0),
      ],
      like: [one(liked?.during === true), 1 + one(liked?.during === false), one(liked === null)],
      visits: {
        direct: [1 + one(visits.includes('direct')), 1 + 2 * one(visits.includes('direct'))],
        mail: [one(visits.includes('mail')), 2 * one(visits.includes('mail'))],
        link: [one(visits.includes('link')), 2 * one(visits.includes('link'))],
      },
      visitsSince: VISITS_SINCE,
      recordedSince: range.from,
      mailOnly: one(visits.length === 1 && visits[0] === 'mail'),
    };
  },
  driver: async ({ join, used, visits, liked }, observe) => {
    const row = { days: 1, quests: 0, found: 0 };
    const opened = { direct: 0, mail: 0, link: 0 };
    for (const from of visits) opened[from] = 2;
    const stats = {
      activeRange: async () => range,
      firstVisitDay: async () => VISITS_SINCE,
      registrations: async () => [
        { userId: 'always', day: '2026-01-05', disabled: false },
        { userId: 'x', day: join.day, disabled: join.disabled },
      ],
      totals: async () => [
        { userId: 'always', ...row, reads: 1, published: 0 },
        ...(used ? [{ userId: 'x', ...row, ...used }] : []),
      ],
      actors: async () => [
        { userId: 'always', act: 'like', during: false },
        ...(liked ? [{ userId: 'x', act: 'like', ...liked }] : []),
      ],
      visitors: async () => [
        { userId: 'always', direct: 1, mail: 0, link: 0 },
        // 接続口は、一度も開いていない人の行を返さない
        ...(visits.length > 0 ? [{ userId: 'x', ...opened }] : []),
      ],
    } as Partial<UsageStatsRepository> as UsageStatsRepository;
    try {
      const found = await getUsagePeople(
        {
          stats,
          clock: { now: () => new Date('2026-12-22T12:00:00+09:00') },
          siteSettings: memorySiteSettings(),
        },
        admin,
        range,
      );
      if (found === 'forbidden') return observe('内訳', found);
      const like = found.acts.find((a) => a.act === 'like');
      observe('内訳', {
        people: found.people,
        used: [found.used.published, found.used.readOnly, found.used.neither],
        like: [like?.during, like?.before, like?.never],
        visits: Object.fromEntries(found.visits.sources.map((s) => [s.from, [s.people, s.count]])),
        visitsSince: found.visits.recordedSince,
        recordedSince: found.recordedSince,
        mailOnly: found.visits.mailOnly,
      });
    } catch (error) {
      observe('内訳', String(error));
    }
  },
  check: (_, trace, expected) => differs('内訳', 'split', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '期間のあとに登録した人も数える',
      history: { enumerated: where((h) => h.join.day > range.to) },
      law: 'split',
      corrupt: change((seen) => ({ ...seen, people: 2 })),
    },
    {
      name: '公開も読みもした人を、両方に数える',
      history: { enumerated: where((h) => h.used?.published === 3) },
      law: 'split',
      corrupt: change((seen) => ({ ...seen, used: [1, 2, 0] })),
    },
    {
      name: '前にだけした人を、したことがない人に数える',
      history: { enumerated: where((h) => h.liked?.during === false) },
      law: 'split',
      corrupt: change((seen) => ({ ...seen, like: [0, 1, 1] })),
    },
    {
      name: '開いた回数の代わりに、人数を返す',
      history: { enumerated: where((h) => h.visits.length === 1) },
      law: 'split',
      corrupt: change((seen) => ({ ...seen, visits: { ...seen.visits, direct: [2, 2] } })),
    },
    {
      name: '自分でも開いた人を、通知メールからだけ開いた人に数える',
      history: { enumerated: where((h) => h.visits.join() === 'direct,mail') },
      law: 'split',
      corrupt: change((seen) => ({ ...seen, mailOnly: 1 })),
    },
  ],
});
