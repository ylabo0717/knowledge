import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { PAGE_TRENDS, type Trend, USAGE_PAGES } from './usage-display';
import { trendOn, usagePath, usagePeriod, usageView } from './usage-period';

/** 日を、きのうを 0 として前後に数えた番号で考える。月の長さや年またぎは driver の側だけにある */
const YESTERDAY = Date.UTC(2027, 0, 1);
const dayOf = (n: number) => new Date(YESTERDAY + n * 86_400_000).toISOString().slice(0, 10);
const numberOf = (day: string) => (Date.parse(day) - YESTERDAY) / 86_400_000;

type Params = Record<string, string>;

const choices: Params[] = [
  {},
  ...['7', '28', '90', '365'].flatMap((days) => [
    { days },
    ...[0, -1, -5, -400, 30].map((to) => ({ days, to: dayOf(to) })),
  ]),
  { days: 'all' },
  { days: '9', to: 'きのう' },
  ...[-800, -40, -3, 0, 20].flatMap((from) =>
    [-800, -40, -3, 0, 20].map((to) => ({ from: dayOf(from), to: dayOf(to) })),
  ),
  { from: dayOf(-3) },
  // 選べる単位か、選ばなかったときの単位が変わる長さと、その手前
  ...[14, 32, 56, 63, 218, 366, 435, 1923].flatMap((days) =>
    [days - 1, days].map((length) => ({ from: dayOf(1 - length) })),
  ),
];
const units = [undefined, 'day', 'week', 'month', 'fiscal_year', 'year', 'decade'];
const records = [null, 1, 0, -1, -6, -7, -20, -55, -400, -3000];

type Range = [from: number, to: number];

/** 数えられるいちばん古い日。earlier は、記録の始まり（なければきのう）より何日前からあるか。0 なら記録だけ */
const countedFrom = (since: number | null, earlier: number) =>
  earlier === 0 ? since : (since ?? 0) - earlier;

/** 選んだもの（URL の値）が表す範囲 */
function chosen(params: Params, since: number | null): Range {
  const upToYesterday = (day: string) => Math.min(0, numberOf(day));
  if (params.from !== undefined) {
    const ends = [
      upToYesterday(params.from),
      params.to === undefined ? 0 : upToYesterday(params.to),
    ];
    return [Math.min(...ends), Math.max(...ends)];
  }
  if (params.days === 'all') return [Math.min(0, since ?? -27), 0];
  const known = ['7', '90', '365'].includes(params.days ?? '');
  const to = /^\d/.test(params.to ?? '') ? upToYesterday(params.to as string) : 0;
  return [to - (known ? Number(params.days) : 28) + 1, to];
}

/** 1 つの点が表す日数。月は短い月と長い月がある */
const POINT_DAYS = { day: [1, 1], week: [7, 7], month: [28, 31] } as const;

/** グラフに 62 個まで入り、日のほかは 2 つ以上並ぶ単位。年は、1 年を超えないと並ばない */
function unitsFor(days: number): string[] {
  const short = Object.entries(POINT_DAYS)
    .filter(([unit, [least, most]]) => days / most <= 62 && (unit === 'day' || days / least >= 2))
    .map(([unit]) => unit);
  return days > 365 ? [...short, 'fiscal_year', 'year'] : short;
}

/** 点が 31 個までに収まる、いちばん細かい単位。日でも週でも収まらなければ月、月も選べなければ年 */
const usualUnit = (days: number) =>
  (['day', 'week'] as const).find((unit) => days / POINT_DAYS[unit][1] <= 31) ??
  (unitsFor(days).includes('month') ? 'month' : 'year');

