import { describe, expect, it } from 'vitest';
import { columnDecorations } from './table-columns';
import { stateOf } from './testing/marked-state';

/** 列にする文字を [ ] で囲んだ本文。width は本文の欄の幅（px） */
function columns(doc: string, width: number, visible = { from: 0, to: doc.length }): string {
  const state = stateOf(doc);
  let output = '';
  let at = 0;
  columnDecorations(state, [visible], width).between(0, doc.length, (from, to) => {
    if (from === to) return;
    output += `${doc.slice(at, from)}[${doc.slice(from, to)}]`;
    at = to;
  });
  return output + doc.slice(at);
}

describe('表の列をそろえる装飾（columnDecorations）', () => {
  it('左の | を含めたセルを列にし、逃がした | では区切らない', () => {
    expect(columns('前\n\n| a | x\\|y |\n| --- | --- |\n| 1 |  |', 600)).toBe(
      '前\n\n[| a ][| x\\|y ]|\n[| --- ][| --- ]|\n[| 1 ][|  ]|',
    );
  });

  it('行の頭に | がなくても、初めの文字から最初の列にする', () => {
    expect(columns('a | b\n--- | ---\n1 | 2', 600)).toBe('[a ][| b]\n[--- ][| ---]\n[1 ][| 2]');
  });

  it('引用の記号とリストの字下げは、それだけで 1 つの列にする', () => {
    expect(columns('> | a |\n> | --- |', 600)).toBe('[> ][| a ]|\n[> ][| --- ]|');
  });

  it('1 列に 96px を残せない幅では、そろえずに書いたまま見せる', () => {
    const doc = '| a | b |\n| --- | --- |';
    expect(columns(doc, 240)).toBe('[| a ][| b ]|\n[| --- ][| --- ]|');
    expect(columns(doc, 239)).toBe(doc);
  });

  it('画面に出ていない行は装飾しない', () => {
    const doc = '| a |\n| --- |\n| 1 |\n| 2 |';
    expect(columns(doc, 600, { from: 0, to: 3 })).toBe('[| a ]|\n| --- |\n| 1 |\n| 2 |');
  });
});
