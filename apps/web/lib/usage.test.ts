// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  arrivalEntrance,
  entranceOf,
  leavesHeaderSearch,
  noteLinkClick,
  SAME_SEARCH_MS,
  searchMemory,
  usageFrom,
  usageRank,
} from './usage';

const ORIGIN = 'https://knowledge.example.com';
const NOTE = '019b0000-0000-7000-8000-000000000001';

describe('entranceOf', () => {
  it.each([
    ['/', 'updates'],
    ['/?list=unread', 'unread'],
    ['/?list=feed', 'feed'],
    ['/?list=following', 'following'],
    ['/search?q=VPN', 'search'],
    ['/tags/api', 'tag'],
    ['/users/bob', 'user'],
    [`/notes/${NOTE}`, 'note'],
    ['/bookmarks', 'bookmarks'],
    ['/me', 'mine'],
    ['/me/notes', 'mine'],
    ['/login?next=%2Fnotes%2Fx', 'outside'],
    ['/settings', 'other_page'],
  ])('%s の画面にあるリンクは %s', (path, expected) => {
    expect(entranceOf(new URL(path, ORIGIN))).toBe(expected);
  });
});

describe('arrivalEntrance', () => {
  it.each([
    ['検索の結果を新しいタブで開いた', `${ORIGIN}/search?q=VPN`, 'search'],
    ['メールのリンク', '', 'outside'],
    ['社内のほかのサイト', 'https://portal.example.com/', 'outside'],
  ])('%s', (_, referrer, expected) => {
    expect(arrivalEntrance(referrer, ORIGIN)).toBe(expected);
  });
});

describe('noteLinkClick', () => {
  const page = new URL('/search?q=VPN', ORIGIN);
  /** マークアップの #at を押したとき */
  const click = (html: string, at: URL = page) => {
    document.body.innerHTML = html;
    const target = document.querySelector('#at');
    if (target === null) throw new Error('#at がない');
    return noteLinkClick(target, at);
  };
  const attributes = (marks: Record<string, unknown>) =>
    Object.entries(marks)
      .map(([name, value]) => `${name}="${value}"`)
      .join(' ');

  it('記事へのリンクの中を押すと、記事と、いまの画面の入口を返す', () => {
    expect(click(`<a href="${ORIGIN}/notes/${NOTE}?revision=2#x"><b id="at">題</b></a>`)).toEqual({
      path: `/notes/${NOTE}`,
      noteId: NOTE,
      from: 'search',
      rank: undefined,
    });
  });

  it('検索の結果なら何番目かを添え、続きのページなら null にする', () => {
    const link = `<a id="at" href="${ORIGIN}/notes/${NOTE}">題</a>`;
    expect(click(`<li ${attributes(usageRank(3))}>${link}</li>`)?.rank).toBe(3);
    expect(click(`<li ${attributes(usageRank(null))}>${link}</li>`)?.rank).toBeNull();
  });

  it('置いた場所の入口の印があれば、画面より優先する', () => {
    const link = `<a id="at" href="${ORIGIN}/notes/${NOTE}">題</a>`;
    const html = `<section ${attributes(usageFrom('notifications'))}>${link}</section>`;
    expect(click(html)?.from).toBe('notifications');
  });

  it.each([
    ['リンクでない', '<p id="at">文</p>'],
    ['書く画面', `<a id="at" href="${ORIGIN}/notes/${NOTE}/edit">編集する</a>`],
    ['新しいノート', `<a id="at" href="${ORIGIN}/notes/new">書く</a>`],
    ['ほかのサイト', `<a id="at" href="https://example.org/notes/${NOTE}">外</a>`],
  ])('%sなら null', (_, html) => {
    expect(click(html)).toBeNull();
  });

  it('同じ記事の中の見出しへの移動は null', () => {
    const here = new URL(`/notes/${NOTE}`, ORIGIN);
    expect(click(`<a id="at" href="${ORIGIN}/notes/${NOTE}#x">節</a>`, here)).toBeNull();
  });
});

describe('leavesHeaderSearch', () => {
  it.each([
    ['ヘッダーの検索のタグ', 'header_search', '/tags/api', true],
    ['ヘッダーの検索のすべての記事から検索', 'header_search', '/search?q=VPN', true],
    ['ヘッダーの検索の書く', 'header_search', '/notes/new?title=VPN', false],
    ['ほかの場所のリンク', 'notifications', '/tags/api', false],
  ] as const)('%s', (_, from, href, expected) => {
    document.body.innerHTML = '<div><a>候補</a></div>';
    document.querySelector('div')?.setAttribute('data-usage-from', from);
    const link = document.querySelector('a') as HTMLAnchorElement;
    link.href = `${ORIGIN}${href}`;
    expect(leavesHeaderSearch(link)).toBe(expected);
  });
});

describe('searchMemory', () => {
  const memory = () => {
    let n = 0;
    return searchMemory(() => `s-${++n}`);
  };

  it('同じ条件の結果をすぐに出し直しても、前の検索の ID を使い回す', () => {
    const search = memory();
    expect(search('q=VPN', 0, true)).toEqual({ id: 's-1', fresh: true });
    expect(search('q=VPN+Windows', 1, true)).toEqual({ id: 's-2', fresh: true });
    expect(search('q=VPN', 2, true)).toEqual({ id: 's-1', fresh: false });
  });

  it('時間をおいて同じ条件で探したら、新しい検索と数える', () => {
    const search = memory();
    search('q=VPN', 0, true);
    expect(search('q=VPN', SAME_SEARCH_MS, true)).toEqual({ id: 's-2', fresh: true });
  });

  it('続きのページは、時間がたっていても先頭のページの検索の続きとする。先頭のページを出していなければ null', () => {
    const search = memory();
    expect(search('q=VPN', 0, false)).toBeNull();
    search('q=VPN', 0, true);
    expect(search('q=VPN', SAME_SEARCH_MS, false)).toEqual({ id: 's-1', fresh: false });
    // 続きのページを見てから時間がたたずに先頭のページへ戻っても、同じ検索
    expect(search('q=VPN', SAME_SEARCH_MS + 1, true)).toEqual({ id: 's-1', fresh: false });
  });
});
