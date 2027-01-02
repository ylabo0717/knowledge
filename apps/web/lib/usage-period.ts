import { dayInput } from '@knowledge/contract';
import type { UsageUnit } from './api';
import { shiftDay } from './insights-display';
import { PAGE_TRENDS, type Trend, USAGE_UNITS, type UsagePage } from './usage-display';

/**
 * 管理画面の利用状況（/admin/usage）で選ぶ期間。数字・推移・内訳のすべてを、ここで決めた 1 つの期間で数える。
 * 今日の分はまだ途中なので、どの期間も昨日までにする
 */

/** 両端を含む日の範囲 */
export interface DayRange {
  from: string;
  to: string;
}

/** 並べて選べる長さ（日数）。28 日は 4 週ちょうどで、曜日の偏りがない */
export const PERIOD_DAYS = [7, 28, 90, 365] as const;
type PeriodDays = (typeof PERIOD_DAYS)[number];

/** 選べるいちばん古い日。日付の欄の min。API はこれより前の日を読めない */
export const OLDEST_DAY = '1970-01-01';

/** 何も選ばなかったときの長さ */
const DEFAULT_DAYS = 28;

/** URL で選ぶ期間。長さ（to を省けば昨日まで）か、残っている記録のすべてか、日付 */
export type PeriodChoice =
  { days: PeriodDays; to?: string } | { days: 'all' } | { from: string; to?: string };

/**
 * 期間を前後に動かしても変えないもの。unit を省けば期間の長さに合う単位で、長さや日付を選び直すと省いたものに戻す。
 * trend を省けば、その画面のはじめの数字の推移
 */
interface ChartChoice {
  unit?: UsageUnit;
  trend?: Trend;
}

/** 利用状況の画面の URL で選ぶもの */
export type UsageView = PeriodChoice & ChartChoice;

const TRENDS = Object.values(PAGE_TRENDS).flat();

/** URL の検索パラメーターを読む。知らない値は捨てて、昨日までの 28 日にする */
export function usageView(params: Record<string, string | string[] | undefined>): UsageView {
  const unit = USAGE_UNITS.find((value) => value === params.unit);
  const trend = TRENDS.find((value) => value === params.trend);
  const day = (value: string | string[] | undefined) => dayInput.safeParse(value).data;
  const [from, to] = [day(params.from), day(params.to)];
  const until = to !== undefined && { to };
  const choice: PeriodChoice =
    from !== undefined
      ? { from, ...until }
      : params.days === 'all'
        ? { days: 'all' }
        : { days: PERIOD_DAYS.find((n) => String(n) === params.days) ?? DEFAULT_DAYS, ...until };
  return {
    ...choice,
    ...(unit !== undefined && { unit }),
    ...(trend !== undefined && { trend }),
  };
}

/** page で推移に出す数字。ほかの画面の数字を選んでいたら、はじめのものにする */
export function trendOn(page: UsagePage, { trend }: UsageView): Trend {
  return PAGE_TRENDS[page].find((value) => value === trend) ?? PAGE_TRENDS[page][0];
}

export function usagePath(page: UsagePage, view: UsageView): string {
  const params = new URLSearchParams();
  if ('from' in view) params.set('from', view.from);
  else if (view.days !== DEFAULT_DAYS) params.set('days', String(view.days));
  if ('to' in view && view.to !== undefined) params.set('to', view.to);
  if (view.unit !== undefined) params.set('unit', view.unit);
  // page にない数字でも残し、ほかの画面を見て戻ったときに同じ数字の推移にする
  if (view.trend !== undefined) params.set('trend', view.trend);
  return params.size === 0 ? page : `${page}?${params}`;
}

/** 数える期間と、そこから動く先 */
export interface UsagePeriod extends DayRange {
  /** すぐ前の同じ長さの期間。記録がすべて残っていなければ、少なく見えて比べられないので null */
  before: DayRange | null;
  /** 同じ長さだけ前と後に動いた先。その先に記録がないか、まだ来ていなければ null */
  previous: UsageView | null;
  next: UsageView | null;
  /** 推移の単位と、この長さで選べる単位 */
  unit: UsageUnit;
  units: UsageUnit[];
}

