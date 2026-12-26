import type { Viewer } from '../domain/note.js';
import type { UsageEntrance } from '../domain/usage.js';
import {
  type CountBin,
  type DayRange,
  inBin,
  isReadingStumble,
  READER_FEATURES,
  type ReaderFeature,
  SECONDS_BINS,
} from '../domain/usage-stats.js';
import type { SearchSummary } from '../ports/index.js';
import {
  canReadUsage,
  countFeatureUse,
  type FeatureUse,
  type ItemsQuery,
  type RangeQuery,
  rangeOf,
  type StumbleSummary,
  summarizeStumbles,
  sumOf,
} from './usage-parts.js';
import type { UsageStatsDeps } from './usage-stats.js';

/*
 * 読む人の使い方の統計。読めるのは管理者と usage:read のトークンだけで、だれのものかは返さない。
 * 検索した言葉は、だれが探したかを付けずに返す
 */

export interface UsageSearches extends DayRange, SearchSummary {
  /** 残っている記録のいちばん古い日。これより前のことは分からない */
  recordedSince: string | null;
}

/** 画面で探した言葉と、探しものの終わり方（GET /usage/searches） */
export async function getUsageSearches(
  deps: UsageStatsDeps,
  viewer: Viewer,
  query: ItemsQuery,
): Promise<UsageSearches | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const range = rangeOf(query, deps.clock);
  const [active, searches] = await Promise.all([
    deps.stats.activeRange(),
    deps.stats.searches(range, query.limit),
  ]);
  return { ...range, recordedSince: active?.from ?? null, ...searches };
}

export interface UsageReading extends DayRange {
  recordedSince: string | null;
  /** ほかの人の記事を開いた回数と、開いた人。averageSeconds は 1 回あたりの見ていた秒数で、開いていなければ null */
  openings: {
    count: number;
    people: number;
    averageSeconds: number | null;
    seconds: (CountBin & { count: number })[];
  };
  /** その入口から 1 回でも開いた人。多い順 */
  entrances: { from: UsageEntrance; people: number }[];
  stumbles: StumbleSummary;
  features: FeatureUse<ReaderFeature>[];
}

/** 記事の開き方と読み方（GET /usage/reading） */
export async function getUsageReading(
  deps: UsageStatsDeps,
  viewer: Viewer,
  query: RangeQuery,
): Promise<UsageReading | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const range = rangeOf(query, deps.clock);
  const [active, viewed, entrances, stumbled, used] = await Promise.all([
    deps.stats.activeRange(),
    deps.stats.viewingSeconds(range),
    deps.stats.entrances(range),
    deps.stats.stumbles(range),
    deps.stats.featureDays(range, READER_FEATURES),
  ]);
  const count = sumOf(viewed, (v) => v.count);
  return {
    ...range,
    recordedSince: active?.from ?? null,
    openings: {
      count,
      people: new Set(entrances.map((e) => e.userId)).size,
      averageSeconds: count === 0 ? null : sumOf(viewed, (v) => v.seconds * v.count) / count,
      seconds: SECONDS_BINS.map((bin) => ({
        ...bin,
        count: sumOf(
          viewed.filter((v) => inBin(bin, v.seconds)),
          (v) => v.count,
        ),
      })),
    },
    entrances: peoplePerEntrance(entrances),
    stumbles: summarizeStumbles(stumbled.filter(isReadingStumble)),
    features: countFeatureUse(READER_FEATURES, used),
  };
}

function peoplePerEntrance(opened: { from: UsageEntrance }[]): UsageReading['entrances'] {
  const people = new Map<UsageEntrance, number>();
  // 人と入口の組で 1 行なので、行の数が人数になる
  for (const { from } of opened) people.set(from, (people.get(from) ?? 0) + 1);
  return [...people]
    .map(([from, n]) => ({ from, people: n }))
    .toSorted((a, b) => b.people - a.people || (a.from < b.from ? -1 : 1));
}
