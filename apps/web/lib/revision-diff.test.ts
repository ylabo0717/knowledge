import { describe, expect, it } from 'vitest';
import type { DiffLine } from './api';
import { addedLines, type DiffBlock, foldDiff, unlinedChanges } from './revision-diff';

const equal = (text: string): DiffLine => ({ op: 'equal', text });
const del = (text: string): DiffLine => ({ op: 'delete', text });
const ins = (text: string): DiffLine => ({ op: 'insert', text });
/** 添付ファイルの ID の例 */
const FILE = '0b6a3c1e-4444-4444-8444-444444444444';

/** 同じ行を n 行（"1" から "n"） */
const equals = (n: number, from = 1) =>
  Array.from({ length: n }, (_, i) => equal(String(from + i)));

/** 出す順に、行は文字、畳んだまとまりは [畳む: 中の行の文字] で並べる */
const shape = (blocks: DiffBlock[]) =>
  blocks.map((block) =>
    block.kind === 'line' ? block.line.text : `[畳む: ${block.lines.map((l) => l.text).join(',')}]`,
  );

describe('差分の行番号', () => {
  it('変わっていない行と消した行は比べた版の番号、変わっていない行と足した行はこの版の番号を持つ', () => {
    const lines = foldDiff([equal('a'), del('b'), ins('B'), ins('C'), equal('c')]).flatMap(
      (block) => (block.kind === 'line' ? [block.line] : block.lines),
    );
    expect(lines.map(({ text, before, after }) => [text, before, after])).toEqual([
      ['a', 1, 1],
      ['b', 2, null],
      ['B', null, 2],
      ['C', null, 3],
      ['c', 3, 4],
    ]);
  });
});

describe('変わっていない行を畳む', () => {
  it('変わった行の前後 3 行は畳まずに出し、その間の行を 1 つにまとめて畳む', () => {
    const blocks = foldDiff([ins('+'), ...equals(10), del('-')]);
    expect(shape(blocks)).toEqual(['+', '1', '2', '3', '[畳む: 4,5,6,7]', '8', '9', '10', '-']);
  });

  it('先頭の続きは変わった行の前の 3 行だけ、末尾の続きは変わった行のあとの 3 行だけを出す', () => {
    const blocks = foldDiff([...equals(6), ins('+'), ...equals(6, 7)]);
    expect(shape(blocks)).toEqual([
      '[畳む: 1,2,3]',
      '4',
      '5',
      '6',
      '+',
      '7',
      '8',
      '9',
      '[畳む: 10,11,12]',
    ]);
  });

  it('畳んでも 1 行しか隠れないなら畳まない（畳んだまとまりも 1 行を使う）', () => {
    expect(shape(foldDiff([...equals(4), ins('+')]))).toEqual(['1', '2', '3', '4', '+']);
    expect(shape(foldDiff([ins('+'), ...equals(7), ins('+')]))).toEqual([
      '+',
      ...['1', '2', '3', '4', '5', '6', '7'],
      '+',
    ]);
  });

  it('本文が変わっていなければ（題だけ変えた版）、すべてを 1 つに畳む', () => {
    expect(shape(foldDiff(equals(5)))).toEqual(['[畳む: 1,2,3,4,5]']);
  });

  it('変わった行が続くときや、空の本文は、そのまま出す', () => {
    expect(shape(foldDiff([del('a'), del('b'), ins('c')]))).toEqual(['a', 'b', 'c']);
    expect(foldDiff([])).toEqual([]);
  });

  it('畳んだまとまりを開くと、元の行が元の順にすべて並ぶ', () => {
    const lines = [...equals(20), ins('+'), ...equals(20, 21), del('-'), ...equals(20, 41)];
    const shown = foldDiff(lines).flatMap((block) =>
      block.kind === 'line' ? [block.line] : block.lines,
    );
    expect(shown.map(({ op, text }) => ({ op, text }))).toEqual(lines);
  });
});

