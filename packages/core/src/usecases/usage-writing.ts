import { shiftDay } from '../domain/insights.js';
import type { Viewer } from '../domain/note.js';
import {
  type CountBin,
  type DayRange,
  inBin,
  isWritingStumble,
  NOTE_FOLLOW_DAYS,
  NOTE_READERS_BINS,
  type PublishCheckOutcome,
  REACTION_DAYS_BINS,
  WRITER_FEATURES,
  type WriterFeature,
} from '../domain/usage-stats.js';
import {
  canReadUsage,
  countFeatureUse,
  type FeatureUse,
  type RangeQuery,
  rangeOf,
  type StumbleSummary,
  summarizeStumbles,
  sumOf,
} from './usage-parts.js';
import type { UsageStatsDeps } from './usage-stats.js';

/*
 * 書く人の使い方の統計。読めるのは管理者と usage:read のトークンだけで、だれのものかは返さない
 */

export interface UsageWriting extends DayRange {
  /** 残っている記録のいちばん古い日。これより前のことは分からない */
  recordedSince: string | null;
  /** 新しく公開した公開ノートと、公開した人 */
  publications: { count: number; people: number };
  /** 書く人のつまずき */
  stumbles: StumbleSummary;
  features: FeatureUse<WriterFeature>[];
  /** 頼まれた期間より NOTE_FOLLOW_DAYS 日前の同じ長さの期間。そのあとの NOTE_FOLLOW_DAYS 日がもう終わっているので、最後まで追える */
  followed: DayRange & {
    checks: Record<PublishCheckOutcome, number>;
    /** 新しく公開した公開ノート */
    notes: number;
    /** 公開した日から NOTE_FOLLOW_DAYS 日のうちに読んだ人の数ごとの、ノートの数 */
    readers: (CountBin & { notes: number })[];
    /** 公開から最初の反応までに過ぎた日数ごとの、ノートの数。none はまだ反応がないもの */
    reactions: { days: (CountBin & { notes: number })[]; none: number };
  };
}

/** 公開までの進み方と、公開したノートの受け取られ方（GET /usage/writing） */
export async function getUsageWriting(
  deps: UsageStatsDeps,
  viewer: Viewer,
  query: RangeQuery,
): Promise<UsageWriting | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const range = rangeOf(query, deps.clock);
  const followed = {
    from: shiftDay(range.from, -NOTE_FOLLOW_DAYS),
    to: shiftDay(range.to, -NOTE_FOLLOW_DAYS),
  };
  const [active, totals, stumbled, used, checks, notes] = await Promise.all([
    deps.stats.activeRange(),
    deps.stats.totals(range),
    deps.stats.stumbles(range),
    deps.stats.featureDays(range, WRITER_FEATURES),
    deps.stats.publishChecks(followed),
    deps.stats.publishedNotes(followed),
  ]);
  const reacted = notes.flatMap((n) => (n.reactedAfterDays === null ? [] : [n.reactedAfterDays]));
  return {
    ...range,
    recordedSince: active?.from ?? null,
    publications: {
      count: sumOf(totals, (t) => t.published),
      people: totals.filter((t) => t.published > 0).length,
    },
    stumbles: summarizeStumbles(stumbled.filter(isWritingStumble)),
    features: countFeatureUse(WRITER_FEATURES, used),
    followed: {
      ...followed,
      checks,
      notes: notes.length,
      readers: notesPerBin(
        NOTE_READERS_BINS,
        notes.map((n) => n.readers),
      ),
      reactions: {
        days: notesPerBin(REACTION_DAYS_BINS, reacted),
        none: notes.length - reacted.length,
      },
    },
  };
}

const notesPerBin = (bins: readonly CountBin[], counts: number[]) =>
  bins.map((bin) => ({ ...bin, notes: counts.filter((n) => inBin(bin, n)).length }));
