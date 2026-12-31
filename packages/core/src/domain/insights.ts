/**
 * マイページの数字の決まり。計測のモジュールのもの。
 * 日はすべて Asia/Tokyo の暦の日（YYYY-MM-DD）で数える。
 * だれにでも見える人のランキングや、よく読まれたノートの紹介は作らない。紹介すると、読まれたものがさらに読まれ、
 * 閲覧が一部のノートに偏るため
 */

import { tokyoDay } from './view.js';

/** 草（貢献グラフ）で数える日数。日本時間の今日を含めて 365 日 */
export const CONTRIBUTION_DAYS = 365;

/** 読者数の推移で返す月の数。日本時間の今月を含めて 12 か月 */
export const INSIGHT_MONTHS = 12;

/** 年間ふりかえりの「よく読まれたノート」に並べる件数 */
export const REVIEW_TOP_NOTES = 3;

/**
 * 読まれた数。readers は画面で読んだ人の数で、日ごとのユニーク読者を合わせたもの（延べ人日）。
 * 同じ人が同じ日にいくつのノートを読んでも 1 人で、別の日に読めば、その日数だけ数える。aiReferences はトークン（API・MCP）での取得の数で、
 * ノート・閲覧者・日・経路の組で 1 回
 */
export interface ViewTotals {
  readers: number;
  aiReferences: number;
}

/**
 * ノートごとの、これまでに読まれた数。readers は画面で読んだ人の数で、同じ人が何度読んでも 1 人（保存期間を過ぎて閲覧の記録が消えてからまた読んだ人は、もう 1 人と数える）。readersToday はそのうち今日初めて読んだ人。
 * views は画面で読んだ回数で、同じ人が読み返すたびに数えるので、いつも readers 以上。aiReferences は ViewTotals と同じ
 */
export interface NoteViewTotals {
  readers: number;
  readersToday: number;
  views: number;
  aiReferences: number;
}

// 集計中に表示しても、件数とその集計の開始時刻が食い違わないように一緒に読む。
export interface NoteRollup {
  totals: Map<string, NoteViewTotals>;
  rollupStartedAt: Date | null;
}

/**
 * 期間に読まれた数。readers は期間に画面で読んだ人の数で、同じ人がどのノートを何日読んでも 1 人。readersByNote はノートごとのその数で、
 * 画面で読まれていないノートは含めない。aiReferences は ViewTotals と同じ
 */
export interface PeriodViewTotals {
  readers: number;
  aiReferences: number;
  readersByNote: Map<string, number>;
}

/** 日（YYYY-MM-DD）ごとの、読まれた数 */
export interface DailyViewTotals extends ViewTotals {
  day: string;
}

/** 日（YYYY-MM-DD）ごとの数 */
export interface DayCount {
  day: string;
  count: number;
}

/** 日ごとの数を、同じ日どうし合わせて日の古い順に並べる */
export function sumByDay(counts: DayCount[]): DayCount[] {
  const sums = new Map<string, number>();
  for (const { day, count } of counts) sums.set(day, (sums.get(day) ?? 0) + count);
  return [...sums]
    .map(([day, count]) => ({ day, count }))
    .toSorted((a, b) => (a.day < b.day ? -1 : 1));
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** day（YYYY-MM-DD）の n 日後（負なら前）の日 */
export function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * 集計のジョブが集計し直す日。日本時間の昨日と今日（古い順）。
 * 日が変わった直後の回でも、前の日の終わりに記録された閲覧を拾えるよう、昨日も集計し直す
 */
export function rollupDays(now: Date): [string, string] {
  const today = tokyoDay(now);
  return [shiftDay(today, -1), today];
}

/** 草で数える期間（日本時間の日、両端を含む）。今日（to）を含めて CONTRIBUTION_DAYS 日 */
export function contributionPeriod(now: Date): { from: string; to: string } {
  const to = tokyoDay(now);
  return { from: shiftDay(to, -(CONTRIBUTION_DAYS - 1)), to };
}

/** day（YYYY-MM-DD）の、日本時間の 0 時 */
export function startOfTokyoDay(day: string): Date {
  return new Date(`${day}T00:00:00+09:00`);
}

/** 草で数える最初の時刻。期間の最初の日の、日本時間の 0 時 */
export function contributionSince(now: Date): Date {
  return startOfTokyoDay(contributionPeriod(now).from);
}

/**
 * 年間ふりかえりで数える期間（日本時間の日、両端を含む）。year（西暦 4 桁）の 1 月 1 日から 12 月 31 日までで、
 * まだ終わっていない年は今日まで。まだ来ていない年は null
 */
export function reviewPeriod(year: number, now: Date): { from: string; to: string } | null {
  const today = tokyoDay(now);
  const from = `${year}-01-01`;
  if (from > today) return null;
  return { from, to: today.startsWith(`${year}-`) ? today : `${year}-12-31` };
}

/** 読者数の推移で返す月（YYYY-MM）。日本時間の今月を含む INSIGHT_MONTHS か月を、古い順に */
export function insightMonths(now: Date): [string, ...string[]] {
  const [year, month] = tokyoDay(now).split('-').map(Number) as [number, number];
  /** 今月の (INSIGHT_MONTHS - 1 - i) か月前 */
  const nth = (i: number) =>
    new Date(Date.UTC(year, month - INSIGHT_MONTHS + i, 1)).toISOString().slice(0, 7);
  return [nth(0), ...Array.from({ length: INSIGHT_MONTHS - 1 }, (_, i) => nth(i + 1))];
}