oracleProperty({
  id: 'usage-period',
  owns: [
    'lib/usage-period.ts#usageView',
    'lib/usage-period.ts#usagePath',
    'lib/usage-period.ts#usagePeriod',
  ],
  law: {
    statement:
      '数える期間は、昨日より後を含まず、数えられるいちばん古い日より前も含まない（ふつうは記録の始まり。ノートと一緒に残る数なら、それより古い）。選んだ期間に記録がまったくなければ、選んだとおりに示す。比べる期間は、すぐ前の同じ長さで、記録がすべて残っているときだけ出す。前後に動くと、選んだ長さのまま、すきまなく隣の期間になる（昨日より後には出ない）。推移の単位は、点が 62 個までに収まり、2 つ以上並ぶもの（日は 1 つでもよく、年は 1 年を超えるとき）だけを選べる。選ばなければ、点が 31 個までに収まるいちばん細かい単位にし、週でも収まらなければ月、月も選べなければ年にする。URL に書いて読み戻しても、同じものを選んだままになる。',
    authority: '依頼「28日集計のところの期間って変えられないの？」',
    limits: '日付の欄に入る日の範囲（1970 年から今日まで）の外は、ブラウザーと API が断る。',
  },
  histories: choices.flatMap((choice) =>
    units.flatMap((unit) =>
      records.flatMap((since) => {
        const params: Params = unit === undefined ? choice : { ...choice, unit };
        return [0, 100].map((earlier) => ({ params, since, earlier }));
      }),
    ),
  ),
  label: ({ params, since, earlier }) =>
    `${new URLSearchParams(params)} 記録は ${since ?? 'なし'}、数えられるのは ${earlier} 日前から`,
  model: ({ params: p, since, earlier }) => {
    const counted = countedFrom(since, earlier);
    const [start, to] = chosen(p, counted);
    const from = counted !== null && counted <= to ? Math.max(start, counted) : start;
    const [length, days] = [to - start + 1, to - from + 1];
    const all = p.days === 'all' && p.from === undefined;
    const selectable = unitsFor(days);
    return {
      range: [from, to],
      before: since !== null && from - days >= since ? [from - days, from - 1] : null,
      previous: !all && counted !== null && counted < start ? [start - length, start - 1] : null,
      next: to < 0 ? [Math.min(to + length, 0) - length + 1, Math.min(to + length, 0)] : null,
      units: selectable,
      unit: selectable.includes(p.unit ?? '') ? p.unit : usualUnit(days),
      reopened: true,
    };
  },
  driver: ({ params, since, earlier }, observe) => {
    try {
      const counted = countedFrom(since, earlier);
      const read = (path: string) =>
        usageView(Object.fromEntries(new URL(path, 'https://k.example.com').searchParams));
      // 記録の始まりで切らずに、動いた先で選んだ範囲を見る
      const rangeOf = (view: ReturnType<typeof usageView> | null) => {
        if (view === null) return null;
        const { from, to } = usagePeriod(view, { today: dayOf(1), recordedSince: null });
        return [numberOf(from), numberOf(to)];
      };
      const view = usageView(params);
      const period = usagePeriod(view, {
        today: dayOf(1),
        recordedSince: since === null ? null : dayOf(since),
        countedSince: counted === null ? null : dayOf(counted),
      });
      const reopened = read(usagePath('/admin/usage', view));
      observe('期間', {
        range: [numberOf(period.from), numberOf(period.to)],
        before: period.before && [numberOf(period.before.from), numberOf(period.before.to)],
        previous: rangeOf(period.previous),
        next: rangeOf(period.next),
        units: period.units,
        unit: period.unit,
        reopened: JSON.stringify(reopened) === JSON.stringify(view),
      });
    } catch (error) {
      observe('期間', String(error));
    }
  },
  check: (_, trace, expected) => differs('期間', 'period', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '記録の足りない期間とも比べる',
      history: { enumerated: 0 },
      law: 'period',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), before: [-55, -28] },
        })),
    },
    {
      name: '今日の分まで数える',
      history: { enumerated: 0 },
      law: 'period',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), range: [-27, 1] },
        })),
    },
    {
      name: '記録のない期間へ動ける',
      history: { enumerated: 0 },
      law: 'period',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), previous: [-55, -28] },
        })),
    },
    {
      name: '昨日より後へ動ける',
      history: { enumerated: 0 },
      law: 'period',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), next: [1, 28] },
        })),
    },
    {
      name: '長さに合わない単位も選べる',
      history: { enumerated: 0 },
      law: 'period',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), units: ['day', 'week', 'month', 'fiscal_year', 'year'] },
        })),
    },
    {
      name: 'URL に書くと、選んだものが変わる',
      history: { enumerated: 0 },
      law: 'period',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), reopened: false },
        })),
    },
  ],
});

