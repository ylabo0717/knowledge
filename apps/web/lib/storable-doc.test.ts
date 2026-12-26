import { EditorState, type TransactionSpec } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { storableDoc } from './storable-doc';

const high = '\ud83d';
const low = '\ude00';

/** doc の本文に変更を入れたあとの状態 */
const after = (doc: string, spec: TransactionSpec) =>
  EditorState.create({ doc, extensions: storableDoc }).update(spec).state;

describe('本文に入れる文字（storableDoc）', () => {
  it.each([
    ['NUL', 'a\0b\0', 'ab'],
    ['絵文字の前半だけ', `a${high}b`, 'ab'],
    ['絵文字の後半だけ', `a${low}b`, 'ab'],
    ['行をまたぐ文字', `a\0\n${high}\nb`, 'a\n\nb'],
  ])('%sを貼ると、保存できない文字だけを取り除いて入れる', (_name, pasted, inserted) => {
    const state = after('前後', {
      changes: { from: 1, insert: pasted },
      selection: { anchor: 1 + pasted.length },
      userEvent: 'input.paste',
    });
    expect(state.doc.toString()).toBe(`前${inserted}後`);
    expect(state.selection.main.head).toBe(1 + inserted.length);
  });

  it('いくつもの場所に一度に入れても、それぞれから取り除く', () => {
    const changes = [
      { from: 0, insert: 'x\0' },
      { from: 2, insert: `\0${high}y` },
    ];
    expect(after('ab', { changes }).doc.toString()).toBe('xaby');
  });

  it('絵文字と、ペアの半分だけを入れ替えて別の絵文字にする変更は、そのまま入れる', () => {
    expect(after('ab', { changes: { from: 1, insert: '😀' } }).doc.toString()).toBe('a😀b');
    // 😀（ud83d ude00）の後半だけを替えて 😁（ud83d ude01）にする
    expect(after('😀', { changes: { from: 1, to: 2, insert: '\ude01' } }).doc.toString()).toBe(
      '😁',
    );
  });

  it('絵文字の半分だけを消す変更では、残る半分も消す', () => {
    expect(after('a😀b', { changes: { from: 2, to: 3 } }).doc.toString()).toBe('ab');
    expect(after('a😀b', { changes: { from: 1, to: 2 } }).doc.toString()).toBe('ab');
  });
});
