import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { usagePath, usagePeriod, usageView } from './usage-period';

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
];
const units = [undefined, 'day', 'week', 'month', 'fiscal_year', 'year', 'decade'];
const records = [null, 1, 0, -1, -6, -7, -20, -55, -400, -3000];

type Range = [from: number, to: number];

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

const limits = {
  day: [1, 62],
  week: [14, 434],
  month: [56, 1922],
  fiscal_year: [366, Number.POSITIVE_INFINITY],
  year: [366, Number.POSITIVE_INFINITY],
} as const;

oracleProperty({
  id: 'usage-period',
  owns: [
    'lib/usage-period.ts#usageView',
    'lib/usage-period.ts#usagePath',
    'lib/usage-period.ts#usagePeriod',
  ],
  law: {
    statement:
      '数える期間は、昨日より後を含まず、記録の始まりより前も含まない（記録と別に残る数を数えるときだけは、選んだとおりにする）。選んだ期間に記録がまったくなければ、選んだとおりに示す。比べる期間は、すぐ前の同じ長さで、記録がすべて残っているときだけ出す。前後に動くと、選んだ長さのまま、すきまなく隣の期間になる（昨日より後には出ない）。推移の単位は、期間の長さに合うものだけを選べる。URL に書いて読み戻しても、同じものを選んだままになる。',
    authority: '依頼「28日集計のところの期間って変えられないの？」',
    limits: '日付の欄に入る日の範囲（1970 年から今日まで）の外は、ブラウザーと API が断る。',
  },
  histories: choices.flatMap((choice) =>
    units.flatMap((unit) =>
      records.flatMap((since) => {
        const params: Params = unit === undefined ? choice : { ...choice, unit };
        return [false, true].map((outlivesRecords) => ({ params, since, outlivesRecords }));
      }),
    ),
  ),
  label: ({ params, since, outlivesRecords }) =>
    `${new URLSearchParams(params)} 記録は ${since ?? 'なし'}${outlivesRecords ? '（切らない）' : ''}`,
  model: ({ params: p, since, outlivesRecords }) => {
    const [start, to] = chosen(p, since);
    const from = since !== null && since <= to && !outlivesRecords ? Math.max(start, since) : start;
    const [length, days] = [to - start + 1, to - from + 1];
    const all = p.days === 'all' && p.from === undefined;
    const selectable = Object.entries(limits)
      .filter(([, [min, max]]) => days >= min && days <= max)
      .map(([unit]) => unit);
    const usual =
      days <= 31 ? 'day' : days <= 217 ? 'week' : days <= limits.month[1] ? 'month' : 'year';
    return {
      range: [from, to],
      before: since !== null && from - days >= since ? [from - days, from - 1] : null,
      previous: !all && since !== null && since < start ? [start - length, start - 1] : null,
      next: to < 0 ? [Math.min(to + length, 0) - length + 1, Math.min(to + length, 0)] : null,
      units: selectable,
      unit: selectable.includes(p.unit ?? '') ? p.unit : usual,
      reopened: true,
    };
  },
  driver: ({ params, since, outlivesRecords }, observe) => {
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
      outlivesRecords,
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
