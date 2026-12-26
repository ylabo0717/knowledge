import { syntaxTree } from '@codemirror/language';
import type { EditorState, Extension } from '@codemirror/state';
import {
  Decoration,
  type DecorationSet,
  type EditorView,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view';

/** 構文木の節 */
type SyntaxNode = ReturnType<typeof syntaxTree>['topNode'];

/** 隠す文字の範囲 */
export interface HiddenRange {
  from: number;
  to: number;
}

/** 選択（カーソルを含む）がかかっている行の範囲。この行の記法は隠さない */
function activeLines(state: EditorState): HiddenRange[] {
  return state.selection.ranges.map((range) => ({
    from: state.doc.lineAt(range.from).from,
    to: state.doc.lineAt(range.to).to,
  }));
}

/** 見出しの # と、本文との間の空白 */
function headerMark(state: EditorState, mark: SyntaxNode): HiddenRange {
  const heading = mark.parent;
  const opening = heading !== null && mark.from === heading.from;
  const space = (at: number) => state.sliceDoc(at, at + 1) === ' ';
  if (opening) return { from: mark.from, to: space(mark.to) ? mark.to + 1 : mark.to };
  return { from: space(mark.from - 1) ? mark.from - 1 : mark.from, to: mark.to };
}

/** [説明](URL "題") の、説明より前と後ろ。URL のない [説明] や [[題]] は隠さない */
function linkMarks(link: SyntaxNode): HiddenRange[] {
  if (link.getChild('URL') === null) return [];
  const marks = link.getChildren('LinkMark');
  const open = marks[0];
  const close = marks[1];
  if (open === undefined || close === undefined) return [];
  return [
    { from: open.from, to: open.to },
    { from: close.from, to: link.to },
  ];
}

/**
 * from〜to の中で、ライブプレビューが隠す記法の範囲を文書の順に返す。
 * 選択がかかっている行は書いたまま見せる。隠すのは見出しの #、強調・取り消し線・行の中のコードの記号、
 * リンクの括弧と URL。画像・[[リンク]]・コードブロック・リストと引用の記号は見せたままにする
 */
export function hiddenMarkup(state: EditorState, from: number, to: number): HiddenRange[] {
  const active = activeLines(state);
  const hidden: HiddenRange[] = [];
  const add = (range: HiddenRange) => {
    const first = state.doc.lineAt(range.from);
    const last = state.doc.lineAt(range.to);
    if (active.some((a) => a.from <= last.to && first.from <= a.to)) return;
    // 改行は隠さない（CodeMirror はプラグインの装飾で改行を置き換えられない）。改行をまたぐリンクは行ごとに分ける
    for (let n = first.number; n <= last.number; n++) {
      const line = state.doc.line(n);
      const from = Math.max(range.from, line.from);
      const to = Math.min(range.to, line.to);
      if (from < to) hidden.push({ from, to });
    }
  };
  syntaxTree(state).iterate({
    from,
    to,
    enter(node) {
      switch (node.name) {
        case 'HeaderMark':
          if (node.node.parent?.name.startsWith('ATXHeading')) add(headerMark(state, node.node));
          return;
        case 'EmphasisMark':
        case 'StrikethroughMark':
          add({ from: node.from, to: node.to });
          return;
        case 'CodeMark':
          if (node.node.parent?.name === 'InlineCode') add({ from: node.from, to: node.to });
          return;
        case 'Link':
          for (const range of linkMarks(node.node)) add(range);
          return;
      }
    },
  });
  return hidden.sort((a, b) => a.from - b.from);
}

const hide = Decoration.replace({});

function decorations(view: EditorView): DecorationSet {
  return Decoration.set(
    view.visibleRanges.flatMap(({ from, to }) =>
      hiddenMarkup(view.state, from, to).map((range) => hide.range(range.from, range.to)),
    ),
    true,
  );
}

/** ライブプレビュー。カーソルのない行の記法を隠す */
export const livePreview: Extension = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = decorations(view);
    }
    update(update: ViewUpdate) {
      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        this.decorations = decorations(update.view);
      }
    }
  },
  { decorations: (plugin) => plugin.decorations },
);
