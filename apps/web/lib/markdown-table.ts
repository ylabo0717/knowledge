import { syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { treeUpTo } from './tree-up-to';

/**
 * 書く画面の本文にある GFM の表を、エディターの構文木から行とセルとして読む。
 * セルの区切りは構文木の | で決めるので、逃がした | や引用・リストの中の表も、公開の変換と同じに読む
 */

/** 構文木の節 */
type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

/** セル。start〜end は | と | の間、from〜to は前後の空白を除いた文字の範囲（空のセルでは文字を書き始める場所） */
export interface TableCell {
  start: number;
  end: number;
  from: number;
  to: number;
}

/** 表の行。from〜to は引用の > やリストの字下げを除いた範囲 */
export interface TableRow {
  from: number;
  to: number;
  cells: readonly TableCell[];
}

/** 表。列の数は見出しの行のセルの数 */
export interface MarkdownTable {
  header: TableRow;
  /** 見出しの下の区切りの行（| --- | --- |） */
  delimiter: TableRow;
  body: readonly TableRow[];
}

/** from〜to の行を、| の位置（pipes）で区切ってセルにする。両端の | の外側はセルに数えない */
function readRow(state: EditorState, from: number, to: number, pipes: readonly number[]): TableRow {
  const cells: TableCell[] = [];
  let start = from;
  for (const end of [...pipes, to]) {
    const text = state.sliceDoc(start, end);
    const outside = text.trim() === '' && (start === from || end === to);
    if (!outside) {
      const lead = text.length - text.trimStart().length;
      const word = text.trim();
      const at = start + (word === '' ? Math.min(1, text.length) : lead);
      cells.push({ start, end, from: at, to: at + word.length });
    }
    start = end + 1;
  }
  return { from, to, cells };
}

function readTable(state: EditorState, table: SyntaxNode): MarkdownTable | null {
  const header = table.getChild('TableHeader');
  // 表のすぐ下の TableDelimiter は区切りの行で、行の中の TableDelimiter は |
  const delimiter = table.getChild('TableDelimiter');
  if (header === null || delimiter === null) return null;
  const row = (node: SyntaxNode) =>
    readRow(
      state,
      node.from,
      node.to,
      node.getChildren('TableDelimiter').map((pipe) => pipe.from),
    );
  const line = state.sliceDoc(delimiter.from, delimiter.to);
  return {
    header: row(header),
    delimiter: readRow(
      state,
      delimiter.from,
      delimiter.to,
      [...line.matchAll(/\|/g)].map((pipe) => delimiter.from + pipe.index),
    ),
    body: table.getChildren('TableRow').map(row),
  };
}

/** from〜to にかかる表を、文書の順に返す。tree は、渡さなければ状態が持つ構文木（長い本文では、まだ途中までのことがある） */
export function tablesIn(
  state: EditorState,
  from: number,
  to: number,
  tree = syntaxTree(state),
): MarkdownTable[] {
  const tables: MarkdownTable[] = [];
  tree.iterate({
    from,
    to,
    enter(node) {
      if (node.name !== 'Table') return;
      const table = readTable(state, node.node);
      if (table !== null) tables.push(table);
      return false;
    },
  });
  return tables;
}

export const rowsOf = ({ header, delimiter, body }: MarkdownTable) => [header, delimiter, ...body];

/** 行の前に付いている引用の > やリストの字下げ */
export const prefixOf = (state: EditorState, row: TableRow) =>
  state.sliceDoc(state.doc.lineAt(row.from).from, row.from);

/** from〜to が 1 つのセルの中か。行の両端（最初の | の前と最後の | の後ろ）と区切りの行は、セルに数えない */
export const insideCell = (state: EditorState, from: number, to: number): boolean =>
  tablesIn(state, from, to, treeUpTo(state, to)).some(({ header, body }) =>
    [header, ...body].some(({ cells }) =>
      cells.some(({ start, end }) => start <= from && to <= end),
    ),
  );

/** from〜to が 1 つの表の中にあり、to より下にも行が残るか */
export const rowsBelow = (state: EditorState, from: number, to: number): boolean =>
  tablesIn(state, from, to, treeUpTo(state, to)).some(
    ({ header, delimiter, body }) => header.from <= from && to < (body.at(-1) ?? delimiter).from,
  );

/**
 * pos に画像などを入れると表の行になり、消えるか表に混ざるときに、代わりに入れる表の後ろの場所と、間に空行を挟む改行（prefix）。
 * pos が表の行の両端か区切りの行か、表のすぐ次の空の行にあるとき。セルの中と表の外では null
 */
export function spotBelowTable(
  state: EditorState,
  pos: number,
): { at: number; prefix: string } | null {
  const { doc } = state;
  const line = doc.lineAt(pos);
  const above = line.number > 1 ? doc.line(line.number - 1).from : line.from;
  if (insideCell(state, pos, pos)) return null;
  for (const table of tablesIn(state, above, line.to, treeUpTo(state, line.to))) {
    const last = table.body.at(-1) ?? table.delimiter;
    const end = doc.lineAt(last.to);
    if (table.header.from <= line.to && line.number <= end.number) {
      const lead = prefixOf(state, last);
      return { at: end.to, prefix: `\n${lead.trimEnd()}\n${lead}` };
    }
    // 引用の中の空の行には > がある
    if (line.number === end.number + 1 && /^[\s>]*$/.test(line.text)) {
      return { at: line.to, prefix: `\n${line.text}` };
    }
  }
  return null;
}
