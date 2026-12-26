import { ensureSyntaxTree, forceParsing } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

/**
 * 文書の最後まで構文を読んだ状態を返す。作った直後の状態は、文書の初めの一部を、時間で区切って読んだ構文木しか持たない。
 * 時間で区切らずに最後まで読むので、テストの結果が機械の速さや混み具合で変わらない。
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
 * エディターも本文が変わるたびに構文を読むが、20 ミリ秒で区切るので、混んだ機械では途中までしか読めないことがある。
 * 構文で動きが決まるキーを押す前と、構文から決まる表示を確かめる前に呼ぶ
 */
export function parseView(view: EditorView): void {
  if (!forceParsing(view, view.state.doc.length, Number.POSITIVE_INFINITY)) {
    throw new Error('構文を読む言語がない');
  }
}