const DAY_MS = 24 * 60 * 60 * 1000;

const daysIn = ({ from, to }: DayRange): number => (Date.parse(to) - Date.parse(from)) / DAY_MS + 1;

const earlier = (a: string, b: string) => (a <= b ? a : b);
const later = (a: string, b: string) => (a <= b ? b : a);

/** 単位ごとの、選べる期間の日数。短すぎると点が 1 つになり、長すぎるとグラフに入りきらない */
const UNIT_DAYS: Record<UsageUnit, readonly [min: number, max: number]> = {
  day: [1, 62],
  week: [14, 62 * 7],
  month: [56, 62 * 31],
  fiscal_year: [366, Number.POSITIVE_INFINITY],
  year: [366, Number.POSITIVE_INFINITY],
};

/** 選ばなかったときの単位。点が 31 個までに収まる、いちばん細かいもの。年では数個にしかならないので、月だけは選べる限り（62 個まで）月にする */
function defaultUnit(days: number): UsageUnit {
  if (days <= 31) return 'day';
  if (days <= 31 * 7) return 'week';
  return days <= UNIT_DAYS.month[1] ? 'month' : 'year';
}

/**
 * 選んだものから、数える期間を決める。終わりは昨日まで、始まりは残っている記録まで。
 * 選んだ期間に記録がまったくなければ、記録がないと示せるよう、始まりは動かさない。
 * countedSince は、数えられるいちばん古い日。ノートと一緒に残るもの（読まれた数・いいね）は、利用の記録より前からある。比べるのは、
 * どちらの期間にも利用の記録がそろっているときだけ
 */
export function usagePeriod(
  view: UsageView,
  {
    today,
    recordedSince,
    countedSince = recordedSince,
  }: { today: string; recordedSince: string | null; countedSince?: string | null },
): UsagePeriod {
  const yesterday = shiftDay(today, -1);
  const chosen = chosenRange(view, yesterday, countedSince);
  const { to } = chosen;
  const from =
    countedSince !== null && countedSince <= to ? later(chosen.from, countedSince) : chosen.from;

  const length = daysIn(chosen);
  const chart: ChartChoice = {
    ...(view.unit !== undefined && { unit: view.unit }),
    ...(view.trend !== undefined && { trend: view.trend }),
  };
  const endingAt = (end: string): UsageView | null => {
    if ('from' in view) return { from: shiftDay(end, 1 - length), to: end, ...chart };
    if (view.days === 'all') return null;
    // 昨日までなら終わりの日を書かず、あとで開き直してもそのときの昨日までにする
    return { days: view.days, ...(end !== yesterday && { to: end }), ...chart };
  };

  const days = daysIn({ from, to });
  const before = { from: shiftDay(from, -days), to: shiftDay(from, -1) };
  const units = USAGE_UNITS.filter((u) => days >= UNIT_DAYS[u][0] && days <= UNIT_DAYS[u][1]);
  return {
    from,
    to,
    before: recordedSince !== null && before.from >= recordedSince ? before : null,
    previous:
      countedSince !== null && countedSince < chosen.from
        ? endingAt(shiftDay(chosen.from, -1))
        : null,
    next: to < yesterday ? endingAt(earlier(shiftDay(to, length), yesterday)) : null,
    unit: units.find((u) => u === view.unit) ?? defaultUnit(days),
    units,
  };
}

function chosenRange(view: UsageView, yesterday: string, countedSince: string | null): DayRange {
  if (!('from' in view)) {
    const { days } = view;
    if (days === 'all') {
      const from = earlier(countedSince ?? shiftDay(yesterday, 1 - DEFAULT_DAYS), yesterday);
      return { from, to: yesterday };
    }
    const to = earlier(view.to ?? yesterday, yesterday);
    return { from: later(shiftDay(to, 1 - days), OLDEST_DAY), to };
  }
  // 始まりと終わりを逆に選んでも、同じ期間にする
  const [a, b] = [earlier(view.from, yesterday), earlier(view.to ?? yesterday, yesterday)];
  return { from: earlier(a, b), to: later(a, b) };
}