describe('最初の版の差分', () => {
  it('空の本文から足した行として、本文を改行で分けて並べる', () => {
    expect(addedLines('一行目\n\n三行目\n')).toEqual([
      ins('一行目'),
      ins(''),
      ins('三行目'),
      ins(''),
    ]);
  });

  it('空の本文なら行はない', () => {
    expect(addedLines('')).toEqual([]);
  });
});

describe('行の差分では違いが分からない変更', () => {
  it('足した行か消した行にある図・表・添付を、図・表・添付の順で 1 つずつ返す', () => {
    expect(
      unlinedChanges([
        del('[手順書](/files/0b6a3c1e-1111-4111-8111-111111111111/手順書.pdf)'),
        ins('| 状態 | 対応 |'),
        ins('|---|---|'),
        del('![構成図](/files/0b6a3c1e-2222-4222-8222-222222222222/構成.png)'),
        ins('![構成図](/files/0b6a3c1e-3333-4333-8333-333333333333/構成.png)'),
      ]),
    ).toEqual(['figure', 'table', 'attachment']);
  });

  it('変わっていない行にある図・表・添付は数えない', () => {
    expect(
      unlinedChanges([
        equal('![構成図](/files/0b6a3c1e-2222-4222-8222-222222222222/構成.png)'),
        equal('| a | b |'),
        ins('条件を変えた'),
      ]),
    ).toEqual([]);
  });

  it('画像は図で、添付には数えない。ファイルでないリンクは添付ではない', () => {
    expect(unlinedChanges([ins('![図](https://example.com/a.png)')])).toEqual(['figure']);
    expect(unlinedChanges([ins('[社外の資料](https://example.com/a.pdf)')])).toEqual([]);
  });

  it('先頭の | のない表も、区切りの行が変われば表に数える', () => {
    expect(unlinedChanges([ins('状態 | 対応'), ins('--- | ---')])).toEqual(['table']);
  });

  it('ラベルの [ や ] をエスケープした画像（貼り付けたファイル名に括弧があるもの）も図で、添付には数えない', () => {
    expect(unlinedChanges([ins(`![a\\]b](/files/${FILE}/a%5Db.png)`)])).toEqual(['figure']);
    expect(unlinedChanges([ins(`![\\[draft\\]](/files/${FILE}/%5Bdraft%5D.png)`)])).toEqual([
      'figure',
    ]);
  });

  it('URL やタイトルに ] を含む画像も図とみなす', () => {
    expect(unlinedChanges([ins('![](https://e.com/a]b.png)')])).toEqual(['figure']);
    expect(unlinedChanges([ins(`![](/files/${FILE}/a.png "a]b")`)])).toEqual(['figure']);
  });

  it('URL やタイトルに括弧を含む画像は図と見分けず、/files/ の画像なら添付と案内する（手間を線形に保つための取りこぼし）', () => {
    expect(unlinedChanges([ins('![](https://e.com/a_(b).png)')])).toEqual([]);
    expect(unlinedChanges([ins(`![](/files/${FILE}/a.png "図 (1)")`)])).toEqual(['attachment']);
  });

  // 1 行が 1MiB 近い入力でも、行の長さに比例する手間で判定する。長さの 2 乗の手間がかかる判定では、ここで止まる
  it('1 行がとても長くても、図・表・添付の判定を正しく返す', () => {
    const long = 1 << 20;
    expect(unlinedChanges([ins('![]('.repeat(long / 4))])).toEqual([]);
    expect(unlinedChanges([ins('![('.repeat(long / 3))])).toEqual([]);
    expect(unlinedChanges([ins('![\\'.repeat(long / 3))])).toEqual([]);
    expect(unlinedChanges([ins(`${' '.repeat(long)}x`)])).toEqual([]);
    expect(unlinedChanges([ins(`${'--- |'.repeat(long / 5)}x`)])).toEqual([]);
    expect(unlinedChanges([ins(`${'![a'.repeat(long / 3)}![図](/files/${FILE}/a.png)`)])).toEqual([
      'figure',
    ]);
    expect(unlinedChanges([ins(`${' '.repeat(long)}--- | ---${' '.repeat(long)}`)])).toEqual([
      'table',
    ]);
  });
});
