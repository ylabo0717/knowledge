import type { EditorState } from '@codemirror/state';
import type { MarkdownTable, TableRow } from './markdown-table';
import { pastedValue, webRows } from './text-paste';

/**
 * 「表を編集」（table-dialog.tsx）の升目。本文の表を行と列の値として読み、変えた升目を表の Markdown に戻す。
 * セルの改行は <br> で書き（公開の変換が改行にする）、| は \| に逃がす
 */

export type ColumnAlign = 'left' | 'center' | 'right';

/** 升目。rows の先頭は見出しの行で、どの行も aligns と同じ数のセルを持つ */
export interface TableGrid {
  rows: readonly (readonly string[])[];
  /** 列の揃え。指定がなければ null */
  aligns: readonly (ColumnAlign | null)[];
}

/** 本文にある表。from〜to は表の範囲（見出しの行の前の、引用やリストの記号は含まない）で、text はその文字 */
export interface TableSource {
  from: number;
  to: number;
  text: string;
  grid: TableGrid;
  /** 2 行目からの行の前に付いている引用の > やリストの字下げ */
  prefix: string;
  /** この画面が書く形の行から、本文に書いてあった行への対応。変えていない行を書いたまま残すのに使う */
  written: ReadonlyMap<string, string>;
}

const DELIMITERS = { left: ':---', center: ':---:', right: '---:' } as const;

/** GFM は、セルの \| だけを | に戻す。\\ は 2 文字のまま読む */
const readCell = (text: string) =>
  text.replace(/\\[\\|]/g, (pair) => (pair === '\\|' ? '|' : pair)).replace(/<br\s*\/?>/gi, '\n');

const writeCell = (text: string) =>
  text
    .trim()
    .replace(/\\[\\|]|\|/g, (match) => (match === '|' ? '\\|' : match))
    .replace(/\r\n?|\n/g, '<br>');

const line = (cells: readonly string[]) =>
  `|${cells.map((cell) => (cell === '' ? '  ' : ` ${cell} `)).join('|')}|`;
const rowLine = (cells: readonly string[]) => line(cells.map(writeCell));
const delimiterLine = (aligns: TableGrid['aligns']) =>
  line(aligns.map((align) => (align === null ? '---' : DELIMITERS[align])));

function readAlign(delimiter: string): ColumnAlign | null {
  const left = delimiter.startsWith(':');
  const right = delimiter.endsWith(':');
  if (left && right) return 'center';
  if (right) return 'right';
  return left ? 'left' : null;
}

export function readTableSource(state: EditorState, table: MarkdownTable): TableSource {
  const { header, delimiter } = table;
  const rows = [header, ...table.body];
  const columns = Math.max(...rows.map(({ cells }) => cells.length));
  const texts = (row: TableRow) =>
    Array.from({ length: columns }, (_, column) => {
      const cell = row.cells[column];
      return cell === undefined ? '' : state.sliceDoc(cell.from, cell.to);
    });
  const grid = {
    rows: rows.map((row) => texts(row).map(readCell)),
    aligns: texts(delimiter).map(readAlign),
  };
  // セルの足りない行を書いたまま残すと、見出しと区切りの列の数がずれて表でなくなるので、列の数の合う行だけを残す
  const written = new Map<string, string>();
  const keep = (row: TableRow, text: string) => {
    if (row.cells.length === columns) written.set(text, state.sliceDoc(row.from, row.to));
  };
  keep(delimiter, delimiterLine(grid.aligns));
  rows.forEach((row, index) => {
    keep(row, rowLine(grid.rows[index] ?? []));
  });
  const from = header.from;
  const to = (table.body.at(-1) ?? delimiter).to;
  return {
    from,
    to,
    text: state.sliceDoc(from, to),
    grid,
    prefix: state.sliceDoc(state.doc.lineAt(delimiter.from).from, delimiter.from),
    written,
  };
}

