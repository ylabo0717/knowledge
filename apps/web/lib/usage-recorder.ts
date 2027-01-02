import type { usageEvent } from '@knowledge/contract';
import type { InferSchemaInput } from '@orpc/contract';
import { browserApi } from './api';
import {
  arrivalEntrance,
  leavesHeaderSearch,
  type NoteLinkClick,
  noteLinkClick,
  searchMemory,
  type UsageEntrance,
} from './usage';

/**
 * 利用の記録を API へ送る、ブラウザーのタブごとの状態。記録できなくても使うのには困らないので、失敗は知らせない
 */

export type UsageEvent = InferSchemaInput<typeof usageEvent>;

export const newUsageId = () => crypto.randomUUID();

/** 押したリンクでこのページを離れることも多いので、離れても送り切る（keepalive） */
export function sendUsage(event: UsageEvent, onFail: () => void = () => {}): void {
  browserApi.recordUsage(event, { context: { keepalive: true } }).catch(onFail);
}

/** このタブで最初に読み込んだページのパス。document.referrer は、このページに来る前の画面を指す */
let landing: string | null = typeof window === 'undefined' ? null : window.location.pathname;
/** 最後に押した記事へのリンク。開いた記事の画面が受け取る */
let clicked: NoteLinkClick | null = null;
/** 検索のページがいま出している結果の、検索の ID */
let shownSearch: string | null = null;
const searches = searchMemory(newUsageId);
/** ヘッダーの検索がいま出している記事の候補。打つたびには送らず、候補を開いたか、閉じたときに 1 回送る。id は送った検索の ID */
let headerSearch: { q: string; results: number; id: string | null } | null = null;

/** 記事へのリンクを押したことを覚え、検索の結果なら開いたことを送る。inThisTab でなければ、新しいタブの画面が referrer から入口を決める */
export function noteLinkPressed(target: Element, inThisTab: boolean): void {
  const click = noteLinkClick(target, new URL(window.location.href));
  if (click?.rank === undefined && leavesHeaderSearch(target)) headerSearch = null;
  if (click === null) return;
  if (inThisTab) clicked = click;
  if (click.rank === undefined) return;
  const searchId = click.from === 'header_search' ? sendHeaderSearch() : shownSearch;
  if (searchId === null) return;
  const { noteId, rank } = click;
  sendUsage({ id: newUsageId(), kind: 'search_open', searchId, noteId, rank });
}

/** ヘッダーの検索が記事の候補を出した（results は件数）。候補がなくなったら null */
export function headerSearchShown(shown: { q: string; results: number } | null): void {
  headerSearch = shown && { ...shown, id: null };
}

/** ヘッダーの検索を閉じた。候補を開かずに閉じたなら、検索しただけとして送る */
export function headerSearchClosed(): void {
  sendHeaderSearch();
  headerSearch = null;
}

/** いまの候補の検索の ID を返す。まだ送っていなければ送る（候補を続けて新しいタブで開いても、検索は 1 回） */
function sendHeaderSearch(): string | null {
  if (headerSearch === null) return null;
  const { q, results } = headerSearch;
  if (headerSearch.id === null) {
    headerSearch.id = newUsageId();
    sendUsage({ id: headerSearch.id, kind: 'search', place: 'header', q, results });
  }
  return headerSearch.id;
}

/** いま開いた記事（path）の入口。1 回の移動の手掛かりは 1 回だけ使う */
export function takeEntrance(path: string): UsageEntrance {
  const click = clicked;
  const landed = landing;
  clicked = null;
  landing = null;
  if (click?.path === path) return click.from;
  if (landed === path) return arrivalEntrance(document.referrer, window.location.origin);
  return 'other_page';
}

/** 検索のページが結果を出した。続きのページは同じ検索の続きなので、results を null にして渡す */
export function searchShown(key: string, q: string, results: number | null): void {
  const search = searches(key, Date.now(), results !== null);
  shownSearch = search?.id ?? null;
  if (search?.fresh && results !== null) {
    sendUsage({ id: search.id, kind: 'search', q, place: 'page', results });
  }
}
