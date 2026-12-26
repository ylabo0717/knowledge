import { describe, expect, it } from 'vitest';
import { listPage } from './list-page';

describe('続きの位置で読む一覧のページ', () => {
  it('並べるものがあれば、続きの有無と合わせて並べる', () => {
    expect(listPage(undefined, { items: ['a'], nextCursor: null })).toEqual({
      kind: 'items',
      items: ['a'],
      nextCursor: null,
      continued: false,
    });
    expect(listPage('c', { items: ['a'], nextCursor: 'n' })).toEqual({
      kind: 'items',
      items: ['a'],
      nextCursor: 'n',
      continued: true,
    });
  });

  it('0 件でも続きがあれば、先頭でも続きのページでも「何もない」とは言わずに続きを出す', () => {
    expect(listPage(undefined, { items: [], nextCursor: 'n' })).toEqual({
      kind: 'emptyPage',
      nextCursor: 'n',
      continued: false,
    });
    expect(listPage('c', { items: [], nextCursor: 'n' })).toEqual({
      kind: 'emptyPage',
      nextCursor: 'n',
      continued: true,
    });
  });

  it('0 件で続きのあるページが 2 つ続いたあとに 1 件のページが来ても、どのページも何もないとは言わない', () => {
    const pages = [
      listPage(undefined, { items: [], nextCursor: 'c2' }),
      listPage('c2', { items: [], nextCursor: 'c3' }),
      listPage('c3', { items: ['a'], nextCursor: null }),
    ];
    expect(pages.map((page) => page.kind)).toEqual(['emptyPage', 'emptyPage', 'items']);
  });

  it('先頭のページが 0 件で続きもなければ一覧に何もない、続きのページなら終わり（前のページまでに並べたので何もないとは言わない）', () => {
    expect(listPage(undefined, { items: [], nextCursor: null })).toEqual({ kind: 'none' });
    expect(listPage('c', { items: [], nextCursor: null })).toEqual({ kind: 'end' });
  });

  it('取れなければ失敗。続きの位置から読んでいたかを添える（壊れた位置なら先頭から読み直させる）', () => {
    expect(listPage(undefined, null)).toEqual({ kind: 'failed', continued: false });
    expect(listPage('c', null)).toEqual({ kind: 'failed', continued: true });
  });
});
