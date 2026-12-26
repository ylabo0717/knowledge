import { markdown } from '@codemirror/lang-markdown';
import {
  EditorSelection,
  EditorState,
  type Extension,
  type SelectionRange,
  type StateCommand,
  type Transaction,
} from '@codemirror/state';
import { GFM } from '@lezer/markdown';
import { expect } from 'vitest';
import { parsed } from './parsed-state';

/**
 * 選択を「«」「»」で書いた文書の状態を作る。「«»」はカーソル（空の選択）。
 * エディターと同じく、Markdown を GFM で読む。構文は最後まで読んでおく
 */
export function stateOf(input: string, extensions: Extension = []): EditorState {
  const ranges: SelectionRange[] = [];
  let doc = '';
  let anchor = 0;
  for (const char of input) {
    if (char === '«') anchor = doc.length;
    else if (char === '»') ranges.push(EditorSelection.range(anchor, doc.length));
    else doc += char;
  }
  return parsed(
    EditorState.create({
      doc,
      selection: EditorSelection.create(ranges.length > 0 ? ranges : [EditorSelection.cursor(0)]),
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        markdown({ extensions: GFM }),
        extensions,
      ],
    }),
  );
}

/** 構文をまだ読んでいない、長い本文の末尾に続けた状態。長いノートを開いてすぐ末尾へ移ったときと同じになる */
export function unreadStateOf(input: string, extensions: Extension = []): EditorState {
  const { doc, selection } = stateOf(`${'段落の文。\n\n'.repeat(50_000)}${input}`);
  return EditorState.create({
    doc,
    selection,
    extensions: [markdown({ extensions: GFM }), extensions],
  });
}

/** 状態の文書と選択を、stateOf と同じ書き方で返す */
export function show(state: EditorState): string {
  let output = state.doc.toString();
  for (const range of [...state.selection.ranges].reverse()) {
    output = `${output.slice(0, range.from)}«${output.slice(range.from, range.to)}»${output.slice(range.to)}`;
  }
  return output;
}

/** コマンドを実行した後の状態。コマンドは変更を送ったうえで true を返すこと */
export function apply(command: StateCommand, state: EditorState): EditorState {
  let dispatched: Transaction | undefined;
  expect(command({ state, dispatch: (tr) => (dispatched = tr) })).toBe(true);
  if (dispatched === undefined) throw new Error('コマンドが変更を送らなかった');
  return dispatched.state;
}
