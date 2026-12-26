import { history, undo } from '@codemirror/commands';
import type { StateCommand } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { nextCell, previousCell, rowBelow } from './table-keys';
import { apply, show, stateOf, unreadStateOf } from './testing/marked-state';

const run = (command: StateCommand, input: string) => show(apply(command, stateOf(input)));

/** コマンドがキーを通す（本文も選択も変えない）か */
const passes = (command: StateCommand, input: string) =>
  !command({
    state: stateOf(input),
    dispatch: () => {
      throw new Error('通すはずのキーで変更を送った');
    },
  });

const table = (...rows: string[]) => ['| a | b |', '| --- | --- |', ...rows].join('\n');

describe('nextCell（Tab）', () => {
  it('次のセルの文字の終わりに移り、行の終わりのセルからは次の行に移る', () => {
    expect(run(nextCell, table('| «»1 | 22 |', '| 3 | 4 |'))).toBe(
      table('| 1 | 22«» |', '| 3 | 4 |'),
    );
    expect(run(nextCell, table('| 1 | 2«»2 |', '| 3 | 4 |'))).toBe(
      table('| 1 | 22 |', '| 3«» | 4 |'),
    );
  });

  it('見出しの行の終わりからは、区切りの行を飛ばして移る', () => {
    expect(run(nextCell, '| a | b«» |\n| --- | --- |\n| 1 | 2 |')).toBe(
      '| a | b |\n| --- | --- |\n| 1«» | 2 |',
    );
    expect(run(nextCell, '| a | b |\n| -«»-- | --- |\n| 1 | 2 |')).toBe(
      '| a | b |\n| --- | --- |\n| 1«» | 2 |',
    );
  });

  it('空のセルでは、| の後ろの空白 1 つのあとに置く', () => {
    expect(run(nextCell, table('| 1«» |  |'))).toBe(table('| 1 | «» |'));
    expect(run(nextCell, table('|1«»||'))).toBe(table('|1|«»|'));
  });

  it('最後のセルでは、見出しと同じ数のセルの行を足して最初のセルに移る', () => {
    expect(run(nextCell, table('| 1 | 2«» |'))).toBe(table('| 1 | 2 |', '| «» |  |'));
    expect(run(nextCell, `${table('| 1 | 2«» |')}\n\n後`)).toBe(
      `${table('| 1 | 2 |', '| «» |  |')}\n\n後`,
    );
    expect(run(nextCell, '| a | b«» |\n| --- | --- |')).toBe('| a | b |\n| --- | --- |\n| «» |  |');
  });

  it('逃がした | と、両端に | のない行も、セルの区切りを公開の変換と同じに読む', () => {
    expect(run(nextCell, table('| «»x\\|y | 2 |'))).toBe(table('| x\\|y | 2«» |'));
    expect(run(nextCell, 'a | b\n--- | ---\n1«» | 2')).toBe('a | b\n--- | ---\n1 | 2«»');
  });

  it('セルの中で選んだ文字があっても移る', () => {
    expect(run(nextCell, '| «見出し» | b |\n| --- | --- |')).toBe(
      '| 見出し | b«» |\n| --- | --- |',
    );
  });

  it('引用とリストの中の表では、足す行にも同じ字下げと記号を付ける', () => {
    expect(run(nextCell, '> | a |\n> | --- |\n> | 1«» |')).toBe(
      '> | a |\n> | --- |\n> | 1 |\n> | «» |',
    );
    expect(run(nextCell, '- | a |\n  | --- |\n  | 1«» |')).toBe(
      '- | a |\n  | --- |\n  | 1 |\n  | «» |',
    );
    expect(run(nextCell, '- | a«» |\n  | --- |')).toBe('- | a |\n  | --- |\n  | «» |');
  });

  it('足した行は 1 回の取り消しで戻る', () => {
    const before = table('| 1 | 2«» |');
    expect(show(apply(undo, apply(nextCell, stateOf(before, history()))))).toBe(before);
  });

  it('表の外・コードの中・セルをまたぐ選択・複数の選択では、キーを通す', () => {
    expect(passes(nextCell, `前«»\n\n${table('| 1 | 2 |')}`)).toBe(true);
    expect(passes(nextCell, `${table('| 1 | 2 |')}\n\n«»`)).toBe(true);
    expect(passes(nextCell, '```\n| a«» |\n| --- |\n```')).toBe(true);
    expect(passes(nextCell, table('| «1 | 2» |'))).toBe(true);
    expect(passes(nextCell, table('| «»1 | «»2 |'))).toBe(true);
  });
});

