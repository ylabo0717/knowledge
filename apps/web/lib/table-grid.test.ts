import { renderNote } from '@knowledge/markdown';
import { describe, expect, it } from 'vitest';
import { tablesIn } from './markdown-table';
import { treeUpTo } from './syntax-tree';
import {
  insertColumn,
  insertRow,
  pasteCells,
  pastedCells,
  readTableSource,
  removeColumn,
  removeRow,
  setAlign,
  setCell,
  type TableGrid,
  writeTable,
} from './table-grid';
import { stateOf } from './testing/marked-state';

function sourceOf(doc: string) {
  const state = stateOf(doc);
  const table = tablesIn(state, 0, doc.length, treeUpTo(state, doc.length))[0];
  if (table === undefined) throw new Error('表がありません');
  return readTableSource(state, table);
}

/** 本文の表を開き、edit で変えて、本文に戻した文字 */
function edited(doc: string, edit: (grid: TableGrid) => TableGrid): string {
  const source = sourceOf(doc);
  return doc.slice(0, source.from) + writeTable(source, edit(source.grid)) + doc.slice(source.to);
}

const table = '| a | b |\n| --- | ---: |\n| 1 | 2 |';

describe('表を升目にして開く（readTableSource）', () => {
  it('セルの前後の空白を除き、逃がした | は | に、<br> は改行にし、列の揃えを読む', () => {
    const { grid } = sourceOf('|  a|b |c|\n|:--|:-:|---|\n| x\\|y | 1<br>2<BR/>3 | `p\\|q` |');
    expect(grid).toEqual({
      aligns: ['left', 'center', null],
      rows: [
        ['a', 'b', 'c'],
        ['x|y', '1\n2\n3', '`p|q`'],
      ],
    });
  });

  it('列の数が行によって違えば、足りない所を空にし、公開で出ない余りのセルも見せる', () => {
    expect(sourceOf('| a | b |\n| --- | --- |\n| 1 |\n| 1 | 2 | 3 |').grid.rows).toEqual([
      ['a', 'b', ''],
      ['1', '', ''],
      ['1', '2', '3'],
    ]);
  });
});

describe('升目を本文に戻す（writeTable）', () => {
  it.each([
    '|a|b|\n|-|:-:|\n|1|x\\|y|\n| 1<BR /> 2 |',
    'a | b\n--- | ---\n1 | 2 | 3',
    '> | a |\n> | --- |\n> | \\\\\\| |',
  ])('何も変えなければ、書き方を変えない: %s', (doc) => {
    const { from, to, grid } = sourceOf(doc);
    expect(writeTable(sourceOf(doc), structuredClone(grid))).toBe(doc.slice(from, to));
  });

  it('1 つのセルを変えたら、ほかの行は書いたまま残す', () => {
    expect(edited('|a|b|\n|-|-|\n|1|2|\n|3|4|', (g) => setCell(g, 1, 1, 'x|y\nz '))).toBe(
      '|a|b|\n|-|-|\n| 1 | x\\|y<br>z |\n|3|4|',
    );
  });

  it('\\ の付いた | は、もう一度逃がさない', () => {
    expect(edited(table, (g) => setCell(g, 1, 0, 'a\\|b \\\\|   c'))).toBe(
      '| a | b |\n| --- | ---: |\n| a\\|b \\\\\\|   c | 2 |',
    );
  });

  it('引用とリストの中の表は、足した行にも前の行と同じ記号を付ける', () => {
    expect(
      edited('- | a |\n  | --- |\n  | 1 |\n\n後', (g) => setCell(insertRow(g, 2), 2, 0, '2')),
    ).toBe('- | a |\n  | --- |\n  | 1 |\n  | 2 |\n\n後');
    expect(edited('> | a |\n> | --- |', (g) => insertRow(g, 1))).toBe('> | a |\n> | --- |\n> |  |');
  });

  it('余りのセルのある表を変えたら、見出しと区切りの行も同じ列の数にする', () => {
    expect(edited('|a|\n|-|\n|1|2|', (g) => setCell(g, 0, 1, 'b'))).toBe(
      '| a | b |\n| --- | --- |\n|1|2|',
    );
    expect(edited('|a|\n|-|\n|1|2|', (g) => setCell(g, 1, 0, 'x'))).toBe(
      '| a |  |\n| --- | --- |\n| x | 2 |',
    );
  });
});

describe('升目の行と列', () => {
  it('列を足す・消すと、揃えも一緒に動く', () => {
    expect(edited(table, (g) => insertColumn(g, 1))).toBe(
      '| a |  | b |\n| --- | --- | ---: |\n| 1 |  | 2 |',
    );
    expect(edited(table, (g) => removeColumn(g, 0))).toBe('| b |\n| ---: |\n| 2 |');
  });

  it('行を消し、列の揃えを変える', () => {
    expect(edited(table, (g) => removeRow(g, 1))).toBe('| a | b |\n| --- | ---: |');
    expect(edited(table, (g) => setAlign(setAlign(g, 0, 'center'), 1, null))).toBe(
      '| a | b |\n| :---: | --- |\n| 1 | 2 |',
    );
  });

  it('セルの範囲を貼ると、収まらない分の行と列を足す', () => {
    expect(
      edited(table, (g) =>
        pasteCells(g, 1, 1, [
          ['x', 'y'],
          ['z', 'w'],
        ]),
      ),
    ).toBe('| a | b |  |\n| --- | ---: | --- |\n| 1 | x | y |\n|  | z | w |');
  });
});

describe('貼り付けた文字をセルの範囲として読む（pastedCells）', () => {
  const html = '<table><tr><td>1</td></tr></table>';

  it('タブと改行で区切り、改行を含むセルの囲みの " を外す', () => {
    expect(pastedCells('0012\t"1\n""2"""\r\n"x"\t\r\n', html)).toEqual([
      ['0012', '1\n"2"'],
      ['"x"', ''],
    ]);
  });

  it('1 行だけ・1 列だけの範囲も読む', () => {
    expect(pastedCells('a\tb', '')).toEqual([['a', 'b']]);
    expect(pastedCells('a\nb\n', html)).toEqual([['a'], ['b']]);
  });

  it('1 つのセルと、表ではない文字は読まない', () => {
    expect(pastedCells('a\n', html)).toBeNull();
    expect(pastedCells('a\nb', '')).toBeNull();
  });
});

it('表の編集で範囲を貼っても、記法やリンクを文字のまま保つ', async () => {
  const pasted = pastedCells('__init__\t~~OFF~~', '<table>');
  if (!pasted) throw new Error('貼れない');
  const md = edited(table, (grid) => pasteCells(grid, 1, 0, pasted));
  const { html } = await renderNote(md);
  expect(html).toContain('<td>__init__</td>');
  expect(html).toContain('>~~OFF~~</td>');
});
