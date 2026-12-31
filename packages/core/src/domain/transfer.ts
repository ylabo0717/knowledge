import type { TransferPreview } from '../ports/index.js';

/** 引き継ぐ対象から選ぶ。実行するときはロックした対象から、依頼を確かめるときはいまの対象から選ぶ。指定の重複や対象外が 1 件でもあれば、残りだけを移さずに断る */
function selected<T, K>(rows: T[], keys: K[], key: (row: T) => K, total: number) {
  const wanted = new Set(keys);
  if (rows.length !== total || wanted.size !== keys.length) return null;
  const chosen = rows.filter((row) => wanted.has(key(row)));
  return chosen.length === keys.length ? chosen : null;
}

export function selectedNotes<T extends { number: number }>(rows: T[], expected?: TransferPreview) {
  const selection = expected?.selection;
  if (!selection) return rows;
  if (!selection.noteNumbers.length && !selection.bookIds.length) return null;
  return selected(rows, selection.noteNumbers, (row) => row.number, selection.totalNotes);
}

export function selectedBooks<T extends { id: string }>(rows: T[], expected: TransferPreview) {
  const selection = expected.selection;
  return selection
    ? selected(rows, selection.bookIds, (row) => row.id, selection.totalBooks)
    : rows;
}
