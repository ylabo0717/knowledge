import { shiftDay } from '../domain/day.js';
import type { Viewer } from '../domain/note.js';
import { hasScope } from '../domain/token.js';
import {
  type DayRange,
  earlierDay,
  lastDays,
  RECENT_DAYS,
  type UsageFeature,
} from '../domain/usage-stats.js';
import type { UsageStatsRepository } from '../ports/index.js';
import { isAdmin } from './admin.js';
import { type SiteDayDeps, siteToday } from './site-day.js';

/** 読む人の統計（usage-reading.ts）と書く人の統計（usage-writing.ts）で共通の数え方 */

/** 頼まれた期間。to を省くか、昨日より後なら昨日まで（今日は途中なので）。from を省けば RECENT_DAYS 日 */
export interface RangeQuery {
  from?: string | undefined;
  to?: string | undefined;
}

/** 多い順の一覧を返す統計の問い合わせ。limit は 1 つの一覧で返す数 */
export type ItemsQuery = RangeQuery & { limit: number };

export async function rangeOf({ from, to }: RangeQuery, deps: SiteDayDeps): Promise<DayRange> {
  const yesterday = shiftDay((await siteToday(deps)).today, -1);
  const end = earlierDay(to ?? yesterday, yesterday);
  return { from: earlierDay(from ?? lastDays(end, RECENT_DAYS).from, end), to: end };
}

export const sumOf = <T>(items: T[], of: (item: T) => number): number =>
  items.reduce((sum, item) => sum + of(item), 0);

export interface StumbleSummary {
  /** 1 回でもつまずいた人。ログインの前の人は含めない */
  people: number;
  /** 起きたことごと。people はログインの前なら分からないので 0。回数の多い順 */
  items: { operation: string | null; code: string; people: number; count: number }[];
}

export function summarizeStumbles(
  stumbles: Awaited<ReturnType<UsageStatsRepository['stumbles']>>,
): StumbleSummary {
  const items = new Map<string, StumbleSummary['items'][number]>();
  for (const { userId, operation, code, count } of stumbles) {
    const key = JSON.stringify([operation, code]);
    const item = items.get(key) ?? { operation, code, people: 0, count: 0 };
    items.set(key, {
      ...item,
      people: item.people + (userId === null ? 0 : 1),
      count: item.count + count,
    });
  }
  return {
    people: new Set(stumbles.flatMap((s) => (s.userId === null ? [] : [s.userId]))).size,
    items: [...items]
      .toSorted(([a, x], [b, y]) => y.count - x.count || (a < b ? -1 : 1))
      .map(([, item]) => item),
  };
}

/** 機能を、1 日だけ使った人と、2 日以上使った人 */
export interface FeatureUse<F extends UsageFeature> {
  feature: F;
  once: number;
  repeated: number;
}

export const countFeatureUse = <F extends UsageFeature>(
  features: readonly F[],
  used: { feature: UsageFeature; days: number }[],
): FeatureUse<F>[] =>
  features.map((feature) => {
    const days = used.filter((u) => u.feature === feature).map((u) => u.days);
    const once = days.filter((n) => n === 1).length;
    return { feature, once, repeated: days.length - once };
  });

/** 利用の統計を読めるか。画面のセッションの管理者か、usage:read のトークン（持ち主がいまも管理者のときだけ、トークンに残る） */
export const canReadUsage = (viewer: Viewer): boolean =>
  viewer.kind === 'session' ? isAdmin(viewer) : hasScope(viewer.scopes, 'usage:read');
