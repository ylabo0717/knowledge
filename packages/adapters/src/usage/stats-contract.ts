import {
  type ActiveDay,
  type QuestOutcome,
  READER_FEATURES,
  type TallyCount,
  type TallyMetric,
  tagKey,
  tagKeyText,
  type UsageFeature,
  type UsageStatsRepository,
  WRITER_FEATURES,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import type { UsageFacts } from './stats-memory.js';

/** 事実を入れて、それを数える実装を返す。テストごとに呼び、前のテストの事実は残さない */
export type CreateUsageStats = (facts: UsageFacts) => Promise<UsageStatsRepository>;

/**
 * 利用の統計の接続口に共通のテスト。もとの記録から「使った日」を作る rollup は、記録の表を持つ実装だけのものなので、実装ごとに確かめる。
 * どの実装も、このテストを通ること。
 */
export function describeUsageStatsRepository(name: string, create: CreateUsageStats) {
  describe(`UsageStatsRepository: ${name}`, () => {
    const [alice, bob, carol] = [1, 2, 3].map(() => crypto.randomUUID()) as [
      string,
      string,
      string,
    ];
    const nothing = { reads: 0, published: 0, quests: 0, found: 0 };
    const used = (userId: string, ...days: string[]): ActiveDay[] =>
      days.map((day) => ({ userId, day, ...nothing }));
    const did = (userId: string, day: string, done: Partial<ActiveDay>): ActiveDay => ({
      ...{ userId, day, ...nothing, ...done },
    });
    const use = (userId: string, day: string, feature: UsageFeature) => ({ userId, day, feature });
    const facts = (some: Partial<UsageFacts>): UsageFacts => ({
      registrations: [],
      activeDays: [],
      shared: [],
      openings: [],
      quests: [],
      stumbles: [],
      uses: [],
      visits: [],
      checks: [],
      notes: [],
      articles: [],
      reactions: [],
      ...some,
    });
    /** 項目の並びによらない、並べ替えの鍵 */
    const keyOf = (row: object) => JSON.stringify(Object.entries(row).toSorted());
    const byUser = <T extends { userId: string | null }>(rows: T[]) =>
      rows.toSorted((a, b) => (keyOf(a) < keyOf(b) ? -1 : 1));

    it('使った日と利用の記録の、いちばん古い日と新しい日を返す。なければ null', async () => {
      const empty = await create(facts({}));
      expect(await empty.activeRange()).toBeNull();
      expect(await empty.firstEventDay()).toBeNull();
      expect(await empty.firstSharedDay()).toBeNull();
      const stats = await create(
        facts({
          registrations: [alice, bob].map((userId) => ({
            ...{ userId, day: '2026-10-01', disabled: false },
          })),
          activeDays: [...used(alice, '2026-12-03'), ...used(bob, '2026-11-02', '2026-12-01')],
          openings: [
            { userId: alice, day: '2026-12-03', from: 'search' },
            { userId: alice, day: '2026-11-01', from: 'search' },
          ],
          shared: [
            { userId: bob, day: '2026-10-20' },
            { userId: alice, day: '2026-10-08' },
          ],
        }),
      );
      expect(await stats.activeRange()).toEqual({ from: '2026-11-02', to: '2026-12-03' });
      expect(await stats.firstSharedDay()).toBe('2026-10-08');
      expect(await stats.firstEventDay()).toBe('2026-11-01');
    });

    it('初めてノートを見せた日に、読まれた日は混ぜない', async () => {
      const article = {
        ...{ id: crypto.randomUUID(), title: '手順', ownerId: alice, tags: [], characters: 1 },
        days: [{ day: '2026-10-01', reads: 1, likes: 0, seconds: [] }],
      };
      const notes = [{ day: '2026-10-20', readers: 1, reactedAfterDays: null }];
      const read = await create(facts({ articles: [article] }));
      expect(await read.firstSharedDay()).toBeNull();
      const shared = await create(facts({ articles: [article], notes }));
      expect(await shared.firstSharedDay()).toBe('2026-10-20');
    });

    it('決めた日より前の「使った日」だけを消し、消した数を返す', async () => {
      const stats = await create(
        facts({
          activeDays: [...used(alice, '2026-11-01', '2026-11-02'), ...used(bob, '2026-10-31')],
          visits: [
            { userId: alice, day: '2026-11-01', from: 'direct', count: 1 },
            { userId: alice, day: '2026-11-02', from: 'mail', count: 1 },
          ],
        }),
      );
      expect(await stats.firstVisitDay()).toBe('2026-11-01');
      expect(await stats.deleteActiveDaysBefore('2026-11-02')).toBe(2);
      expect(await stats.firstVisitDay()).toBe('2026-11-02');
      expect(await stats.activeRange()).toEqual({ from: '2026-11-02', to: '2026-11-02' });
      expect(await stats.deleteActiveDaysBefore('2026-11-02')).toBe(0);
    });

    it('期間ごとに、使った人を、前の期間も使った人・しばらくぶりの人・初めての人に分けて数える', async () => {
      const stats = await create(
        facts({
          activeDays: [
            // 週は月曜から。日曜の 12-13 は 12-07 の週
            ...used(alice, '2026-12-02', '2026-12-13', '2026-12-14', '2026-12-16'),
            // 範囲より前に使っていれば、初めてではない
            ...used(bob, '2026-11-10', '2026-12-08'),
            ...used(carol, '2026-12-15', '2026-12-25'),
          ],
        }),
      );
      expect(await stats.activeUsers('week', { from: '2026-12-07', to: '2026-12-27' })).toEqual(
        new Map([
          ['2026-12-07', { continuing: 1, returning: 1, first: 0 }],
          ['2026-12-14', { continuing: 1, returning: 0, first: 1 }],
          ['2026-12-21', { continuing: 1, returning: 0, first: 0 }],
        ]),
      );
    });

    it('公開した人も、公開した日だけを見て同じ分け方で数え、公開した月を返す', async () => {
      const wrote = (userId: string, day: string, published: number) => ({
        ...{ userId, day, ...nothing, published },
      });
      const stats = await create(
        facts({
          activeDays: [
            // 前の週は使っただけなので、続けて公開した人にはしない
            wrote(alice, '2026-11-10', 1),
            wrote(alice, '2026-12-08', 0),
            wrote(alice, '2026-12-14', 2),
            wrote(alice, '2026-12-15', 1),
            wrote(bob, '2026-12-08', 1),
            wrote(bob, '2026-12-16', 1),
            wrote(carol, '2026-12-01', 0),
            wrote(carol, '2026-12-17', 1),
          ],
        }),
      );
      expect(await stats.publishers('week', { from: '2026-12-07', to: '2026-12-20' })).toEqual(
        new Map([
          ['2026-12-07', { continuing: 0, returning: 0, first: 1 }],
          ['2026-12-14', { continuing: 1, returning: 1, first: 1 }],
        ]),
      );
      expect(byUser(await stats.publishedMonths())).toEqual(
        byUser([
          { userId: alice, month: '2026-11-01' },
          { userId: alice, month: '2026-12-01' },
          { userId: bob, month: '2026-12-01' },
          { userId: carol, month: '2026-12-01' },
        ]),
      );
    });

    it('古い「使った日」を消したあとも、前から使っている人と、前に公開した人を、初めての人に数えない', async () => {
      const wrote = (userId: string, ...days: string[]): ActiveDay[] =>
        days.map((day) => ({ userId, day, ...nothing, published: 1 }));
      const stats = await create(
        facts({
          registrations: [
            { userId: alice, day: '2025-01-10', disabled: false },
            { userId: bob, day: '2026-11-30', disabled: false },
            { userId: carol, day: '2026-12-08', disabled: false },
          ],
          activeDays: [
            ...wrote(alice, '2025-01-10', '2026-12-08'),
            ...wrote(bob, '2026-11-30', '2026-12-08'),
            ...wrote(carol, '2026-12-08'),
          ],
          shared: [
            { userId: alice, day: '2025-01-10' },
            { userId: alice, day: '2026-12-08' },
            { userId: bob, day: '2026-11-30' },
            { userId: bob, day: '2026-12-08' },
            { userId: carol, day: '2026-12-08' },
          ],
        }),
      );
      await stats.deleteActiveDaysBefore('2026-12-01');
      const range = { from: '2026-12-07', to: '2026-12-13' };
      const counts = new Map([['2026-12-07', { continuing: 1, returning: 1, first: 1 }]]);
      expect(await stats.activeUsers('week', range)).toEqual(counts);
      expect(await stats.publishers('week', range)).toEqual(counts);
      expect(byUser(await stats.publishedMonths())).toEqual(
        byUser([
          { userId: alice, month: '2025-01-01' },
          { userId: alice, month: '2026-12-01' },
          { userId: bob, month: '2026-11-01' },
          { userId: bob, month: '2026-12-01' },
          { userId: carol, month: '2026-12-01' },
        ]),
      );
    });

    it('消したところが範囲の最初の期間の途中でも、その期間に登録・公開した人を、次の期間で初めての人に数えない', async () => {
      const wrote = (userId: string, ...days: string[]): ActiveDay[] =>
        days.map((day) => ({ userId, day, ...nothing, published: 1 }));
      const stats = await create(
        facts({
          registrations: [
            { userId: alice, day: '2026-09-05', disabled: false },
            { userId: bob, day: '2026-09-27', disabled: false },
            { userId: carol, day: '2026-10-08', disabled: false },
          ],
          activeDays: [
            ...wrote(alice, '2026-09-05', '2026-10-03'),
            ...wrote(bob, '2026-09-27'),
            ...wrote(carol, '2026-10-08'),
          ],
          shared: [
            { userId: alice, day: '2026-09-05' },
            { userId: alice, day: '2026-10-03' },
            { userId: bob, day: '2026-09-27' },
            { userId: carol, day: '2026-10-08' },
          ],
        }),
      );
      await stats.deleteActiveDaysBefore('2026-09-27');
      const range = { from: '2026-09-01', to: '2026-10-31' };
      const counts = new Map([
        ['2026-09-01', { continuing: 0, returning: 0, first: 1 }],
        ['2026-10-01', { continuing: 1, returning: 0, first: 1 }],
      ]);
      expect(await stats.activeUsers('month', range)).toEqual(counts);
      expect(await stats.publishers('month', range)).toEqual(counts);
    });

    it.each([
      ['day', '2027-03-31', '2027-03-31', '2027-04-01'],
      ['month', '2027-03-01', '2027-03-31', '2027-04-01'],
      ['fiscal_year', '2026-04-01', '2027-03-31', '2027-04-01'],
      ['year', '2026-01-01', '2026-12-31', '2027-01-01'],
    ] as const)('%s の期間の境目の日を、正しい期間に数える', async (unit, start, end, next) => {
      const stats = await create(facts({ activeDays: used(alice, end, next) }));
      expect(await stats.activeUsers(unit, { from: start, to: '2028-03-31' })).toEqual(
        new Map([
          [start, { continuing: 0, returning: 0, first: 1 }],
          [next, { continuing: 1, returning: 0, first: 0 }],
        ]),
      );
    });

    it('その日までの 28 日に使った人の重なりを、7 日ごとと平日で数える', async () => {
      const stats = await create(
        facts({
          activeDays: [
            // 12-27（日）までの 28 日は 11-30（月）から。12-20（日）と 12-21（月）は別の週
            ...used(alice, '2026-11-30', '2026-12-20', '2026-12-21', '2026-12-22'),
            ...used(bob, '2026-11-29', '2026-12-27'),
          ],
        }),
      );
      expect(await stats.overlaps(['2026-12-27', '2026-10-01'])).toEqual(
        new Map([['2026-12-27', { users: 2, userWeeks: 4, weekdayUsers: 1, weekdayUserDays: 3 }]]),
      );
      expect(await stats.overlaps([])).toEqual(new Map());
    });

    it('期間に使った人ごとに、使った日数と、読んだ数・公開した数を合わせる', async () => {
      const stats = await create(
        facts({
          activeDays: [
            { userId: alice, day: '2026-12-01', reads: 2, published: 0, quests: 3, found: 1 },
            { userId: alice, day: '2026-12-31', reads: 1, published: 1, quests: 1, found: 1 },
            { userId: alice, day: '2027-01-01', reads: 9, published: 9, quests: 9, found: 9 },
            { userId: bob, day: '2026-11-30', reads: 9, published: 9, quests: 9, found: 9 },
          ],
        }),
      );
      expect(await stats.totals({ from: '2026-12-01', to: '2026-12-31' })).toEqual([
        { userId: alice, days: 2, reads: 3, published: 1, quests: 4, found: 2 },
      ]);
    });

    it('探しものの数を、期間ごとに合わせる', async () => {
      const searched = (userId: string, day: string, quests: number, found: number) => ({
        userId,
        day,
        ...nothing,
        quests,
        found,
      });
      const stats = await create(
        facts({
          activeDays: [
            searched(alice, '2026-12-06', 9, 9),
            searched(alice, '2026-12-07', 2, 1),
            searched(bob, '2026-12-13', 3, 0),
            searched(bob, '2026-12-14', 1, 1),
          ],
        }),
      );
      expect(await stats.questCounts('week', { from: '2026-12-07', to: '2026-12-20' })).toEqual(
        new Map([
          ['2026-12-07', { quests: 5, found: 1 }],
          ['2026-12-14', { quests: 1, found: 1 }],
        ]),
      );
    });

    describe('探しもの', () => {
      const range = { from: '2026-12-01', to: '2026-12-28' };
      const quest = (
        userId: string,
        last: string | null,
        outcome: QuestOutcome,
        first = last,
        day = '2026-12-10',
      ) => ({ userId, day, first, last, outcome });

      it('終わり方ごとに数える。期間の外は数えない', async () => {
        const stats = await create(
          facts({
            quests: [
              quest(alice, 'VPN', 'direct'),
              quest(alice, 'オンボーディング', 'retried', 'オンボ', '2026-12-01'),
              quest(bob, '出張', 'notOpened', '出張', '2026-12-28'),
              quest(bob, null, 'noResults'),
              quest(carol, 'VPN', 'direct', 'VPN', '2026-11-30'),
              quest(carol, 'VPN', 'direct', 'VPN', '2026-12-29'),
            ],
          }),
        );
        expect((await stats.searches(range, 10)).quests).toEqual({
          direct: 1,
          retried: 1,
          notOpened: 1,
          noResults: 1,
        });
        expect((await stats.searches({ from: '2025-01-01', to: '2025-01-31' }, 10)).quests).toEqual(
          {
            direct: 0,
            retried: 0,
            notOpened: 0,
            noResults: 0,
          },
        );
      });

      it('言葉ごとに、見つからずに終わった数の多い順に数える。表記の違いは合わせ、残さなかった言葉は含めない', async () => {
        const stats = await create(
          facts({
            quests: [
              quest(alice, 'vpn', 'direct'),
              quest(bob, 'VPN', 'notOpened'),
              quest(carol, 'ＶＰＮ', 'direct'),
              quest(carol, 'VPN', 'direct', 'VPN', '2026-12-11'),
              quest(alice, '名刺　発注', 'noResults'),
              quest(alice, '名刺 発注', 'noResults', '名刺 発注', '2026-12-11'),
              quest(bob, '名刺 発注', 'noResults'),
              quest(bob, null, 'noResults', null, '2026-12-11'),
            ],
          }),
        );
        const none = { direct: 0, retried: 0, notOpened: 0, noResults: 0 };
        const card = {
          q: '名刺 発注',
          quests: { ...none, noResults: 3 },
          people: 2,
          unfoundPeople: 2,
        };
        const vpn = {
          q: 'VPN',
          quests: { ...none, direct: 3, notOpened: 1 },
          people: 3,
          unfoundPeople: 1,
        };
        expect((await stats.searches(range, 10)).words).toEqual({ total: 2, items: [card, vpn] });
        expect((await stats.searches(range, 1)).words).toEqual({ total: 2, items: [card] });
        expect((await stats.searches({ from: '2025-01-01', to: '2025-01-31' }, 1)).words).toEqual({
          total: 0,
          items: [],
        });
      });

      it('言葉を変えて見つかった組を、人の多い順に数える', async () => {
        const stats = await create(
          facts({
            quests: [
              quest(alice, '工数入力', 'retried', '稼働表'),
              quest(alice, '工数入力', 'retried', '稼働表', '2026-12-11'),
              quest(alice, '年次有給休暇', 'retried', '有休', '2026-12-12'),
              quest(bob, '年次有給休暇', 'retried', '有休'),
              quest(carol, '出張申請', 'notOpened', '出張'),
            ],
          }),
        );
        const leave = { first: '有休', found: '年次有給休暇', count: 2, people: 2 };
        const hours = { first: '稼働表', found: '工数入力', count: 2, people: 1 };
        expect((await stats.searches(range, 10)).retried).toEqual({
          total: 2,
          items: [leave, hours],
        });
        expect((await stats.searches(range, 1)).retried).toEqual({ total: 2, items: [leave] });
      });
    });

    it('記事を見ていた秒数ごとの回数と、入口ごとの回数には、自分のノートを開いた分を含めない', async () => {
      const opened = { userId: alice, day: '2026-12-01', from: 'search' as const };
      const stats = await create(
        facts({
          registrations: [{ userId: alice, day: '2026-11-01', disabled: false }],
          openings: [
            { ...opened, seconds: 12 },
            { ...opened, seconds: 12 },
            { ...opened, seconds: 0 },
            { ...opened, seconds: 99, own: true },
            { ...opened, seconds: 99, day: '2026-12-02' },
          ],
        }),
      );
      const day = { from: '2026-12-01', to: '2026-12-01' };
      expect((await stats.viewingSeconds(day)).toSorted((a, b) => a.seconds - b.seconds)).toEqual([
        { seconds: 0, count: 1 },
        { seconds: 12, count: 2 },
      ]);
      expect(await stats.entrances(day)).toEqual([{ userId: alice, from: 'search', count: 3 }]);
    });

    it('つまずきを、人と起きたことごとに数える', async () => {
      const stumble = {
        userId: alice as string | null,
        day: '2026-12-01',
        operation: 'comments.create' as string | null,
        code: 'FORBIDDEN',
      };
      const stats = await create(
        facts({
          stumbles: [
            stumble,
            stumble,
            { ...stumble, day: '2026-12-02' },
            { ...stumble, operation: null, code: 'PAGE_NOT_FOUND' },
            { ...stumble, userId: null, operation: 'auth.login', code: 'LOGIN_FAILED' },
          ],
        }),
      );
      const { day: _, ...happened } = stumble;
      expect(byUser(await stats.stumbles({ from: '2026-12-01', to: '2026-12-01' }))).toEqual(
        byUser([
          { ...happened, count: 2 },
          { ...happened, operation: null, code: 'PAGE_NOT_FOUND', count: 1 },
          { userId: null, operation: 'auth.login', code: 'LOGIN_FAILED', count: 1 },
        ]),
      );
    });

    it('機能ごとに、人が使った日数を数える。同じ日に何度使っても 1 日', async () => {
      const stats = await create(
        facts({
          uses: [
            use(alice, '2026-12-01', 'like'),
            use(alice, '2026-12-01', 'like'),
            use(alice, '2026-12-28', 'like'),
            use(alice, '2026-12-29', 'like'),
            use(alice, '2026-12-03', 'comment'),
            use(bob, '2026-12-03', 'bookmark'),
            use(bob, '2026-12-03', 'follow'),
            use(bob, '2026-12-04', 'follow'),
            use(alice, '2026-12-01', 'attachment'),
            use(alice, '2026-12-02', 'attachment'),
            use(bob, '2026-12-02', 'tag'),
            use(bob, '2026-12-05', 'daily_note'),
            use(alice, '2026-12-28', 'ai'),
            use(alice, '2026-12-29', 'ai'),
          ],
        }),
      );
      const range = { from: '2026-12-01', to: '2026-12-28' };
      expect(byUser(await stats.featureDays(range, READER_FEATURES))).toEqual(
        byUser([
          { userId: alice, feature: 'like', days: 2 },
          { userId: alice, feature: 'comment', days: 1 },
          { userId: bob, feature: 'bookmark', days: 1 },
          { userId: bob, feature: 'follow', days: 2 },
        ]),
      );
      expect(byUser(await stats.featureDays(range, WRITER_FEATURES))).toEqual(
        byUser([
          { userId: alice, feature: 'attachment', days: 2 },
          { userId: bob, feature: 'tag', days: 1 },
          { userId: bob, feature: 'daily_note', days: 1 },
          { userId: alice, feature: 'ai', days: 1 },
        ]),
      );
    });

    it('公開の確認を開いたノートを、確認を開いてからの進み方ごとに数える', async () => {
      const stats = await create(
        facts({
          checks: [
            { day: '2026-12-01', outcome: 'direct' },
            { day: '2026-12-28', outcome: 'direct' },
            { day: '2026-12-10', outcome: 'reopened' },
            { day: '2026-12-10', outcome: 'unpublished' },
            { day: '2026-11-30', outcome: 'direct' },
            { day: '2026-12-29', outcome: 'unpublished' },
          ],
        }),
      );
      expect(await stats.publishChecks({ from: '2026-12-01', to: '2026-12-28' })).toEqual({
        direct: 2,
        reopened: 1,
        unpublished: 1,
      });
      expect(await stats.publishChecks({ from: '2025-12-01', to: '2025-12-28' })).toEqual({
        direct: 0,
        reopened: 0,
        unpublished: 0,
      });
    });

    it('新しく公開したノートごとに、読んだ人の数と、最初の反応までの日数を返す', async () => {
      const stats = await create(
        facts({
          notes: [
            { day: '2026-12-01', readers: 0, reactedAfterDays: null },
            { day: '2026-12-28', readers: 4, reactedAfterDays: 0 },
            { day: '2026-12-02', readers: 1, reactedAfterDays: 9 },
            { day: '2026-11-30', readers: 7, reactedAfterDays: 1 },
            { day: '2026-12-29', readers: 7, reactedAfterDays: 1 },
          ],
        }),
      );
      const notes = await stats.publishedNotes({ from: '2026-12-01', to: '2026-12-28' });
      expect(notes.toSorted((a, b) => a.readers - b.readers)).toEqual([
        { readers: 0, reactedAfterDays: null },
        { readers: 1, reactedAfterDays: 9 },
        { readers: 4, reactedAfterDays: 0 },
      ]);
    });

    describe('記事', () => {
      const [first, second, third] = [1, 2, 3].map(() => crypto.randomUUID()) as [
        string,
        string,
        string,
      ];
      const on = (day: string, reads: number, likes = 0, ...seconds: number[]) => ({
        ...{ day, reads, likes, seconds },
      });
      const articles: UsageFacts['articles'] = [
        {
          ...{ id: first, title: '経費の締め日', ownerId: alice, tags: ['経費', 'FAQ'] },
          characters: 900,
          days: [on('2026-11-30', 5, 5, 99), on('2026-12-01', 3, 1, 10, 20), on('2026-12-28', 1)],
        },
        {
          ...{ id: second, title: '開発環境', ownerId: bob, tags: ['開発'], characters: 12 },
          days: [on('2026-12-07', 6, 0, 60), on('2026-12-29', 9, 9, 99)],
        },
        {
          ...{ id: third, title: '読まれていない', ownerId: bob, tags: ['faq'], characters: 1 },
          days: [],
        },
      ];
      const range = { from: '2026-12-01', to: '2026-12-28' };

      it('期間に読まれた数・いいね・滞留時間を、タグごとと記事ごとに多い順に返す', async () => {
        const stats = await create(facts({ articles }));
        const content = await stats.content(range, 10);
        expect(content).toEqual({
          ...{ published: 3, readNotes: 2, reads: 10, likes: 1, averageSeconds: 30 },
          tags: {
            total: 3,
            items: [
              { key: tagKey('開発'), reads: 6, notes: 1, writers: 1, averageSeconds: 60 },
              { key: tagKey('faq'), reads: 4, notes: 2, writers: 2, averageSeconds: 15 },
              { key: tagKey('経費'), reads: 4, notes: 1, writers: 1, averageSeconds: 15 },
            ],
          },
          notes: {
            total: 2,
            items: [
              {
                ...{ id: second, title: '開発環境', reads: 6, likes: 0 },
                ...{ averageSeconds: 60, characters: 12 },
              },
              {
                ...{ id: first, title: '経費の締め日', reads: 4, likes: 1 },
                ...{ averageSeconds: 15, characters: 900 },
              },
            ],
          },
        });
        const one = await stats.content(range, 1);
        expect([one.tags.total, one.tags.items.length]).toEqual([3, 1]);
        expect([one.notes.total, one.notes.items.length]).toEqual([2, 1]);
      });

      it('記事がなければ 0 と空を返す', async () => {
        expect(await (await create(facts({}))).content(range, 10)).toEqual({
          ...{ published: 0, readNotes: 0, reads: 0, likes: 0, averageSeconds: null },
          tags: { total: 0, items: [] },
          notes: { total: 0, items: [] },
        });
      });

      it('読まれた数を、期間ごととタグごとに数える', async () => {
        const stats = await create(facts({ articles }));
        const counts = await stats.readCounts('week', { from: '2026-12-07', to: '2027-01-03' });
        const sorted = [...counts].map(([period, { reads, notes, tags }]) => [
          period,
          reads,
          notes,
          tags.toSorted((a, b) => (tagKeyText(a.key) < tagKeyText(b.key) ? -1 : 1)),
        ]);
        expect(sorted.toSorted()).toEqual([
          ['2026-12-07', 6, 1, [{ key: tagKey('開発'), reads: 6 }]],
          [
            '2026-12-28',
            10,
            2,
            [
              { key: tagKey('faq'), reads: 1 },
              { key: tagKey('経費'), reads: 1 },
              { key: tagKey('開発'), reads: 9 },
            ],
          ],
        ]);
      });
    });

    describe('指標の推移', () => {
      const active = (userId: string, day: string, some: Partial<ActiveDay>) => ({
        ...{ userId, day, ...nothing, ...some },
      });
      // 週は月曜から。範囲は 12-07 の週と 12-14 の週で、どの指標にも、その前の日と後の日の記録がある
      const weeks = { from: '2026-12-07', to: '2026-12-20' };
      const outside = ['2026-12-06', '2026-12-21'];
      const article = (ownerId: string, days: UsageFacts['articles'][number]['days']) => ({
        ...{ id: crypto.randomUUID(), title: '経費', ownerId, tags: [], characters: 1, days },
      });
      const liked = (day: string, likes: number) => ({ day, reads: 0, likes, seconds: [] });
      const cases: [TallyMetric, Partial<UsageFacts>, [string, TallyCount][]][] = [
        [
          'readers',
          {
            activeDays: [
              // 同じ人は期間ごとに 1 人。使っただけの人は数えない
              active(alice, '2026-12-07', { reads: 2 }),
              active(alice, '2026-12-13', { reads: 1 }),
              active(bob, '2026-12-08', { reads: 1 }),
              active(carol, '2026-12-08', {}),
              active(alice, '2026-12-20', { reads: 5 }),
              ...outside.map((day) => active(carol, day, { reads: 1 })),
            ],
          },
          [
            ['2026-12-07', { count: 2, of: 0 }],
            ['2026-12-14', { count: 1, of: 0 }],
          ],
        ],
        [
          'published_notes',
          {
            activeDays: [
              active(alice, '2026-12-07', { published: 2 }),
              active(bob, '2026-12-13', { published: 1 }),
              ...outside.map((day) => active(carol, day, { published: 1 })),
            ],
          },
          [['2026-12-07', { count: 3, of: 0 }]],
        ],
        [
          'likes',
          {
            articles: [
              article(alice, [liked('2026-12-07', 1), ...outside.map((day) => liked(day, 1))]),
              article(bob, [liked('2026-12-13', 2), liked('2026-12-20', 1)]),
            ],
          },
          [
            ['2026-12-07', { count: 3, of: 0 }],
            ['2026-12-14', { count: 1, of: 0 }],
          ],
        ],
        [
          'viewing_time',
          {
            registrations: [{ userId: bob, day: '2026-11-01', disabled: false }],
            openings: [
              { userId: alice, day: '2026-12-07', from: 'search', seconds: 30 },
              { userId: bob, day: '2026-12-13', from: 'search' },
              { userId: bob, day: '2026-12-13', from: 'search', seconds: 99, own: true },
              ...outside.map((day) => ({ userId: bob, day, from: 'search' as const, seconds: 9 })),
            ],
          },
          [['2026-12-07', { count: 30, of: 2 }]],
        ],
        [
          'publish_checks',
          {
            checks: [
              { day: '2026-12-07', outcome: 'direct' },
              { day: '2026-12-08', outcome: 'reopened' },
              { day: '2026-12-13', outcome: 'unpublished' },
              { day: '2026-12-14', outcome: 'unpublished' },
              ...outside.map((day) => ({ day, outcome: 'direct' as const })),
            ],
          },
          [
            ['2026-12-07', { count: 2, of: 3 }],
            ['2026-12-14', { count: 0, of: 1 }],
          ],
        ],
        [
          'well_read_notes',
          {
            notes: [
              { day: '2026-12-07', readers: 3, reactedAfterDays: null },
              { day: '2026-12-13', readers: 2, reactedAfterDays: null },
              { day: '2026-12-20', readers: 4, reactedAfterDays: null },
              ...outside.map((day) => ({ day, readers: 9, reactedAfterDays: null })),
            ],
          },
          [
            ['2026-12-07', { count: 1, of: 2 }],
            ['2026-12-14', { count: 1, of: 1 }],
          ],
        ],
      ];
      it.each(cases)(
        '%s を期間ごとに数える。期間の外と、数えないものは除く',
        async (metric, some, expected) => {
          const found = await (await create(facts(some))).tally(metric, 'week', weeks);
          // 0 の期間は、含めても含めなくてもよい
          const counted = [...found].filter(([, { count, of }]) => count > 0 || of > 0);
          expect(new Map(counted)).toEqual(new Map(expected));
        },
      );

      it('つまずいた人を、期間と起きたことごとに 1 回ずつ返す。ログインの前のものは除く', async () => {
        const create403 = { operation: 'comments.create', code: 'FORBIDDEN' };
        const tooLarge = { operation: null, code: 'FILE_TOO_LARGE' };
        const stats = await create(
          facts({
            stumbles: [
              { userId: alice, day: '2026-12-07', ...create403 },
              { userId: alice, day: '2026-12-13', ...create403 },
              { userId: alice, day: '2026-12-13', ...tooLarge },
              { userId: bob, day: '2026-12-14', ...create403 },
              { userId: null, day: '2026-12-14', ...create403 },
              ...outside.map((day) => ({ userId: bob, day, ...create403 })),
            ],
          }),
        );
        expect(byUser(await stats.stumbled('week', weeks))).toEqual(
          byUser([
            { period: '2026-12-07', userId: alice, ...create403 },
            { period: '2026-12-07', userId: alice, ...tooLarge },
            { period: '2026-12-14', userId: bob, ...create403 },
          ]),
        );
      });
    });

    it('期間に記事を開いた回数を、人と入口ごとに数える', async () => {
      const opened = (userId: string, day: string, from: 'search' | 'updates') => ({
        userId,
        day,
        from,
      });
      const stats = await create(
        facts({
          openings: [
            opened(alice, '2026-12-01', 'search'),
            opened(alice, '2026-12-02', 'search'),
            opened(alice, '2026-12-02', 'updates'),
            opened(bob, '2026-12-02', 'search'),
            opened(bob, '2026-12-03', 'search'),
          ],
        }),
      );
      expect(byUser(await stats.entrances({ from: '2026-12-01', to: '2026-12-02' }))).toEqual(
        byUser([
          { userId: alice, from: 'search', count: 2 },
          { userId: alice, from: 'updates', count: 1 },
          { userId: bob, from: 'search', count: 1 },
        ]),
      );
    });

    it('読む・公開・いいね・コメント・ブックマークをした人を、期間にしたかを添えて返す。期間より後のことは含めない', async () => {
      const registrations = [alice, bob, carol].map((userId) => ({
        ...{ userId, day: '2026-09-01', disabled: false },
      }));
      const stats = await create(
        facts({
          registrations,
          activeDays: [
            did(alice, '2026-10-31', { reads: 1 }),
            did(alice, '2026-11-01', { published: 1 }),
            did(bob, '2026-11-30', { reads: 2 }),
            did(carol, '2026-12-01', { reads: 1, published: 1 }),
          ],
          // 使った日の記録を始める前に公開した
          shared: [{ userId: bob, day: '2026-09-10' }],
          uses: [
            use(alice, '2026-10-10', 'like'),
            use(alice, '2026-11-10', 'like'),
            use(bob, '2026-10-31', 'like'),
            use(bob, '2026-11-30', 'bookmark'),
            use(carol, '2026-12-01', 'bookmark'),
            use(carol, '2026-11-05', 'ai'),
          ],
        }),
      );
      const found = await stats.actors({ from: '2026-11-01', to: '2026-11-30' });
      expect(byUser(found)).toEqual(
        byUser([
          { userId: alice, act: 'read', during: false },
          { userId: bob, act: 'read', during: true },
          { userId: alice, act: 'publish', during: true },
          { userId: bob, act: 'publish', during: false },
          { userId: alice, act: 'like', during: true },
          { userId: bob, act: 'like', during: false },
          { userId: bob, act: 'bookmark', during: true },
        ]),
      );
    });

    it('期間の途中から「使った日」の記録が始まっていれば、それより前に公開した人も、期間にしたと数える', async () => {
      const stats = await create(
        facts({
          registrations: [alice, bob, carol].map((userId) => ({
            ...{ userId, day: '2026-09-01', disabled: false },
          })),
          activeDays: used(carol, '2026-11-10'),
          shared: [
            { userId: alice, day: '2026-11-05' },
            // 記録を始めてからの公開は「使った日」で数えるので、そこになければ数えない
            { userId: bob, day: '2026-11-10' },
          ],
        }),
      );
      expect(await stats.actors({ from: '2026-11-01', to: '2026-11-30' })).toEqual([
        { userId: alice, act: 'publish', during: true },
      ]);
    });

    it('開いた回数を、人ときっかけごとと、期間ごとに数える', async () => {
      const stats = await create(
        facts({
          visits: [
            { userId: alice, day: '2026-10-31', from: 'mail', count: 9 },
            { userId: alice, day: '2026-11-01', from: 'mail', count: 2 },
            { userId: alice, day: '2026-11-01', from: 'direct', count: 1 },
            { userId: alice, day: '2026-11-30', from: 'mail', count: 3 },
            { userId: bob, day: '2026-11-05', from: 'link', count: 4 },
          ],
        }),
      );
      const found = await stats.visitors({ from: '2026-11-01', to: '2026-11-30' });
      expect(byUser(found)).toEqual(
        byUser([
          { userId: alice, direct: 1, mail: 5, link: 0 },
          { userId: bob, direct: 0, mail: 0, link: 4 },
        ]),
      );
      const months = await stats.visitCounts('month', { from: '2026-10-01', to: '2026-11-30' });
      expect(months).toEqual(
        new Map([
          ['2026-10-01', { direct: 0, mail: 9, link: 0 }],
          ['2026-11-01', { direct: 1, mail: 5, link: 4 }],
        ]),
      );
      expect(await stats.firstVisitDay()).toBe('2026-10-31');
    });

    it('きっかけの記録がなければ、始まりの日は null', async () => {
      const stats = await create(facts({ activeDays: used(alice, '2026-11-01') }));
      expect(await stats.firstVisitDay()).toBeNull();
    });

    it('登録した人を、登録した日と無効かを添えて返す', async () => {
      const registrations = [
        { userId: alice, day: '2026-11-28', disabled: false },
        { userId: bob, day: '2026-11-29', disabled: true },
      ];
      const stats = await create(facts({ registrations }));
      expect(byUser(await stats.registrations())).toEqual(byUser(registrations));
    });

    it('頼んだ人の、頼んだ日からの使った日と、使った月を返す', async () => {
      const stats = await create(
        facts({
          activeDays: [
            ...used(alice, '2026-10-31', '2026-11-01', '2026-11-30', '2026-12-01'),
            ...used(bob, '2026-11-15'),
          ],
        }),
      );
      expect((await stats.activeDays([alice], '2026-11-30')).map((d) => d.day).toSorted()).toEqual([
        '2026-11-30',
        '2026-12-01',
      ]);
      expect(byUser(await stats.activeMonths([alice], '2026-11-01'))).toEqual([
        { userId: alice, month: '2026-11-01' },
        { userId: alice, month: '2026-12-01' },
      ]);
      expect(await stats.activeDays([], '2026-11-30')).toEqual([]);
      expect(await stats.activeMonths([], '2026-11-01')).toEqual([]);
    });

    it('頼んだ人のノートに、ほかの人から初めて反応が付いた日を返す。自分の反応は数えない', async () => {
      const stats = await create(
        facts({
          registrations: [alice, bob, carol].map((userId) => ({
            userId,
            day: '2026-11-01',
            disabled: false,
          })),
          reactions: [
            { ownerId: alice, byId: alice, day: '2026-12-01' },
            { ownerId: alice, byId: carol, day: '2026-12-05' },
            { ownerId: alice, byId: bob, day: '2026-12-03' },
            { ownerId: bob, byId: bob, day: '2026-12-01' },
            { ownerId: carol, byId: bob, day: '2026-12-01' },
          ],
        }),
      );
      expect(await stats.firstReactions([alice, bob])).toEqual(new Map([[alice, '2026-12-03']]));
      expect(await stats.firstReactions([])).toEqual(new Map());
    });
  });
}
