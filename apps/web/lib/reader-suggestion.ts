import { COMMENT_QUOTE_LIMITS } from '@knowledge/contract';
import type { Note } from './api';
import type { CommentQuote, passageIn } from './body-quote';

/** 読者が直したい、本文から選んだ 1 か所の文 */
export type SuggestedPassage = Pick<CommentQuote, 'exact' | 'prefix' | 'suffix'> & {
  /** 選んだ本文に、同じ文がほかにもある */
  repeated: boolean;
};

/** 修正提案を送る先のノートと、書いている人の ID */
export interface SuggestionTarget {
  noteId: string;
  writer: string;
}

/**
 * 読んでいる人（reader）が修正提案を送れるなら、その送り先。自分のノートと、管理者としてだけ読めるノート（いいねも付けられない）には送れない。
 * 非公開のノートで送っても、非公開の間は書き手が反映できないので出さない
 */
export const suggestionTarget = (
  { id, permissions, visibility }: Pick<Note, 'id' | 'permissions' | 'visibility'>,
  reader: { id: string } | null,
): SuggestionTarget | null =>
  reader !== null && !permissions.manage && permissions.like && visibility !== 'private'
    ? { noteId: id, writer: reader.id }
    : null;

/**
 * 選んだ文（lib/body-quote.ts の passageIn）に修正を提案できるなら、送る形にする。できるのは、1 つの段落かリストの項目の、装飾やリンクのない文だけ
 * （API の ORIGINAL_NOT_PLAIN）。画面で分かるものは、書いたあとで断られないよう、初めからボタンを出さない
 */
export function suggestedPassage(
  passage: NonNullable<ReturnType<typeof passageIn>>,
): SuggestedPassage | null {
  const {
    quote: { exact, prefix, suffix, start },
    ranges,
  } = passage;
  const node = ranges[0]?.startContainer;
  if (ranges.length !== 1 || !(node instanceof Text) || exact.includes('\n')) return null;
  if (!node.parentElement?.matches('p, li') || node.parentElement.closest('[data-footnotes]')) {
    return null;
  }
  return { exact, prefix: atEdge(prefix), suffix: atEdge(suffix), repeated: start !== undefined };
}

/** 本文の端まで届いて、空白しか残らない前後の文字は、端（空）として送る。API は、本文の前後の空白を文字に数えない */
const atEdge = (text: string) =>
  text.length < COMMENT_QUOTE_LIMITS.context && text.trim() === '' ? '' : text;