/** 升目を、source の表と置き換える Markdown にする。升目が開いたときと同じなら、書いてあったまま返す */
export function writeTable(source: TableSource, grid: TableGrid): string {
  const lines = ({ rows: [header = [], ...body], aligns }: TableGrid) => [
    rowLine(header),
    delimiterLine(aligns),
    ...body.map(rowLine),
  ];
  const next = lines(grid);
  if (next.join('\n') === lines(source.grid).join('\n')) return source.text;
  return next.map((text) => source.written.get(text) ?? text).join(`\n${source.prefix}`);
}

const inserted = <T>(items: readonly T[], at: number, item: T) => items.toSpliced(at, 0, item);

export const setCell = (grid: TableGrid, row: number, column: number, text: string): TableGrid => ({
  ...grid,
  rows: grid.rows.with(row, (grid.rows[row] ?? []).with(column, text)),
});

/** at 番目に空の行を足す */
export const insertRow = (grid: TableGrid, at: number): TableGrid => ({
  ...grid,
  rows: inserted(
    grid.rows,
    at,
    grid.aligns.map(() => ''),
  ),
});

export const removeRow = (grid: TableGrid, at: number): TableGrid => ({
  ...grid,
  rows: grid.rows.toSpliced(at, 1),
});

/** at 番目に空の列を足す */
export const insertColumn = (grid: TableGrid, at: number): TableGrid => ({
  rows: grid.rows.map((row) => inserted(row, at, '')),
  aligns: inserted(grid.aligns, at, null),
});

export const removeColumn = (grid: TableGrid, at: number): TableGrid => ({
  rows: grid.rows.map((row) => row.toSpliced(at, 1)),
  aligns: grid.aligns.toSpliced(at, 1),
});

export const setAlign = (
  grid: TableGrid,
  column: number,
  align: ColumnAlign | null,
): TableGrid => ({ ...grid, aligns: grid.aligns.with(column, align) });

/** row 行目の column 列目から cells を入れる。収まらなければ行と列を足す */
export function pasteCells(
  grid: TableGrid,
  row: number,
  column: number,
  cells: readonly (readonly string[])[],
): TableGrid {
  const columns = Math.max(grid.aligns.length, column + Math.max(...cells.map((r) => r.length)));
  const rows = Math.max(grid.rows.length, row + cells.length);
  return {
    rows: Array.from({ length: rows }, (_, y) =>
      Array.from(
        { length: columns },
        (_, x) => cells[y - row]?.[x - column] ?? grid.rows[y]?.[x] ?? '',
      ),
    ),
    aligns: Array.from({ length: columns }, (_, x) => grid.aligns[x] ?? null),
  };
}

/**
 * 貼り付けた文字を、タブと改行で区切ったセルの範囲として読む。1 つのセルか、表からのコピーでなければ null（いつもの貼り付けに任せる）。
 * 本文への貼り付け（lib/text-paste.ts）と違い、セルに改行を書けるので、改行を含むセル（表計算ソフトは " で囲んで運ぶ）も読む
 */
export function pastedCells(text: string, html: string): string[][] | null {
  if (!text.includes('\t') && !/<table[\s>]/i.test(html)) return null;
  const rows: string[][] = [[]];
  const body = text.replace(/(?:\r?\n)+$/, '');
  const web = webRows(body, html, '\n');
  if (web) {
    // 結合した 1 つのセルも web では範囲になる。横に結合した範囲は、表計算ソフトが空のセルもタブで運ぶので見分けられる
    const range = web[0]?.length !== 1 && body.endsWith('\t');
    return range || html.match(/<t[dh]\b/gi)?.length !== 1 ? web : null;
  }
  for (const [, cell = '', end] of body.matchAll(
    /("(?:[^"]|"")*"(?=\t|\r?\n|$)|[^\t\r\n]*)(\t|\r?\n|$)/g,
  )) {
    rows
      .at(-1)
      ?.push(/^"[\s\S]*[\t\n]/.test(cell) ? cell.slice(1, -1).replaceAll('""', '"') : cell);
    if (end === '') break;
    if (end !== '\t') rows.push([]);
  }
  return rows.length === 1 && rows[0]?.length === 1
    ? null
    : rows.map((row) => row.map(pastedValue));
}
