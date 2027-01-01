import type { TaskMarkChange } from '../ports/index.js';

/** 自分用のチェックの印を、BookmarkRepository.changeTaskMarks の約束どおりに変える。どの保存先もこれを使う */
export function applyTaskMarks(
  keys: readonly string[],
  { add, remove }: TaskMarkChange,
  max: number,
): string[] {
  const dropped = new Set([...remove, ...add]);
  return [...keys.filter((key) => !dropped.has(key)), ...new Set(add)].slice(-max);
}
