import { describe, expect, it } from 'vitest';
import { jaNoteWords } from '../i18n/testing';
import type { DraftItem } from './api';
import {
  draftHeading,
  draftSearchOf,
  draftStateLabel,
  draftsBesideBacklinks,
  draftsBesideResults,
  draftsLinkingTo,
} from './draft-display';
import type { SearchQuery } from './note-display';

describe('draftHeading', () => {
  it('題があれば題を出す', () => {
    expect(draftHeading({ title: '手順書', provisionalTitle: null }, jaNoteWords)).toEqual({
      text: '手順書',
      untitled: false,
    });
  });

  it('題がなければ（空白だけも）仮見出しを出し、無題であることを添える', () => {
    expect(draftHeading({ title: ' ', provisionalTitle: '今日のメモ' }, jaNoteWords)).toEqual({
      text: '今日のメモ',
      untitled: true,
    });
  });

  it('仮見出しもなければ（本文が空かコードだけ、秘密情報のおそれ）「無題」とし、日時で見分ける', () => {
    expect(draftHeading({ title: '', provisionalTitle: null }, jaNoteWords)).toEqual({
      text: '無題',
      untitled: true,
    });
  });
});

describe('draftStateLabel', () => {
  it('まだ公開していないものと、公開したあとの変更を分ける', () => {
    expect(draftStateLabel({ publishedRevision: null })).toBe('unpublished');
    expect(draftStateLabel({ publishedRevision: 3 })).toBe('unpublishedChanges');
  });
});

describe('draftSearchOf', () => {
  const query = (over: Partial<SearchQuery> = {}): SearchQuery => ({
    q: '予算',
    match: 'all',
    sort: 'relevance',
    target: 'any',
    ...over,
  });

  it('言葉だけか、自分で絞った検索なら、下書きも探す。おすすめはすべての語で、ほかはノートと同じ一致のしかたで探す', () => {
    expect(draftSearchOf(query({ match: 'hybrid' }), 'alice')).toEqual({ q: '予算', match: 'all' });
    expect(draftSearchOf(query({ match: 'partial' }), 'alice')).toEqual({
      q: '予算',
      match: 'partial',
    });
    expect(draftSearchOf(query({ match: 'literal', author: 'alice' }), 'alice')).toEqual({
      q: '予算',
      match: 'literal',
    });
  });

  it.each<Partial<SearchQuery>>([
    { author: 'bob' },
    { tag: '設計' },
    { period: '7d' },
    { scope: 'bookmarks' },
    { target: 'title' },
    { aiGenerated: 'hide' },
  ])('下書きに当てはめられない条件 %o で絞り込んでいれば探さない', (over) => {
    expect(draftSearchOf(query(over), 'alice')).toBeNull();
  });
});

describe('draftsLinkingTo', () => {
  it('ノートの URL を本文に含む自分の下書きを、記法の混じる抜粋を外して返す。自分自身は除く', async () => {
    const draft = (id: string) => ({ id, excerpt: '[メモ](/notes/n-1)' }) as DraftItem;
    const asked: unknown[] = [];
    const found = await draftsLinkingTo('n-1', async (query) => {
      asked.push(query);
      return { drafts: [draft('n-2'), draft('n-1')] };
    });
    expect(asked).toEqual([{ q: '/notes/n-1', match: 'literal', limit: 100 }]);
    expect(found).toEqual([{ id: 'n-2', excerpt: null }]);
  });
});

describe('draftsBesideBacklinks', () => {
  const memo = { id: 'memo', publishedRevision: null } as DraftItem;
  const revised = { id: 'revised', publishedRevision: 1 } as DraftItem;

  it('「このノートへのリンク」に並んだノートを除く', () => {
    expect(draftsBesideBacklinks([memo, revised], [{ id: 'revised' }])).toEqual([memo]);
    expect(draftsBesideBacklinks([memo, revised], [])).toEqual([memo, revised]);
  });

  it('「このノートへのリンク」を読み込めなければ、読み直すと並びうる公開したことのあるノートを除く', () => {
    expect(draftsBesideBacklinks([memo, revised], null)).toEqual([memo]);
  });
});

describe('draftsBesideResults', () => {
  const draft = (id: string) => ({ id }) as DraftItem;

  it('記事に並んだノートの下書きは除く', () => {
    const page = { drafts: [draft('a'), draft('b')], more: false };
    expect(draftsBesideResults(page, [{ id: 'a' }])).toEqual({ items: [draft('b')], more: false });
    expect(draftsBesideResults(page, [{ id: 'a' }, { id: 'b' }])).toBeNull();
  });

  it('読んだ分がすべて記事と重なっても、続きがあれば、続きへ行けるよう空の一覧で返す', () => {
    const page = { drafts: [draft('a')], more: true };
    expect(draftsBesideResults(page, [{ id: 'a' }])).toEqual({ items: [], more: true });
  });
});
