import type { TaskMarkChange } from '../ports/index.js';

/**
 * 自分用のチェックの印から remove を外し、add を最後に足す。同じ印が両方にあれば付ける。max を超えたら、先に付けたものから捨てる
 */
export function applyTaskMarks(
  keys: readonly string[],
  { add, remove }: TaskMarkChange,
  max: number,
): string[] {
  const dropped = new Set([...remove, ...add]);
  return [...keys.filter((key) => !dropped.has(key)), ...new Set(add)].slice(-max);
}
