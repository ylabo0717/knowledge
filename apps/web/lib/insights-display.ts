import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { MyInsights } from './api';

/** マイページ（/me）での、GET /me/insights の数字の見せ方 */

const DAY_MS = 24 * 60 * 60 * 1000;

export function shiftDay(day: string, n: number): string {
  return new Date(Date.parse(`${day}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);
}

/** 0 が日曜 */
function weekday(day: string): number {
  return new Date(`${day}T00:00:00Z`).getUTCDay();
}

/**
 * 草の色の濃さと、その濃さになる最小の回数（凡例に出す範囲）。比べる相手は過去の自分なので、
 * ほかの日の回数に合わせて段階を変えず、同じ回数はいつも同じ濃さにする。範囲の文言は ContributionGraph の legend
 */
export const contributionLegend = [
  { level: 0, min: 0 },
  { level: 1, min: 1 },
  { level: 2, min: 2 },
  { level: 3, min: 4 },
  { level: 4, min: 6 },
] as const;

export type ContributionLevel = (typeof contributionLegend)[number]['level'];

function levelOf(count: number): ContributionLevel {
  return contributionLegend.findLast(({ min }) => count >= min)?.level ?? 0;
}

/** 草の 1 マス。最初の週の期間より前の日と、最後の週の今日より後の日は、count が null の空きマス */
export type ContributionCell =
  | { day: string; count: null }
  | { day: string; count: number; level: ContributionLevel; label: string };

export interface ContributionWeek {
  /** 日曜から土曜までの 7 マス */
  days: ContributionCell[];
  /** この週に期間の中の月の 1 日があれば、その月の名前（「12月」） */
  month: string | null;
}

export interface ContributionGraph {
  weeks: ContributionWeek[];
  /** 期間の中の回数（編集セッションとコメント）の合計 */
  total: number;
}

/**
 * 草のマスを、列が週（日曜から土曜）・行が曜日の形に並べる。期間（API の contributionPeriod）の最後の日（日本時間の今日）が最後のマス。
 * API は回数のない日を返さないので、その日は 0 回のマスで埋める
 */
export function contributionGraph(
  contributions: MyInsights['contributions'],
  { from: start, to: today }: MyInsights['contributionPeriod'],
  t: Words<'ContributionGraph'>,
  locale: Locale,
): ContributionGraph {
  const dayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const monthFormat = new Intl.DateTimeFormat(locale, { month: 'short', timeZone: 'UTC' });
  const counts = new Map(contributions.map(({ day, count }) => [day, count]));
  const cellOf = (day: string): ContributionCell => {
    if (day < start || day > today) return { day, count: null };
    const count = counts.get(day) ?? 0;
    return {
      day,
      count,
      level: levelOf(count),
      label: t('day', { date: dayFormat.format(new Date(day)), count }),
    };
  };

  const weeks: ContributionWeek[] = [];
  let total = 0;
  for (
    let sunday = shiftDay(start, -weekday(start));
    sunday <= today;
    sunday = shiftDay(sunday, 7)
  ) {
    const days = Array.from({ length: 7 }, (_, i) => cellOf(shiftDay(sunday, i)));
    const first = days.find((cell) => cell.count !== null && cell.day.endsWith('-01'));
    weeks.push({
      days,
      month: first === undefined ? null : monthFormat.format(new Date(first.day)),
    });
    for (const cell of days) total += cell.count ?? 0;
  }
  return { weeks, total };
}

export interface MonthRow {
  month: string;
  /** 「2026年11月」。最後の月（今月）は途中なので「（今月）」を足す */
  label: string;
  readers: number;
  aiReferences: number;
  /** 棒の長さ。12 か月の最大を 100 とした割合 */
  readersPercent: number;
  aiReferencesPercent: number;
}

/** 読者数の推移の行。API は今月を含む 12 か月を古い順に返す */
export function monthRows(
  months: MyInsights['months'],
  t: Words<'MonthRow'>,
  locale: Locale,
): MonthRow[] {
  const format = new Intl.DateTimeFormat(locale, {
    year: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  });
  const maxReaders = Math.max(0, ...months.map((m) => m.readers));
  const maxAiReferences = Math.max(0, ...months.map((m) => m.aiReferences));
  const percent = (value: number, max: number) => (max === 0 ? 0 : (value / max) * 100);
  return months.map(({ month, readers, aiReferences }, i) => {
    const label = format.format(new Date(month.slice(0, 7)));
    return {
      month,
      label: i === months.length - 1 ? t('thisMonth', { label }) : label,
      readers,
      aiReferences,
      readersPercent: percent(readers, maxReaders),
      aiReferencesPercent: percent(aiReferences, maxAiReferences),
    };
  });
}

const countFormat = new Intl.NumberFormat('ja-JP');

export function formatCount(n: number): string {
  return countFormat.format(n);
}

/** マイページの上に出す 4 つの数。今月（API の months の最後の月）の読者数と AI 参照回数、公開したノートの数、いまのいいねの合計 */
export function insightSummary(insights: {
  months: Pick<MyInsights['months'][number], 'readers' | 'aiReferences'>[];
  notes: Pick<MyInsights['notes'][number], 'likeCount'>[];
}) {
  const thisMonth = insights.months.at(-1);
  return {
    readersThisMonth: thisMonth?.readers ?? 0,
    aiReferencesThisMonth: thisMonth?.aiReferences ?? 0,
    notes: insights.notes.length,
    likes: insights.notes.reduce((sum, note) => sum + note.likeCount, 0),
  };
}

/** 「ノートごとの反応」で初めから見せる本数 */
const TOP_NOTES = 10;

/** 読者数の多い順に並べ、初めから見せるもの（top）と、開いて見る残り（rest）に分ける。同じ数なら AI 参照回数の多い順、それも同じなら元の順 */
export function rankedNotes<
  T extends Pick<MyInsights['notes'][number], 'readers' | 'aiReferences'>,
>(notes: readonly T[]): { top: T[]; rest: T[] } {
  const ranked = notes.toSorted((a, b) => b.readers - a.readers || b.aiReferences - a.aiReferences);
  return { top: ranked.slice(0, TOP_NOTES), rest: ranked.slice(TOP_NOTES) };
}