const pages = USAGE_PAGES.map(([page]) => page);
/** どの画面にもある数字・1 つの画面だけの数字・はじめの数字・知らない値 */
const trends = [...new Set(Object.values(PAGE_TRENDS).flat()), undefined, 'visitors'];

oracleProperty({
  id: 'usage-trend',
  owns: ['lib/usage-period.ts#trendOn'],
  law: {
    statement:
      '推移に出すのは、その画面の上に並ぶ数字のうち選んだもの。その画面にない数字や知らない値なら、はじめの数字にする。長さで選んだ期間でも日付を指定した期間でも、URL に書いて読み戻す・前後の期間へ動く・ほかの画面を見て戻る、のどれをしても同じ数字のままになる。',
    authority:
      '依頼「水位の単位の下で変化を見れるようになってるんだけど、ここに28日集計で出してる指標が出てこないのはわかりづらくない？」',
    limits: '推移の数を数えるのは API。ここで決めるのは、どの指標を頼むかだけ。',
  },
  histories: [{ days: 28, to: dayOf(-60) } as const, { from: dayOf(-69), to: dayOf(-60) }].flatMap(
    (chosen) => pages.flatMap((page) => trends.map((trend) => ({ page, trend, chosen }))),
  ),
  label: ({ page, trend, chosen }) =>
    `${page} で ${trend ?? 'なし'}（${'from' in chosen ? '日付を指定' : '長さを選択'}）`,
  model: ({ page, trend }) => {
    const shown = PAGE_TRENDS[page].some((value) => value === trend) ? trend : PAGE_TRENDS[page][0];
    return {
      shown,
      reopened: shown,
      back: shown,
      forward: shown,
      returned: pages.map(() => shown),
    };
  },
  driver: ({ page, trend, chosen }, observe) => {
    const view = { ...usageView(trend === undefined ? {} : { trend }), ...chosen };
    const read = (path: string) =>
      usageView(Object.fromEntries(new URL(path, 'https://k.example.com').searchParams));
    const reopen = (path: string): Trend => trendOn(page, read(path));
    // 終わりの日を昨日より前にして、前にも後にも動けるようにする
    const { previous, next } = usagePeriod(view, {
      today: dayOf(1),
      recordedSince: dayOf(-400),
    });
    observe('推移', {
      shown: trendOn(page, view),
      reopened: reopen(usagePath(page, view)),
      back: previous && reopen(usagePath(page, previous)),
      forward: next && reopen(usagePath(page, next)),
      returned: pages.map((via) => reopen(usagePath(page, read(usagePath(via, view))))),
    });
  },
  check: (_, trace, expected) => differs('推移', 'trend', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '前へ動くと、はじめの数字に戻る',
      history: { enumerated: 1 },
      law: 'trend',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), back: 'active_users' },
        })),
    },
    {
      name: '次へ動くと、はじめの数字に戻る',
      history: { enumerated: 1 },
      law: 'trend',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), forward: 'active_users' },
        })),
    },
    {
      name: 'ほかの画面を見て戻ると、はじめの数字に戻る',
      history: { enumerated: 1 },
      law: 'trend',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), returned: pages.map(() => 'active_users') },
        })),
    },
    {
      name: 'その画面にない数字の推移を出す',
      history: { enumerated: trends.indexOf('likes') },
      law: 'trend',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), shown: 'likes' },
        })),
    },
    {
      name: '選んだ数字と違う推移を出す',
      history: { enumerated: 1 },
      law: 'trend',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), shown: 'active_users' },
        })),
    },
    {
      name: 'URL に書くと、はじめの数字に戻る',
      history: { enumerated: 1 },
      law: 'trend',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), reopened: 'active_users' },
        })),
    },
  ],
});
