import type { TextMatch } from '@knowledge/contract';
import type { DraftItem } from './api';
import type { NoteWords, SearchQuery } from './note-display';
import { besideNotes, type TextSearch } from './text-search';

/** 自分の下書きの一覧（ヘッダーのメニューの「最近の下書き」、検索の結果など）での下書きの見せ方 */

/**
 * 下書きの見出し。題があれば題、なければ API が付けた仮見出し、それもなければ「無題」。
 * untitled は題がないこと（仮見出しは本人だけに見せる仮のものなので、題とは見分けて出す）
 */
export function draftHeading(
  draft: Pick<DraftItem, 'title' | 'provisionalTitle'>,
  { displayTitle }: Pick<NoteWords, 'displayTitle'>,
): { text: string; untitled: boolean } {
  const untitled = draft.title.trim() === '';
  return {
    text: untitled ? (draft.provisionalTitle ?? displayTitle(draft.title)) : draft.title,
    untitled,
  };
}

/** 検索の結果に添える下書き。公開した版でも一致して記事（listed）に並んでいるノートは、同じノートを 2 回並べないよう除く */
export function draftsNotListed(
  drafts: DraftItem[],
  listed: readonly { id: string }[],
): DraftItem[] {
  const ids = new Set(listed.map((note) => note.id));
  return drafts.filter((draft) => !ids.has(draft.id));
}

/** 一度に読む、リンクしている下書きの数（GET /me/drafts の上限） */
const LINKING_DRAFTS = 100;

/**
 * ノート id へリンクしている自分の下書きを、更新の新しい順に返す。[[ の補完が入れるリンク [題](/notes/{ID}) と、ノートの URL を探す。
 * 自分自身へのリンクは除く。抜粋は URL のまわりの記法になって読めないので外す
 */
export async function draftsLinkingTo(
  id: string,
  find: (query: { q: string; match: TextMatch; limit: number }) => Promise<{
    drafts: DraftItem[];
  }>,
): Promise<DraftItem[]> {
  const { drafts } = await find({ q: `/notes/${id}`, match: 'literal', limit: LINKING_DRAFTS });
  return drafts.filter((draft) => draft.id !== id).map((draft) => ({ ...draft, excerpt: null }));
}

/**
 * 「このノートへのリンク」（backlinks）の下に出す、リンクしている下書き。並んだノートは重ねない。
 * backlinks が null（読み込めなかった）なら、読み直したときに並びうる公開したことのあるノートを除く
 */
export function draftsBesideBacklinks(
  drafts: DraftItem[],
  backlinks: readonly { id: string }[] | null,
): DraftItem[] {
  return backlinks === null
    ? drafts.filter((draft) => draft.publishedRevision === null)
    : draftsNotListed(drafts, backlinks);
}

/**
 * 検索結果の最初のページに出す下書き。drafts は一致した下書きの先頭で、more はその続きがあるか。記事に並んだものを除いて何も残らなくても、
 * 続きがあれば、そちらへ行けるよう空の一覧で返す。出すものがなければ null
 */
export function draftsBesideResults(
  { drafts, more }: { drafts: DraftItem[]; more: boolean },
  results: readonly { id: string }[],
): { items: DraftItem[]; more: boolean } | null {
  const items = draftsNotListed(drafts, results);
  return items.length > 0 || more ? { items, more } : null;
}

/** 検索の結果のページで、自分の下書きも一緒に探す条件（besideNotes）。ほかの人で絞っているか、AI 生成のノートを除いていれば探さない（下書きにも AI 生成の印があるが、下書きの検索ではそれで絞れない） */
export function draftSearchOf(query: SearchQuery, myHandle: string): TextSearch | null {
  if (query.aiGenerated || (query.author && query.author !== myHandle)) return null;
  return besideNotes(query);
}

/** まだ公開していない下書きか、公開したあとの変更か（NoteWords の文言の名前） */
export function draftStateLabel(
  draft: Pick<DraftItem, 'publishedRevision'>,
): 'unpublished' | 'unpublishedChanges' {
  return draft.publishedRevision === null ? 'unpublished' : 'unpublishedChanges';
}
