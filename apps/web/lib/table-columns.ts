import { syntaxTree } from '@codemirror/language';
import { type EditorState, Prec, type Range } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';
import { tablesIn } from './markdown-table';

/**
 * 表の列を見た目だけそろえる。本文には空白を足さない（1 つのセルを直しただけで、列のそろえ直しが全部の行の差分として版に出るため）。
 * 表の行（.cm-line）を CSS の表の行に、セルの文字を表のセルにするので、続いた行の列の幅はブラウザーがそろえる
 * （見た目は globals.css の .cm-table-row と .cm-table-cell、.cm-table-indent）。本文の字は等幅ではないので、空白を足してもそろわない
 */

/** 1 列の最小の幅（px）。globals.css の .cm-table-cell の min-width と同じにする */
const MIN_COLUMN_WIDTH = 96;
/** 列のほかに使う幅（px）。欄の左右の余白と、行の頭と終わりの | */
const OUTSIDE_COLUMNS = 48;

const tableRow = Decoration.line({ class: 'cm-table-row' });
const tableIndent = Decoration.mark({ class: 'cm-table-cell cm-table-indent' });
const tableCell = Decoration.mark({ class: 'cm-table-cell' });

/** visible（画面に出ている範囲）にかかる表の行とセルの装飾。width は本文の欄の幅（px） */
export function columnDecorations(
  state: EditorState,
  visible: readonly { from: number; to: number }[],
  width: number,
): DecorationSet {
  const ranges: Range<Decoration>[] = [];
  for (const { from, to } of visible) {
    for (const { header, delimiter, body } of tablesIn(state, from, to)) {
      // 列が最小の幅で収まらなければ、細かく折り返して読めなくなるので、そろえずに書いたまま見せる
      if (header.cells.length * MIN_COLUMN_WIDTH + OUTSIDE_COLUMNS > width) continue;
      for (const row of [header, delimiter, ...body]) {
        if (row.to < from || row.from > to) continue;
        // 引用の > やリストの字下げも 1 つの列にする
        const line = state.doc.lineAt(row.from);
        ranges.push(tableRow.range(line.from));
        if (line.from < row.from) ranges.push(tableIndent.range(line.from, row.from));
        for (const { start, end } of row.cells) {
          // 左の | もセルに含め、行の頭に | のない行もほかの行と同じ列にそろえる
          const from = Math.max(start - 1, row.from);
          if (from < end) ranges.push(tableCell.range(from, end));
        }
      }
    }
  }
  return Decoration.set(ranges, true);
}

const columns = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    width: number;
    constructor(view: EditorView) {
      this.width = view.contentDOM.clientWidth;
      this.decorations = columnDecorations(view.state, view.visibleRanges, this.width);
    }
    update(update: ViewUpdate) {
      const { view } = update;
      if (update.geometryChanged) this.width = view.contentDOM.clientWidth;
      if (
        update.docChanged ||
        update.viewportChanged ||
        update.geometryChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = columnDecorations(view.state, view.visibleRanges, this.width);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);

/** 優先度の低い装飾ほど外側の要素になる。検索の一致箇所などがセルを割って列を増やさないよう、セルをいちばん外に置く */
export const tableColumns = Prec.lowest(columns);
