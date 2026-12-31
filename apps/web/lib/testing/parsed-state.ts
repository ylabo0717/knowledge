import { ensureSyntaxTree, forceParsing } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * 文書の最後まで構文を読んだ状態を返す。作った直後の状態は、文書の初めの 3,000 文字までを読んだ構文木しか持たない。
 * ensureSyntaxTree は読み進めるが、読み進めた木は次の状態（変更のない更新）から syntaxTree で読める
 */
export function parsed(state: EditorState): EditorState {
  if (ensureSyntaxTree(state, state.doc.length, Number.POSITIVE_INFINITY) === null) {
    throw new Error('構文を読む言語がない');
  }
  return state.update({}).state;
}

/**
 * 画面に出したエディターで、いまの本文の最後まで構文を読み、構文から決まる表示に反映する。
 * 開いたときに読むのは初めの 3,000 文字までなので、それより長い本文で、
 * 構文で動きが決まるキーを押す前と、構文から決まる表示を確かめる前に呼ぶ。短い本文は、エディターが自分で最後まで読む（vitest.setup.ts）
 */
export function parseView(view: EditorView): void {
  if (!forceParsing(view, view.state.doc.length, Number.POSITIVE_INFINITY)) {
    throw new Error('構文を読む言語がない');
  }
}
