import { COMMENT_QUOTE_LIMITS } from '@knowledge/contract';
import type { CommentQuote, passageIn } from './body-quote';

/** 読者が直したい、本文から選んだ 1 か所の文 */
export type SuggestedPassage = Pick<CommentQuote, 'exact' | 'prefix' | 'suffix'>;

/**
 * 選んだ文（lib/body-quote.ts の passageIn）に修正を提案できるなら、送る形にする。できるのは、1 つの段落かリストの項目の、装飾やリンクのない文だけ
 * （API の ORIGINAL_NOT_PLAIN）。画面で分かるものは、書いたあとで断られないよう、初めからボタンを出さない
 */
export function suggestedPassage(
  passage: NonNullable<ReturnType<typeof passageIn>>,
): SuggestedPassage | null {
  const {
    quote: { exact, prefix, suffix },
    ranges,
  } = passage;
  const node = ranges[0]?.startContainer;
  if (ranges.length !== 1 || !(node instanceof Text) || exact.includes('\n')) return null;
  if (!node.parentElement?.matches('p, li') || node.parentElement.closest('[data-footnotes]')) {
    return null;
  }
  return { exact, prefix: atEdge(prefix), suffix: atEdge(suffix) };
}

/** 本文の端まで届いて、空白しか残らない前後の文字は、端（空）として送る。API は、本文の前後の空白を文字に数えない */
const atEdge = (text: string) =>
  text.length < COMMENT_QUOTE_LIMITS.context && text.trim() === '' ? '' : text;
