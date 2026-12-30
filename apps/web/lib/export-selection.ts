import { type ownExportInput, ownNoteState } from '@knowledge/contract';
import type { z } from 'zod';
import type { NoteDraft, OwnNote } from './api';

// 続きを読んだときにも同じノートが再び現れる。選んだときのバージョンを黙って置き換えない。
export function changedSelections(
  selected: ReadonlyMap<string, number>,
  page: Pick<OwnNote, 'id' | 'version'>[],
) {
  return page
    .filter((note) => selected.has(note.id) && selected.get(note.id) !== note.version)
    .map((note) => note.id);
}

// 先頭に留めたノートが多いと、更新した原稿も2ページ目以降にある。
export async function rereadSelection<T extends { id: string }>(
  selected: Iterable<string>,
  read: (cursor: string | undefined) => Promise<{ notes: T[]; nextCursor: string | null }>,
) {
  const missing = new Set(selected);
  const notes: T[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await read(cursor);
    for (const note of page.notes) {
      notes.push(note);
      missing.delete(note.id);
    }
    if (!missing.size || page.nextCursor === null)
      return { notes, nextCursor: page.nextCursor, missing: [...missing] };
    cursor = page.nextCursor;
  }
}

export function recheckMarks(
  changed: ReadonlySet<string>,
  selected: ReadonlyMap<string, number>,
  stale: string[],
  missing: string[],
) {
  // 選択を外した原稿も次の再読み込みで探す。再び見つからなければ、同じ解除を二度知らせない。
  const marked = new Set(changed);
  for (const id of missing) {
    if (selected.has(id)) marked.add(id);
    else marked.delete(id);
  }
  for (const id of stale) marked.add(id);
  return marked;
}

export type SelectionPreview = Pick<OwnNote, 'id' | 'version'> & { text?: string | null };

export function resolvePreview(
  current: SelectionPreview | null,
  request: SelectionPreview,
  draft: Pick<NoteDraft, 'id' | 'version' | 'markdown'> | undefined,
) {
  // 同じ行を開き直しても、閉じた確認の応答で置き換えない。
  if (current !== request) return current;
  const text =
    draft?.id === request.id && draft.version === request.version ? draft.markdown : null;
  return { ...request, text };
}

// 仮見出しも本文の一部。見つからなかった原稿には自分で付けた題と ID だけを残す。
export function missingSelections(
  missing: string[],
  selected: ReadonlyMap<string, number>,
  notes: ReadonlyMap<string, Pick<OwnNote, 'title'>>,
) {
  return missing
    .filter((id) => selected.has(id))
    .map((id) => ({ id, title: notes.get(id)?.title ?? '' }));
}

export type ExportScope = z.infer<typeof ownExportInput>['mode'];

export function downloadFailure(mode: ExportScope, failed: ExportScope | null) {
  if (failed !== mode) return null;
  return mode === 'selected' ? 'selectionFailed' : 'downloadFailed';
}

export const exportStates = ownNoteState.options.filter((value) => value !== 'co_editing');
export function exportFilters(state: string, q: string, tag: string) {
  return {
    state: exportStates.find((value) => value === state) ?? ('all' as const),
    ...(q.trim() && { q: q.trim() }),
    ...(tag.trim() && { tag: tag.trim() }),
  };
}
