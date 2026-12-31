import type { usageEntrance } from '@knowledge/contract';
import type { InferSchemaOutput } from '@orpc/contract';
import { homePosition } from './home-lists';

/**
 * 利用の記録で、画面が決めること。記事を開いた入口と、同じ検索かどうかを決める。
 * 副作用は持たない。API へ送るのは usage-recorder.ts
 */

export type UsageEntrance = InferSchemaOutput<typeof usageEntrance>;

/** 置いた場所の入口を、画面のパスより優先して伝える印（data-usage-from）。ヘッダーの検索と通知のベルに付ける */
export const usageFrom = (from: UsageEntrance) => ({ 'data-usage-from': from });

/** 検索の結果の 1 件に付ける印（data-usage-rank）。先頭のページで上から何番目かで、続きのページなら null */
export const usageRank = (rank: number | null) => ({ 'data-usage-rank': rank ?? '' });

/** その画面にあるリンクから記事を開いたときの入口 */
export function entranceOf(page: URL): UsageEntrance {
  const [, first] = page.pathname.split('/');
  switch (first) {
    case '':
      return homePosition(Object.fromEntries(page.searchParams)).list;
    case 'search':
      return 'search';
    case 'tags':
      return 'tag';
    case 'users':
      return 'user';
    case 'notes':
      return 'note';
    case 'bookmarks':
      return 'bookmarks';
    case 'notifications':
      return 'notifications';
    case 'me':
      return 'mine';
    // メールのリンクなどから来て、ログインしてから戻ってきた
    case 'login':
    case 'welcome':
      return 'outside';
    default:
      return 'other_page';
  }
}

/** 新しく読み込んだページの入口。referrer（document.referrer）がこのサービスの画面でなければ、メールやほかのサイトのリンク */
export function arrivalEntrance(referrer: string, origin: string): UsageEntrance {
  if (!URL.canParse(referrer)) return 'outside';
  const from = new URL(referrer);
  return from.origin === origin ? entranceOf(from) : 'outside';
}

/** 記事を読む画面へのリンクを押したこと */
export interface NoteLinkClick {
  /** 記事のパス（/notes/{id}） */
  path: string;
  noteId: string;
  from: UsageEntrance;
  /** 検索の結果なら、上から何番目か（続きのページなら null）。結果でなければ undefined */
  rank: number | null | undefined;
}

/** 押した要素が記事を読む画面へのリンクなら、その記事と入口。page はいまの画面。同じ記事の中の移動や、ほかのリンクは null */
export function noteLinkClick(target: Element, page: URL): NoteLinkClick | null {
  const link = target.closest<HTMLAnchorElement>('a[href]');
  if (link === null) return null;
  const to = new URL(link.href, page);
  const noteId = /^\/notes\/([^/]+)$/.exec(to.pathname)?.[1];
  if (to.origin !== page.origin || noteId === undefined || noteId === 'new') return null;
  if (to.pathname === page.pathname) return null;
  const marked = link.closest<HTMLElement>('[data-usage-from]')?.dataset.usageFrom;
  const rank = link.closest<HTMLElement>('[data-usage-rank]')?.dataset.usageRank;
  return {
    path: to.pathname,
    noteId,
    from: (marked as UsageEntrance | undefined) ?? entranceOf(page),
    rank: rank === undefined ? undefined : rank === '' ? null : Number(rank),
  };
}

/**
 * ヘッダーの検索から、記事の候補を開かずに用を済ませたか（本・タグ・人・自分の下書きを開いた、検索のページで探し直した）。
 * 「書く」は、探した記事がなかったので書くのだから、済ませたことにしない
 */
export function leavesHeaderSearch(target: Element): boolean {
  const link = target.closest<HTMLAnchorElement>('a[href]');
  if (link === null || new URL(link.href, 'http://localhost').pathname === '/notes/new')
    return false;
  return link.closest<HTMLElement>('[data-usage-from]')?.dataset.usageFrom === 'header_search';
}

/** 同じ条件の検索の結果を出し直しても、探し直したと数えない時間 */
export const SAME_SEARCH_MS = 30 * 60 * 1000;

/**
 * 検索の結果のページを出したときに、新しい検索かを決める。記事を読んで戻ったときなど、同じ条件（key）の結果を
 * SAME_SEARCH_MS のうちに出し直したときは、前の検索の ID を使い回して fresh を false にする。
 * 続きのページ（first が false）は、先頭のページの検索の続きとする。先頭のページを出していなければ null
 */
export function searchMemory(newId: () => string) {
  const seen = new Map<string, { id: string; at: number }>();
  return (key: string, now: number, first: boolean): { id: string; fresh: boolean } | null => {
    const last = seen.get(key);
    if (!first && last === undefined) return null;
    const fresh = last === undefined || (first && now - last.at >= SAME_SEARCH_MS);
    const id = fresh ? newId() : last.id;
    seen.set(key, { id, at: now });
    return { id, fresh };
  };
}
