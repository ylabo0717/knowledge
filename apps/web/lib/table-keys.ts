import type { EditorState, StateCommand, TransactionSpec } from '@codemirror/state';
import {
  type MarkdownTable,
  prefixOf,
  rowsOf,
  type TableCell,
  type TableRow,
  tablesIn,
} from './markdown-table';
import { treeUpTo } from './syntax-tree';

/**
 * 書く画面の表の中でのキーの編集処理。Tab で次のセル、Shift+Tab で前のセル、Enter で下の行に移る。
 * 行を足すのも消すのも 1 つの変更なので、1 回の取り消しで戻る。表の外ではキーを通し、ほかの編集操作や欄の移動に任せる
 */

/** 選択のある表と、その行とセル。カーソルが区切りの行やセルの外（行の両端）にあれば cell は null */
interface TablePlace {
  table: MarkdownTable;
  row: TableRow;
  cell: TableCell | null;
}

/** 選択がどのセルにあるか。表の外、セルをまたぐ選択、複数の選択なら null */
function placeOf(state: EditorState): TablePlace | null {
  const { ranges, main } = state.selection;
  if (ranges.length > 1) return null;
  for (const table of tablesIn(state, main.from, main.to, treeUpTo(state, main.to))) {
    const row = rowsOf(table).find(({ from, to }) => from <= main.from && main.to <= to);
    if (row === undefined) continue;
    const cell =
      row === table.delimiter
        ? null
        : (row.cells.find(({ start, end }) => start <= main.from && main.to <= end) ?? null);
    return cell === null && !main.empty ? null : { table, row, cell };
  }
  return null;
}

const moveTo = (cell: TableCell): TransactionSpec => ({
  selection: { anchor: cell.to },
  scrollIntoView: true,
  userEvent: 'select',
});

/** row のすぐ下に、見出しと同じ数の空のセルの行を足し、column 番目のセルにカーソルを置く変更。見出しの行なら区切りの行の下に足す */
function addRow(state: EditorState, table: MarkdownTable, row: TableRow, column: number) {
  // リストの初めの行（見出し）の前には項目の記号があるので、字下げは区切りの行より下の行から写す
  const above = row === table.header ? table.delimiter : row;
  const { to } = state.doc.lineAt(above.to);
  const lead = `\n${prefixOf(state, above)}|`;
  const cell = '  |';
  const columns = table.header.cells.length;
  return {
    changes: { from: to, insert: lead + cell.repeat(columns) },
    // 本文の行は見出しより多いセルを持てるので、足した行の中に収める
    selection: { anchor: to + lead.length + cell.length * Math.min(column, columns - 1) + 1 },
    scrollIntoView: true,
    userEvent: 'input',
  };
}

/** 空の最後の行を消し、空行を挟んで表の下に抜ける変更 */
function leaveTable(state: EditorState, row: TableRow): TransactionSpec {
  const prefix = prefixOf(state, row);
  const line = state.doc.lineAt(row.from);
  const insert = `${prefix.trimEnd()}\n${prefix}`;
  return {
    changes: { from: line.from, to: line.to, insert },
    selection: { anchor: line.from + insert.length },
    scrollIntoView: true,
    userEvent: 'input',
  };
}

/** 表の中なら spec の変更を送る。spec が null を返すか表の外なら、キーを通す */
const inTable =
  (spec: (state: EditorState, place: TablePlace) => TransactionSpec | null): StateCommand =>
  ({ state, dispatch }) => {
    const place = placeOf(state);
    const change = place && spec(state, place);
    if (change === null) return false;
    dispatch(state.update(change));
    return true;
  };

const cellsOf = ({ header, body }: MarkdownTable) => [header, ...body].flatMap((row) => row.cells);

/** 次のセルに移る。最後のセルでは行を足す */
export const nextCell = inTable((state, { table }) => {
  const { to } = state.selection.main;
  const next = cellsOf(table).find((cell) => cell.start > to);
  if (next !== undefined) return moveTo(next);
  return addRow(state, table, table.body.at(-1) ?? table.header, 0);
});

/** 前のセルに移る。最初のセルでは動かない（字下げを戻す処理にも渡さない） */
export const previousCell = inTable((state, { table, cell }) => {
  const { from } = state.selection.main;
  const previous = cellsOf(table).findLast(({ end }) => end < (cell?.start ?? from));
  return previous === undefined ? {} : moveTo(previous);
});

/**
 * 下の行の同じ列に移る。最後の行では行を足し、最後の行が空なら消して表の下に抜ける。
 * 行の終わり（最後の | の後ろ）では、すぐ下に行を足す。行の初めではキーを通す（表の上に行を空けられるように）
 */
export const rowBelow = inTable((state, { table, row, cell }) => {
  if (state.selection.main.head === row.from) return null;
  const last = table.body.at(-1);
  if (row === last && row.cells.every(({ from, to }) => from === to)) return leaveTable(state, row);
  if (cell === null && row !== table.delimiter) return addRow(state, table, row, 0);
  const column = cell === null ? 0 : row.cells.indexOf(cell);
  const below = table.body[table.body.indexOf(row) + 1];
  const target = below?.cells[column] ?? below?.cells.at(-1);
  return target === undefined ? addRow(state, table, row, column) : moveTo(target);
});
