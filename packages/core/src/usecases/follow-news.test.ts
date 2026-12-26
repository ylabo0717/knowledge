import { describe, expect, it } from 'vitest';
import type { NoteSummary, Viewer } from '../domain/note.js';
import { tagOf } from '../domain/tag.js';
import type {
  FeedItem,
  FeedRepository,
  FollowRepository,
  Follows,
  NoteRepository,
} from '../ports/index.js';
import { findFollowNews } from './follow-news.js';

const followedAt = new Date('2026-12-22T09:00:00+09:00');
const alice: Viewer = { kind: 'session', userId: 'alice', role: 'member' };

interface FakeNote {
  id: string;
  owner: string;
  tags: string[];
  /** 指定した人だけのノートの、公開中の版の番号。省けば公開ノート */
  restrictedAt?: number;
}

/** フィードに古い順で flowed を流した状態で、フォロー中の新着を探す。hidden はほかの人に見せていない版の番号 */
function find(follows: Follows, notes: FakeNote[], flowed: string[], hidden?: number) {
  const items = flowed
    .map((noteId, i) => ({
      seq: i + 1,
      noteId,
      revisionId: `r${i + 1}`,
      at: new Date(followedAt.getTime() + i),
    }))
    .toReversed() as FeedItem[];
  const deps = {
    follows: {
      newsPosition: async () => ({ seen: 0, read: 0 }),
    } as unknown as FollowRepository,
    feed: {
      list: async ({ limit }: { limit: number }) => ({ items: items.slice(0, limit), next: null }),
    } as unknown as FeedRepository,
    notes: {
      findSummaries: async (ids: string[]) =>
        notes
          .filter((n) => ids.includes(n.id))
          .map(({ id, owner, tags, restrictedAt }) => ({
            id,
            tags,
            owner: author(owner),
            visibility: restrictedAt === undefined ? 'public' : 'restricted',
            revision: restrictedAt,
          })) as NoteSummary[],
      // 流した順の番号を、そのまま版の番号とする
      findRevisionHeads: async (ids: string[]) =>
        new Map(
          ids.map((id) => {
            const number = Number(id.slice(1));
            return [id, { number, shared: number !== hidden }];
          }),
        ),
    } as unknown as NoteRepository,
  };
  return findFollowNews(deps, alice, follows);
}

const author = (id: string, disabled = false) => ({ id, handle: id, displayName: id, disabled });
const followsOf = (over: Partial<Follows>): Follows => ({
  tags: [],
  mutedTags: [],
  authors: [],
  mutedAuthors: [],
  mutedNotes: [],
  ...over,
});

describe('findFollowNews', () => {
  it('無効になった人のフォローでは知らせない。フォローしているタグが付いていれば、タグの新着として数える', async () => {
    const authors = [{ author: author('bob', true), at: followedAt }];
    const notes = [{ id: 'n1', owner: 'bob', tags: ['csv'] }];
    expect(await find(followsOf({ authors }), notes, ['n1'])).toBeNull();
    const tags = [{ ...tagOf('csv'), at: followedAt }];
    expect(await find(followsOf({ authors, tags }), notes, ['n1'])).toMatchObject({
      count: 1,
      tags: [{ name: 'csv', count: 1 }],
      authors: [],
    });
  });

  it('フォローもミュートも、大文字と小文字だけが違う表記のタグに当てる', async () => {
    const tags = [{ ...tagOf('Llm'), at: followedAt }];
    const notes = [
      { id: 'n1', owner: 'bob', tags: ['LLM'] },
      { id: 'n2', owner: 'carol', tags: ['llm', 'Draft Notes'] },
    ];
    expect(await find(followsOf({ tags }), notes, ['n1', 'n2'])).toMatchObject({
      count: 2,
      tags: [{ key: tagOf('LLM').key, count: 2 }],
    });
    const mutedTags = [{ ...tagOf('draft notes'), at: followedAt }];
    expect(await find(followsOf({ tags, mutedTags }), notes, ['n1', 'n2'])).toMatchObject({
      count: 1,
    });
  });

  it('ミュートしているタグのノートは、フォローしている人が書いても知らせない', async () => {
    const authors = [{ author: author('bob'), at: followedAt }];
    const mutedTags = [{ ...tagOf('日報'), at: followedAt }];
    const notes = [{ id: 'n1', owner: 'bob', tags: ['日報', 'csv'] }];
    expect(await find(followsOf({ authors }), notes, ['n1'])).toMatchObject({ count: 1 });
    expect(await find(followsOf({ authors, mutedTags }), notes, ['n1'])).toBeNull();
  });

  it('ミュートしている人のノートは、フォローしているタグが付いていても知らせない', async () => {
    const tags = [{ ...tagOf('csv'), at: followedAt }];
    const mutedAuthors = [{ author: author('bob'), at: followedAt }];
    const notes = [
      { id: 'n1', owner: 'bob', tags: ['csv'] },
      { id: 'n2', owner: 'carol', tags: ['csv'] },
    ];
    expect(await find(followsOf({ tags, mutedAuthors }), notes, ['n1'])).toBeNull();
    expect(await find(followsOf({ tags, mutedAuthors }), notes, ['n1', 'n2'])).toMatchObject({
      count: 1,
    });
  });

  it('ミュートしているノートは、フォローしている人が書いても、フォローしているタグが付いていても知らせない', async () => {
    const authors = [{ author: author('bob'), at: followedAt }];
    const tags = [{ ...tagOf('csv'), at: followedAt }];
    const mutedNotes = [{ noteId: 'n1', at: followedAt }];
    const notes = [
      { id: 'n1', owner: 'bob', tags: ['csv'] },
      { id: 'n2', owner: 'bob', tags: [] },
    ];
    const follows = followsOf({ authors, tags, mutedNotes });
    expect(await find(follows, notes, ['n1', 'n1'])).toBeNull();
    expect(await find(follows, notes, ['n1', 'n2', 'n1'])).toMatchObject({ count: 1, tags: [] });
  });

  it('指定した人だけのノートは、フィードと同じく公開中の版の項目だけを数え、選ぶ前に公開した版があることを知らせない', async () => {
    const follows = followsOf({ authors: [{ author: author('bob'), at: followedAt }] });
    const notes = (restrictedAt: number) => [{ id: 'n1', owner: 'bob', tags: [], restrictedAt }];
    // 版 1 が流れたあと、流れない小さな直しで版 2 を公開した
    expect(await find(follows, notes(2), ['n1'])).toBeNull();
    expect(await find(follows, notes(1), ['n1'])).toMatchObject({ count: 1, seq: 1 });
  });

  it('公開ノートの、ほかの人に見せていない版の項目は数えない', async () => {
    const follows = followsOf({ authors: [{ author: author('bob'), at: followedAt }] });
    const notes = [{ id: 'n1', owner: 'bob', tags: [] }];
    expect(await find(follows, notes, ['n1'], 1)).toBeNull();
    expect(await find(follows, notes, ['n1', 'n1'], 1)).toMatchObject({ count: 1, seq: 2 });
  });

  it('フィードの新しい 100 件までから探す', async () => {
    const follows = followsOf({ authors: [{ author: author('bob'), at: followedAt }] });
    const notes = [
      { id: 'bobs', owner: 'bob', tags: [] },
      { id: 'other', owner: 'carol', tags: [] },
    ];
    const others = (n: number) => Array.from({ length: n }, () => 'other');
    expect(await find(follows, notes, ['bobs', ...others(99)])).toMatchObject({ count: 1 });
    expect(await find(follows, notes, ['bobs', ...others(100)])).toBeNull();
  });
});
