import type { BodyRange } from '../domain/markup.js';
import type { Viewer } from '../domain/note.js';
import { withLf } from '../domain/review.js';
import {
  hasDirectionMarks,
  isSuggestedText,
  type ParsedBody,
  type RemarkSuggestion,
  replacesTextOnly,
  type Suggestion,
  type TextSuggestion,
  targetOf,
  withReplacement,
} from '../domain/suggestion.js';
import type { MarkdownRenderer, NoteRepository, SuggestionRepository } from '../ports/index.js';

/** 修正提案を預かる 2 つの入り口（1 件ずつの登録と、編集画面から頼んだレビューの結果）が、同じ決まりで使うもの */

interface ParsingDeps {
  markdown: Pick<MarkdownRenderer, 'textBlocks'>;
}

/** 本文の段落と、画面に出る文字。変換しきれなければ null */
export async function parse(
  { markdown }: ParsingDeps,
  { userId }: Viewer,
  body: string,
): Promise<ParsedBody | null> {
  const text = await markdown.textBlocks(body, userId);
  return text && { body, ...text };
}

/** 入れる文が、文字のまま画面に出ないか、ほかの所の見え方を変える */
export type ReplacementRefusal = 'replacement_not_plain' | 'too_complex';

/** at にある文だけを替えた本文。文字だけの置き換えにならなければ、理由を返す */
export async function replaced(
  deps: ParsingDeps,
  viewer: Viewer,
  before: ParsedBody,
  at: number,
  content: TextSuggestion,
): Promise<{ kind: 'replaced'; body: string } | { kind: ReplacementRefusal }> {
  const after = await parse(deps, viewer, withReplacement(before.body, at, content));
  if (after === null) return { kind: 'too_complex' };
  return replacesTextOnly(before, after, at, content)
    ? { kind: 'replaced', body: after.body }
    : { kind: 'replacement_not_plain' };
}

/**
 * 読むだけの指摘としての形。指している文が原稿にないもの（AI の思い違いや、頼んだ範囲の外の文）と、
 * 入れる文に文字の向きを変える文字があるものは null
 */
export function remarkOf(
  manuscript: string,
  { original, replacement }: Pick<RemarkSuggestion, 'original' | 'replacement'>,
): RemarkSuggestion | null {
  // 空白だけの文は、どこを指しているか分からない
  const quote = original?.trim() ? withLf(original) : null;
  const rewritten = replacement === null ? null : withLf(replacement);
  if (quote !== null && !manuscript.includes(quote)) return null;
  if (rewritten !== null && hasDirectionMarks(rewritten)) return null;
  // 指している文と同じ文や、指す文のない空の文は、書き直した文にならない
  const proposes = rewritten !== quote && !(quote === null && rewritten === '');
  return { kind: 'remark', original: quote, replacement: proposes ? rewritten : null };
}

/**
 * 指摘のうち、いまの修正提案（createSuggestion）と同じ決まりで 1 か所を替えられるもの。原稿の中に同じ文が 2 つあれば、どちらのことか推測しない
 */
export async function textOf(
  deps: ParsingDeps,
  viewer: Viewer,
  parsed: ParsedBody,
  { start, end }: BodyRange,
  { original, replacement }: RemarkSuggestion,
): Promise<TextSuggestion | null> {
  if (original === null || replacement === null) return null;
  if (!isSuggestedText(original) || !isSuggestedText(replacement)) return null;
  const inside = parsed.body.slice(start, end);
  if (inside.includes(original, inside.indexOf(original) + 1)) return null;
  const found = targetOf(parsed, { start, end }, original);
  if (typeof found === 'string') return null;
  const content: TextSuggestion = { kind: 'text', target: found.target, original, replacement };
  const next = await replaced(deps, viewer, parsed, found.at, content);
  return next.kind === 'replaced' ? content : null;
}

export const relationsIn = (suggestions: readonly Suggestion[]) =>
  suggestions.flatMap(({ content }) => (content.kind === 'relation' ? [content.relation] : []));

/**
 * 開いている案のうち、上限に数える数を答える関数。viewer が読めないノートとの関係の案は、見えず、取り下げられないので、上限を埋めないように除く。
 * 数ではなく関数を返すのは、ノートをロックするまでに案が閉じられても、残っている案だけを数えるため
 */
export async function openCounter(
  deps: {
    notes: Pick<NoteRepository, 'findSummaries'>;
    suggestions: Pick<SuggestionRepository, 'listOpen'>;
  },
  viewer: Viewer,
  noteId: string,
): Promise<(open: readonly Suggestion[]) => number> {
  const hidden = new Set(
    relationsIn(await deps.suggestions.listOpen(noteId, null)).map(({ target }) => target.noteId),
  );
  if (hidden.size > 0) {
    for (const { id } of await deps.notes.findSummaries([...hidden], viewer.userId)) {
      hidden.delete(id);
    }
  }
  return (open) =>
    open.filter(
      ({ content }) => content.kind !== 'relation' || !hidden.has(content.relation.target.noteId),
    ).length;
}
