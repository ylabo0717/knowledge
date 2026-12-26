import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { ViewUpdate } from '@codemirror/view';

/**
 * エディターの構文木を読む口。エディターは本文を時間で区切って読むので、長い本文では構文木が途中までしかなく、
 * 続きにある表やコードを黙って見落とす。どこまで読んだ木が要るかを、使う所が必ず選ぶ（ほかのファイルが @codemirror/language から直に
 * 読むと pnpm lint が落とす）
 */

export type SyntaxTree = ReturnType<typeof syntaxTree>;
export type SyntaxNode = SyntaxTree['topNode'];

/**
 * 本文の先頭から to まで読み終えた構文木。人がキーを押した・貼った・ボタンを押したなどの 1 回の操作で使う。
 * 時間で区切らずに読むので、表示のたびに動く処理では使わない
 */
export const treeUpTo = (state: EditorState, to: number): SyntaxTree =>
  ensureSyntaxTree(state, to, Number.POSITIVE_INFINITY) ?? syntaxTree(state);

/** いままでに読めた所までの構文木。表示のたびに動く処理で使い、続きが読めたら（treeGrew）作り直す */
export const treeSoFar = (state: EditorState): SyntaxTree => syntaxTree(state);

/** to まで短い時間で読めたときだけの構文木。読めなければ null。表示のたびに動く処理で使い、続きが読めたら（treeGrew）作り直す */
export const treeIfReady = (state: EditorState, to: number): SyntaxTree | null =>
  ensureSyntaxTree(state, to);

/** 構文木が変わったか。本文が同じでも、解析の続きが後から終わると変わる */
export const treeGrew = ({ startState, state }: ViewUpdate): boolean =>
  syntaxTree(startState) !== syntaxTree(state);
