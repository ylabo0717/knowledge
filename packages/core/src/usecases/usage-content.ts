import type { Viewer } from '../domain/note.js';
import { tagKeyText } from '../domain/tag.js';
import type { DayRange } from '../domain/usage-stats.js';
import type { ContentSummary } from '../ports/index.js';
import { sharedNames, type TagNameDeps } from './tag-names.js';
import { canReadUsage, type ItemsQuery, rangeOf } from './usage-parts.js';
import type { UsageStatsDeps } from './usage-stats.js';

type TagItem = Omit<ContentSummary['tags']['items'][number], 'key'> & { tag: string };

/** tags の tag は、viewer の一覧に並ぶノートでいちばん多い表記（sharedNames） */
export type UsageContent = DayRange &
  Omit<ContentSummary, 'tags'> & { tags: { total: number; items: TagItem[] } };

/**
 * 記事の読まれ方（GET /usage/content）。読めるのは管理者と usage:read のトークンだけで、
 * だれが読んだかと、書いた人は返さない
 */
export async function getUsageContent(
  deps: UsageStatsDeps & TagNameDeps,
  viewer: Viewer,
  query: ItemsQuery,
): Promise<UsageContent | 'forbidden'> {
  if (!canReadUsage(viewer)) return 'forbidden';
  const range = rangeOf(query, deps.clock);
  const { tags, ...content } = await deps.stats.content(range, query.limit);
  const names = await sharedNames(
    deps,
    viewer,
    tags.items.map(({ key }) => key),
  );
  return {
    ...range,
    ...content,
    tags: {
      total: tags.total,
      items: tags.items.map(({ key, ...counts }) => ({
        tag: names.get(key) ?? tagKeyText(key),
        ...counts,
      })),
    },
  };
}
