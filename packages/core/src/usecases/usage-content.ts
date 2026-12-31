import { shiftDay } from '../domain/insights.js';
import type { Viewer } from '../domain/note.js';
import { type TagKey, tagKeyText } from '../domain/tag.js';
import { type DayRange, daysIn, lastDays } from '../domain/usage-stats.js';
import type { ContentSummary } from '../ports/index.js';
import { allSharedNames, type TagNameDeps } from './tag-names.js';
import { canReadUsage, type ItemsQuery, rangeOf } from './usage-parts.js';
import type { UsageStatsDeps } from './usage-stats.js';

type TagItem = Omit<ContentSummary['tags']['items'][number], 'key'> & { tag: string };

/** 前の期間の数。比べるのに使うものだけ */
type PreviousContent = DayRange &
  Pick<ContentSummary, 'reads' | 'likes' | 'averageSeconds'> & {
    tags: Pick<TagItem, 'tag' | 'reads'>[];
  };

/** tags の tag は、viewer の一覧に並ぶノートでいちばん多い表記（sharedNames） */
export type UsageContent = DayRange &
  Omit<ContentSummary, 'tags'> & {
    tags: { total: number; items: TagItem[] };
    previous: PreviousContent | null;
  };

/**
 * 記事の読まれ方（GET /usage/content）。読めるのは管理者と usage:read のトークンだけで、
 * だれが読んだかと、書いた人は返さない。
 * どれもノートの全件を集計して時間がかかるので、前の期間も 1 度に頼ませ、集計と表記を並べて読む
 */
export async function getUsageContent(
  deps: UsageStatsDeps & TagNameDeps,
  viewer: Viewer,
  query: ItemsQuery & { compare?: boolean },
): Promise<UsageContent | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const range = rangeOf(query, deps.clock);
  const [{ tags, ...content }, previous, names] = await Promise.all([
    deps.stats.content(range, query.limit),
    query.compare ? previousContent(deps, range, query.limit) : null,
    allSharedNames(deps, viewer),
  ]);
  const nameOf = (key: TagKey) => names.get(key) ?? tagKeyText(key);
  return {
    ...range,
    ...content,
    tags: {
      total: tags.total,
      items: tags.items.map(({ key, ...counts }) => ({ tag: nameOf(key), ...counts })),
    },
    previous: previous && {
      ...previous.range,
      reads: previous.reads,
      likes: previous.likes,
      averageSeconds: previous.averageSeconds,
      tags: previous.tags.items.map(({ key, reads }) => ({ tag: nameOf(key), reads })),
    },
  };
}

/** range のすぐ前の、同じ長さの期間。記録がすべて残っていなければ、少なく見えて比べられないので、集計せずに null */
async function previousContent({ stats }: UsageStatsDeps, range: DayRange, limit: number) {
  const before = lastDays(shiftDay(range.from, -1), daysIn(range));
  const recorded = await stats.activeRange();
  if (recorded === null || before.from < recorded.from) return null;
  return { range: before, ...(await stats.content(before, limit)) };
}
