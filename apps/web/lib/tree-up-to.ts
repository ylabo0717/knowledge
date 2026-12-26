import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';

/**
 * 本文の先頭から to まで読み終えた構文木。状態が持つ構文木（syntaxTree）は、長い本文では途中までのことがあり、先へ移った直後の操作が
 * 表やコードを見落とす。人がキーを押した・貼ったなどの 1 回の操作で使い、表示のたびに動く処理では使わない（時間で区切らずに読むため）
 */
export const treeUpTo = (state: EditorState, to: number) =>
  ensureSyntaxTree(state, to, Number.POSITIVE_INFINITY) ?? syntaxTree(state);
