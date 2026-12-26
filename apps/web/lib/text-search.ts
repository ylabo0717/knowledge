import type { SearchMatch, TextMatch } from '@knowledge/contract';
import type { SearchQuery } from './note-display';

/** 自分の下書きか本か「使い方」を言葉で探す条件（GET /me/drafts・GET /me/notes・GET /books・GET /manual の q と match）。match を省けばすべての語 */
export interface TextSearch {
  q?: string | undefined;
  match?: TextMatch | undefined;
}

/** URL の値。空か空白だけか、2 つ以上あれば、ないものとする */
export const paramText = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

/** URL の q と match を読む。match は言葉があって、既定のすべての語でないときだけ持つ */
export function textSearchParams(
  params: Record<string, string | string[] | undefined>,
): TextSearch {
  const q = paramText(params.q);
  if (q === undefined) return {};
  return params.match === 'literal' ? { q, match: 'literal' } : { q };
}

/** q と match を URL に付ける。既定のすべての語なら match は付けない */
export function setTextSearch(params: URLSearchParams, { q, match }: TextSearch): void {
  if (!q) return;
  params.set('q', q);
  if (match === 'literal') params.set('match', match);
}

/**
 * ノートの検索の一致のしかたを、下書き・本・「使い方」の一致のしかたにする。連続一致でなければ、すべての語にする
 * （どれも意味検索の索引に入れず、すべての語で番号の途中にも一致する）
 */
export const textMatchOf = (match: SearchMatch): TextMatch =>
  match === 'literal' ? 'literal' : 'all';

/**
 * 検索の結果のページで、自分の下書きと本と「使い方」も一緒に探す条件。どれにもタグ・期間・ブックマーク・タイトルのみの絞り込みがなく、
 * 絞っているのに絞らないものを混ぜると取り違えるので、そのどれかで絞っていれば探さない（null）。
 */
export function besideNotes({
  q,
  match,
  tag,
  target,
  period,
  scope,
}: SearchQuery): TextSearch | null {
  if (tag || period || scope === 'bookmarks' || target === 'title') return null;
  return { q, match: textMatchOf(match) };
}

/** 検索の結果のページで、本と「使い方」も一緒に探す条件（besideNotes）。書いた人の絞り込みはノートの書いた人なので、絞っていれば探さない */
export const besideNotesByAnyone = (query: SearchQuery): TextSearch | null =>
  query.author ? null : besideNotes(query);
