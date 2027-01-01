import type { DomainEvent, NoteUpdate } from '@knowledge/core';
import type { SuggestionRow } from '../users/memory.js';

/** ノートの更新で下書きに入れる修正提案を applied に閉じる。もう開いていなければ何も変えず false（PostgreSQL の closeApplied と同じ） */
export function closeAppliedRow(
  rows: readonly SuggestionRow[],
  noteId: string,
  { applies, at, version }: Pick<NoteUpdate, 'applies' | 'at' | 'version'>,
  events: DomainEvent[],
): boolean {
  if (applies === undefined) return true;
  const id = applies.suggestionId.toLowerCase();
  const row = rows.find((r) => r.id === id && r.noteId === noteId.toLowerCase());
  if (row?.status !== 'open') return false;
  Object.assign(row, {
    status: 'applied',
    closedBy: applies.by,
    closedAt: at,
    appliedVersion: version,
  } satisfies Partial<SuggestionRow>);
  events.push(changeOf(row));
  return true;
}

/** 修正提案を足したか閉じたイベント */
export const changeOf = ({ id, noteId }: SuggestionRow): DomainEvent => ({
  type: 'suggestion.changed',
  noteId,
  suggestionId: id,
});
