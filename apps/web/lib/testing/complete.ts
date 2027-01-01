import {
  CompletionContext,
  type CompletionResult,
  type CompletionSource,
  insertCompletionText,
} from '@codemirror/autocomplete';
import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { expect } from 'vitest';
import { noteSyntax } from '../markdown-syntax';
import { parsed } from './parsed-state';

interface Completed {
  result: CompletionResult;
  /** 候補の名前と、添えた説明 */
  options: [string, string | undefined][];
  /** label の候補（detail を渡せば、それを添えた候補）を選んだあとの文書。カーソルを「«»」で書く */
  pick(label: string, detail?: string): string;
}

/** 画面で文字を打ったときと同じく、受け持つものがなければ、そのまま入れる */
export function typeInto(view: EditorView, text: string) {
  const { from, to } = view.state.selection.main;
  const insert = () =>
    view.state.update(view.state.replaceSelection(text), { userEvent: 'input.type' });
  const taken = view.state
    .facet(EditorView.inputHandler)
    .some((handle) => handle(view, from, to, text, insert));
  if (!taken) view.dispatch(insert());
}

/** state のカーソルの位置で、打ち込んだときと同じく補完を求める */
export const optionsAt = (source: CompletionSource, state: EditorState) =>
  source(new CompletionContext(state, state.selection.main.head, false));

/**
 * 補完のテストの道具。カーソルを「«»」で書いた文書で、打ち込んだときと同じく補完を求める。
 * どの補完も出なければ null。補完が 2 つ同時に出ることはない。read に何もしない関数を渡すと、構文をまだ読んでいない状態で求める
 */
export async function complete(
  sources: CompletionSource[],
  input: string,
  read: (state: EditorState) => EditorState = parsed,
): Promise<Completed | null> {
  const pos = input.indexOf('«»');
  const doc = input.replace('«»', '');
  const state = read(
    EditorState.create({
      doc,
      selection: { anchor: pos },
      // エディターと同じく、Markdown を GFM で読む
      extensions: [markdown({ extensions: noteSyntax })],
    }),
  );
  const results = (await Promise.all(sources.map((source) => optionsAt(source, state)))).filter(
    (r) => r !== null,
  );
  expect(results.length).toBeLessThanOrEqual(1);
  const result = results[0];
  if (result === undefined) return null;
  return {
    result,
    options: result.options.map((o) => [o.label, o.detail]),
    pick(label, detail) {
      const option = result.options.find(
        (o) => o.label === label && (detail === undefined || o.detail === detail),
      );
      if (option === undefined) throw new Error(`候補に「${label}」がない`);
      const apply = option.apply ?? option.label;
      if (typeof apply !== 'string') throw new Error('文字列で入れる候補だけを扱う');
      // エディターが候補を選んだときと同じく、補完する範囲を候補の文字に置き換える
      const next = state.update(insertCompletionText(state, apply, result.from, result.to ?? pos));
      const head = next.state.selection.main.head;
      const text = next.state.doc.toString();
      return `${text.slice(0, head)}«»${text.slice(head)}`;
    },
  };
}
