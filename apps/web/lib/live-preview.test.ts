import { markdown } from '@codemirror/lang-markdown';
import { EditorSelection, EditorState, type SelectionRange } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { hiddenMarkup } from './live-preview';
import { noteSyntax } from './markdown-syntax';
import { parsed } from './testing/parsed-state';

/**
 * 選択を「«」「»」で書いた文書で、ライブプレビューが隠したあとに見える文字を返す。
 * 「«»」はカーソル（空の選択）
 */
function visible(input: string): string {
  const ranges: SelectionRange[] = [];
  let doc = '';
  let anchor = 0;
  for (const char of input) {
    if (char === '«') anchor = doc.length;
    else if (char === '»') ranges.push(EditorSelection.range(anchor, doc.length));
    else doc += char;
  }
  const state = parsed(
    EditorState.create({
      doc,
      selection: EditorSelection.create(ranges.length > 0 ? ranges : [EditorSelection.cursor(0)]),
      extensions: [
        EditorState.allowMultipleSelections.of(true),
        markdown({ extensions: noteSyntax }),
      ],
    }),
  );
  let output = '';
  let at = 0;
  for (const { from, to } of hiddenMarkup(state, 0, state.doc.length)) {
    output += doc.slice(at, from);
    at = to;
  }
  return output + doc.slice(at);
}

describe('ライブプレビューで隠す記法（hiddenMarkup）', () => {
  it('カーソルのない行では、見出し・強調・取り消し線・行の中のコードの記号を隠す', () => {
    expect(
      visible('«»\n# 見出し\n## 小見出し\n**太字** と *斜体* と _下線_ と ~~消し~~ と `コード`'),
    ).toBe('\n見出し\n小見出し\n太字 と 斜体 と 下線 と 消し と コード');
  });

  it('カーソルのある行は記法をそのまま見せる', () => {
    expect(visible('# 見出«»し\n**太字**')).toBe('# 見出し\n太字');
    expect(visible('# 見出し\n**太«»字**')).toBe('見出し\n**太字**');
  });

  it('行の頭や終わりにカーソルがあっても、その行は見せる', () => {
    expect(visible('«»# 見出し')).toBe('# 見出し');
    expect(visible('**太字**«»')).toBe('**太字**');
  });

  it('選んだ範囲にかかる行と、複数のカーソルのある行はすべて見せる', () => {
    expect(visible('# 一\n# «二\n# 三»\n# 四')).toBe('一\n# 二\n# 三\n四');
    expect(visible('# «»一\n# 二\n# «»三')).toBe('# 一\n二\n# 三');
  });

  it('リンクは説明の文字だけを見せる', () => {
    expect(visible('«»\n[説明](https://example.com "題") と [説明2](/notes/x)')).toBe(
      '\n説明 と 説明2',
    );
  });

  it('[[リンク]]・画像・URL の自動リンクは書いたまま見せる', () => {
    expect(visible('«»\n[[ノートの題]] ![図](/files/x/a.png) <https://example.com>')).toBe(
      '\n[[ノートの題]] ![図](/files/x/a.png) <https://example.com>',
    );
  });

  it('[[リンク]] の題の中の記号は、題の文字なので隠さない', () => {
    const titles =
      '[[__init__ の説明]] ![[**重要** 手順]] [[`x` と ~~y~~]] [[第1回 [社内] 勉強会]]';
    expect(visible(`«»\n${titles} と **太字**`)).toBe(`\n${titles} と 太字`);
  });

  it('コードの中の記号と、逃がした記号は隠さない', () => {
    expect(visible('«»\n`**そのまま**`\n```\n# コード\n**x**\n```\n\\*逃がす\\*')).toBe(
      '\n**そのまま**\n```\n# コード\n**x**\n```\n\\*逃がす\\*',
    );
  });

  it('リストや引用の中の強調も隠し、リストと引用の記号は見せる', () => {
    expect(visible('«»\n- **太字**\n> *斜体*')).toBe('\n- 太字\n> 斜体');
  });

  it('入れ子の強調は外側も内側も隠す', () => {
    expect(visible('«»\n***両方*** と **太字の中の *斜体***')).toBe('\n両方 と 太字の中の 斜体');
  });

  it('改行をまたぐリンクは、行ごとに分けて隠し、改行は隠さない', () => {
    expect(visible('«»\n[説明](\nhttps://example.com)\n[説明2](/x\n"題")')).toBe(
      '\n説明\n\n説明2\n',
    );
  });

  it('頼まれた範囲の外は調べない', () => {
    const doc = '# 一\n# 二';
    const state = parsed(
      EditorState.create({
        doc,
        selection: EditorSelection.cursor(doc.length),
        extensions: [markdown({ extensions: noteSyntax })],
      }),
    );
    expect(hiddenMarkup(state, 0, 3)).toEqual([{ from: 0, to: 2 }]);
  });
});
