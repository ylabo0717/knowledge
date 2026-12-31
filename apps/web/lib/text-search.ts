import { type TextMatch, textMatch } from '@knowledge/contract';
import type { SearchQuery } from './note-display';

/**
 * 自分のノートの検索欄と、言葉で絞った本の一覧で探すときの一致のしかた。どちらも、一致がないときに探し直す提案を出さないので、
 * 番号を途中まで入れても見つかるようにする
 */
export const DEFAULT_TEXT_MATCH = 'partial' satisfies TextMatch;

/** 自分の下書きか本か「使い方」を言葉で探す条件（GET /me/drafts・GET /me/notes・GET /books・GET /manual の q と match）。match を省けば DEFAULT_TEXT_MATCH */
export interface TextSearch {
  q?: string | undefined;
  match?: TextMatch | undefined;
}

/** URL の値。空か空白だけか、2 つ以上あれば、ないものとする */
export const paramText = (value: string | string[] | undefined): string | undefined =>
  typeof value === 'string' && value.trim() !== '' ? value : undefined;

/** URL の q と match を読む。match は言葉があって、既定でないときだけ持つ */
export function textSearchParams(
  params: Record<string, string | string[] | undefined>,
): TextSearch {
  const q = paramText(params.q);
  if (q === undefined) return {};
  const match = textMatch.safeParse(params.match).data ?? DEFAULT_TEXT_MATCH;
  return match === DEFAULT_TEXT_MATCH ? { q } : { q, match };
}

/** q と match を URL に付ける。既定なら match は付けない */
export function setTextSearch(params: URLSearchParams, { q, match }: TextSearch): void {
  if (!q) return;
  params.set('q', q);
  if (match !== undefined && match !== DEFAULT_TEXT_MATCH) params.set('match', match);
}

/**
 * 検索の結果のページで、自分の下書きと本と「使い方」も一緒に探す条件。どれにもタグ・期間・ブックマーク・タイトルのみの絞り込みがなく、
 * 絞っているのに絞らないものを混ぜると取り違えるので、そのどれかで絞っていれば探さない（null）。AI 生成のノートを除いていても、本と「使い方」には AI 生成の印がないので、そのまま探す。
 * どれも意味検索の索引に入れないので、おすすめなら、語の照合が同じすべての語で探す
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
  return { q, match: match === 'hybrid' ? 'all' : match };
}

/** 検索の結果のページで、本と「使い方」も一緒に探す条件（besideNotes）。書いた人の絞り込みはノートの書いた人なので、絞っていれば探さない */
export const besideNotesByAnyone = (query: SearchQuery): TextSearch | null =>
  query.author ? null : besideNotes(query);
