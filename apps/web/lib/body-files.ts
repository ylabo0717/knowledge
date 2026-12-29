import { isolateHistory } from '@codemirror/commands';
import type { EditorState, TransactionSpec } from '@codemirror/state';
import { treeIfReady } from './syntax-tree';

/** 最上位の行にファイルだけを書いた記法の場所。embedded は、本文の中に表示する書き方（![名前](/files/…)）か */
export interface BodyFileLine {
  from: number;
  to: number;
  embedded: boolean;
  /** 説明と同じ段落なら、記法を変えず前後に空行を足す */
  separate: boolean;
  before: number | null;
  after: number | null;
}

/** 本文の中に表示できるファイル。種類はサーバーに尋ねず、名前の終わりで見分ける */
const EMBEDDABLE_URL = /^\/files\/[^/]+\/[^/?#]+\.(?:pdf|docx?|pptx?|mp4|m4v|mov|webm)$/i;

/** 本文の from〜to にある、公開するとカードか埋め込みになるファイル（めくって読む資料と動画）の行 */
export function embeddableFiles(state: EditorState, from: number, to: number): BodyFileLine[] {
  const found: BodyFileLine[] = [];
  treeIfReady(state, to)?.iterate({
    from,
    to,
    enter({ name, node }) {
      if (name === 'Document') return;
      if (name !== 'Paragraph') return false;
      // 画像の記法だけが並ぶ段落はそのまま埋め込める。説明が混ざるときは空行で分ける。
      const siblings = node.getChildren('Image');
      let last = node.from;
      const allImages =
        siblings.every((img) => {
          const gap = state.sliceDoc(last, img.from);
          last = img.to;
          return gap.trim() === '';
        }) && state.sliceDoc(last, node.to).trim() === '';
      for (let item = node.firstChild; item; item = item.nextSibling) {
        if ((item.name !== 'Image' && item.name !== 'Link') || item.to < from || item.from > to)
          continue;
        const link = item.getChild('URL');
        if (!link) continue;
        const url = state.sliceDoc(link.from, link.to).replace(/^<(.*)>$/, '$1');
        if (!EMBEDDABLE_URL.test(url)) continue;
        const line = state.doc.lineAt(item.from);
        if (
          item.to > line.to ||
          state.sliceDoc(line.from, item.from).trim() ||
          state.sliceDoc(item.to, line.to).trim()
        )
          continue;
        const before = node.from < line.from ? line.from : null;
        const after = node.to > line.to ? line.to : null;
        const embedded = item.name === 'Image';
        if (!embedded && (before !== null || after !== null)) continue;
        found.push({
          from: item.from,
          to: item.to,
          embedded,
          separate: embedded && !allImages,
          before,
          after,
        });
      }
      return false;
    },
  });
  return found;
}

/** カードの書き方と、本文の中に表示する書き方を入れ替える。前後に書いた文字とは別に、1 回で取り消せる */
export const toggleEmbed = ({
  from,
  embedded,
  separate,
  before,
  after,
}: BodyFileLine): TransactionSpec => ({
  changes: [
    ...(before === null ? [] : [{ from: before, insert: '\n' }]),
    ...(separate ? [] : [embedded ? { from, to: from + 1 } : { from, insert: '!' }]),
    ...(after === null ? [] : [{ from: after, insert: '\n' }]),
  ],
  annotations: isolateHistory.of('full'),
  userEvent: 'input',
});
