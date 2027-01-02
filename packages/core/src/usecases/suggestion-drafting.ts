import type { Viewer } from '../domain/note.js';
import {
  type ParsedBody,
  replacesTextOnly,
  type Suggestion,
  type TextSuggestion,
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