describe('previousCell（Shift+Tab）', () => {
  it('前のセルに移り、行の初めのセルからは前の行の終わりに移る', () => {
    expect(run(previousCell, table('| 1 | 2«» |'))).toBe(table('| 1«» | 2 |'));
    expect(run(previousCell, table('| 1«» | 2 |'))).toBe('| a | b«» |\n| --- | --- |\n| 1 | 2 |');
  });

  it('最初のセルでは動かず、表の行を字下げの対象にもしない', () => {
    const first = '| a«» | b |\n| --- | --- |';
    expect(run(previousCell, first)).toBe(first);
  });
});

describe('rowBelow（Enter）', () => {
  it('下の行の同じ列に移る。見出しからは区切りの行を飛ばす', () => {
    expect(run(rowBelow, table('| 1 | «»2 |', '| 3 | 4 |'))).toBe(
      table('| 1 | 2 |', '| 3 | 4«» |'),
    );
    expect(run(rowBelow, '| a | b«» |\n| --- | --- |\n| 1 | 2 |')).toBe(table('| 1 | 2«» |'));
  });

  it('下の行のセルが足りなければ、その行の最後のセルに移る', () => {
    expect(run(rowBelow, table('| 1 | 2«» |', '| 3 |'))).toBe(table('| 1 | 2 |', '| 3«» |'));
  });

  it('最後の行では、行を足して同じ列に移る', () => {
    expect(run(rowBelow, table('| 1 | 2«» |'))).toBe(table('| 1 | 2 |', '|  | «» |'));
  });

  it('見出しより多いセルから行を足すときは、足した行の最後のセルに移る', () => {
    expect(run(rowBelow, table('| 1 | 2 | 3«» |'))).toBe(table('| 1 | 2 | 3 |', '|  | «» |'));
    expect(run(rowBelow, `${table('| 1 | 2 | 3«» |')}\n\n後`)).toBe(
      `${table('| 1 | 2 | 3 |', '|  | «» |')}\n\n後`,
    );
  });

  it('行の終わり（最後の | の後ろ）では、すぐ下に行を足して最初のセルに移る', () => {
    expect(run(rowBelow, table('| 1 | 2 |«»', '| 3 | 4 |'))).toBe(
      table('| 1 | 2 |', '| «» |  |', '| 3 | 4 |'),
    );
    expect(run(rowBelow, '| a | b |«»\n| --- | --- |\n| 1 | 2 |')).toBe(
      table('| «» |  |', '| 1 | 2 |'),
    );
  });

  it('空の最後の行では、その行を消して表の下に抜ける', () => {
    expect(run(rowBelow, table('| 1 | 2 |', '| «» |  |'))).toBe(`${table('| 1 | 2 |')}\n\n«»`);
    expect(run(rowBelow, `${table('| 1 | 2 |', '|  | «» |')}\n\n後`)).toBe(
      `${table('| 1 | 2 |')}\n\n«»\n\n後`,
    );
    expect(run(rowBelow, '> | a |\n> | --- |\n> | 1 |\n> | «» |')).toBe(
      '> | a |\n> | --- |\n> | 1 |\n>\n> «»',
    );
  });

  it('行の初め（最初の | の前）と表の外では、キーを通す', () => {
    expect(passes(rowBelow, '«»| a | b |\n| --- | --- |')).toBe(true);
    expect(passes(rowBelow, '前«»')).toBe(true);
  });
});

it('長い本文で構文をまだ途中までしか読んでいなくても、末尾の表の中を移る', () => {
  const state = unreadStateOf('| a | b |\n| --- | --- |\n| 1«» | 2 |');
  expect(show(apply(nextCell, state)).endsWith('| 1 | 2«» |')).toBe(true);
});
