import { describe, expect, it } from 'vitest';
import { listReturnOf, returnTarget, withListReturn, withoutListReturn } from './list-return';

describe('一覧に戻ったときのフォーカスの手掛かり', () => {
  it('履歴の項目に残した手掛かりを読み戻せ、ほかの state（Next.js のもの）はそのまま残る', () => {
    const state = withListReturn({ __NA: true, tree: [1] }, { row: 3, href: '/notes/a' });
    expect(state).toMatchObject({ __NA: true, tree: [1] });
    expect(listReturnOf(state)).toEqual({ row: 3, href: '/notes/a' });
    expect(listReturnOf(withListReturn(null, { row: 0, href: '/notes/b' }))).toEqual({
      row: 0,
      href: '/notes/b',
    });
  });

  it('行の外のリンク（続きへのリンクなど）は、行の位置を null にして残す', () => {
    const mark = { row: null, href: '/bookmarks?cursor=2' };
    expect(listReturnOf(withListReturn(null, mark))).toEqual(mark);
  });

  it('戻したら手掛かりを消す（そのあとほかのリンクで離れて戻ったときに、古い行へ動かさない）。Next.js の state は残す', () => {
    const state = withoutListReturn(withListReturn({ __NA: true }, { row: 3, href: '/notes/a' }));
    expect(listReturnOf(state)).toBeNull();
    expect(state).toEqual({ __NA: true });
    expect(withoutListReturn(null)).toEqual({});
  });

  it('リンクで開き直した一覧（手掛かりのない履歴の項目）や、形の違う手掛かりは読まない', () => {
    expect(listReturnOf(null)).toBeNull();
    expect(listReturnOf({ __NA: true })).toBeNull();
    expect(listReturnOf({ knowledgeListReturn: { row: '3', href: '/notes/a' } })).toBeNull();
    expect(listReturnOf({ knowledgeListReturn: { row: 1.5, href: '/notes/a' } })).toBeNull();
    expect(listReturnOf({ knowledgeListReturn: { row: 1 } })).toBeNull();
  });

  it('押したリンクが同じ行にあれば、そのリンクに戻す（題でなく書いた人やタグを押していても）', () => {
    const rows = [
      ['/notes/a', '/users/bob', '/tags/x'],
      ['/notes/b', '/users/bob', '/tags/x'],
    ];
    expect(returnTarget(rows, { row: 1, href: '/notes/b' })).toEqual({ row: 1, link: 0 });
    expect(returnTarget(rows, { row: 1, href: '/users/bob' })).toEqual({ row: 1, link: 1 });
    expect(returnTarget(rows, { row: 0, href: '/tags/x' })).toEqual({ row: 0, link: 2 });
  });

  it('取り直した一覧で行がずれていれば、同じ行き先のリンクのある行のうち、元の位置にいちばん近い行に戻す', () => {
    const rows = [['/notes/new'], ['/notes/a'], ['/notes/b']];
    expect(returnTarget(rows, { row: 0, href: '/notes/a' })).toEqual({ row: 1, link: 0 });
    // フィードは同じノートが何度か並ぶ（版の違う項目）ので、元の位置で見分ける
    const feed = [['/notes/a'], ['/notes/b'], ['/notes/a'], ['/notes/c'], ['/notes/a']];
    expect(returnTarget(feed, { row: 2, href: '/notes/a' })).toEqual({ row: 2, link: 0 });
    expect(returnTarget(feed, { row: 3, href: '/notes/a' })).toEqual({ row: 2, link: 0 });
    expect(returnTarget(feed, { row: 9, href: '/notes/a' })).toEqual({ row: 4, link: 0 });
  });

  it('押したリンクがどの行にもなければ（読めなくなって一覧から外れた）、どこにも戻さない', () => {
    expect(returnTarget([['/notes/b']], { row: 0, href: '/notes/a' })).toBeNull();
    expect(returnTarget([], { row: 0, href: '/notes/a' })).toBeNull();
  });
});
