import { expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import { type TagNameCount, tagKey, tagOf } from '../domain/tag.js';
import type { ContentSummary, UsageStatsRepository } from '../ports/index.js';
import { getUsageContent } from './usage-content.js';

/** 日本時間の 2026-12-22（火）の 0 時 30 分。UTC ではまだ 21 日 */
const now = new Date('2026-12-22T00:30:00+09:00');

const summary: ContentSummary = {
  ...{ published: 3, readNotes: 1, reads: 2, likes: 1, averageSeconds: 30 },
  tags: {
    total: 2,
    items: [
      { key: tagKey('llm'), reads: 2, notes: 3, writers: 2, averageSeconds: 30 },
      { key: tagKey('社内'), reads: 1, notes: 1, writers: 1, averageSeconds: null },
    ],
  },
  notes: { total: 0, items: [] },
};

const setup = () => {
  const asked: unknown[] = [];
  const content: UsageStatsRepository['content'] = async (...args) => {
    asked.push(args);
    return summary;
  };
  return {
    asked,
    deps: {
      stats: { content } as UsageStatsRepository,
      clock: { now: () => now },
      notes: { countTags: async (): Promise<TagNameCount[]> => [{ ...tagOf('LLM'), count: 3 }] },
    },
  };
};

it('管理者には、昨日までの 28 日の記事の読まれ方を返す。タグは一覧と同じ表記にする', async () => {
  const { deps, asked } = setup();
  const admin: Viewer = { kind: 'session', userId: 'admin', role: 'admin' };
  const recent = { from: '2026-11-24', to: '2026-12-21' };
  expect(await getUsageContent(deps, admin, { limit: 5 })).toEqual({
    ...recent,
    ...summary,
    tags: {
      total: 2,
      items: [
        { tag: 'LLM', reads: 2, notes: 3, writers: 2, averageSeconds: 30 },
        { tag: '社内', reads: 1, notes: 1, writers: 1, averageSeconds: null },
      ],
    },
  });
  expect(asked).toEqual([[recent, 5]]);
});

it('管理者の画面のセッションでなければ返さない', async () => {
  const viewers: Viewer[] = [
    { kind: 'session', userId: 'member', role: 'member' },
    { kind: 'token', userId: 'admin', tokenId: 'token', scopes: ['notes:read'] } as Viewer,
  ];
  for (const viewer of viewers) {
    const { deps, asked } = setup();
    expect(await getUsageContent(deps, viewer, { limit: 5 })).toBe('forbidden');
    expect(asked).toEqual([]);
  }
});
