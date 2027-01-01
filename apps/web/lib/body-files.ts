import { isolateHistory } from '@codemirror/commands';
import type { ChangeSpec, EditorState, TransactionSpec } from '@codemirror/state';
import { FILE_PATH } from '@knowledge/contract';
import { blockParser } from './markdown-syntax';
import { treeIfReady } from './syntax-tree';

/** 最上位の行にファイルだけを書いた記法の場所。embedded は、本文の中に表示する書き方（![名前](/files/…)）か */
export interface BodyFileLine {
  from: number;
  to: number;
  embedded: boolean;
  /** 外部画像や説明と同じ段落で、埋め込みの記法がリンクとして表示されるときは、段落だけを分ける */
  separate: boolean;
  /** 前の行と同じ段落なら、間にある強制改行だけの行も含めて空行1つにまとめる操作 */
  before: ChangeSpec | null;
  /** 後の行と同じ段落なら、間にある強制改行だけの行も含めて空行1つにまとめる操作 */
  after: ChangeSpec | null;
}

/** 本文の中に表示できるファイル。種類はサーバーに尋ねず、名前の終わりで見分ける */
export const EMBEDDABLE_NAME = /\.(?:pdf|docx?|pptx?|mp4|m4v|mov|webm)$/i;

/** 本文の from〜to にある、公開するとカードか埋め込みになるファイル（めくって読む資料と動画）の行 */
export function embeddableFiles(state: EditorState, from: number, to: number): BodyFileLine[] {
  const found: BodyFileLine[] = [];
  treeIfReady(state, to)?.iterate({
    from,
    to,
    enter({ name, node }) {
      if (name === 'Document') return;
      // 公開時にリストや引用の中のファイルはリンクのままなので、最上位の段落だけを見る。
      if (name !== 'Paragraph') return false;
      const filePath = (item: typeof node) => {
        const link = item.getChild('URL');
        if (!link) return null;
        const url = state.sliceDoc(link.from, link.to).replace(/^<(.*)>$/, '$1');
        return FILE_PATH.test(url) ? url : null;
      };
      // 公開時の splitEmbeds と同じく、添付の画像記法と空白・改行だけなら1件ずつ埋め込まれる。
      let last = node.from;
      const allImages =
        node.getChildren('Image').every((img) => {
          const gap = state.sliceDoc(last, img.from);
          last = img.to;
          return filePath(img) !== null && gap.replace(/\\\n/g, '\n').trim() === '';
        }) && state.sliceDoc(last, node.to).trim() === '';
      for (let item = node.firstChild; item; item = item.nextSibling) {
        if ((item.name !== 'Image' && item.name !== 'Link') || item.to < from || item.from > to)
          continue;
        const path = filePath(item);
        if (!path || !EMBEDDABLE_NAME.test(path)) continue;
        const line = state.doc.lineAt(item.from);
        // コードの字下げになるのは、全角空白などより先に半角空白4つかタブがあるときだけ。
        const prefix = state.sliceDoc(line.from, item.from);
        if (prefix.trim() || /^(?: {4}| {0,3}\t)/.test(prefix)) continue;
        // 強制改行の記号を段落末に残すと文字として表示され、隣の資料がリンクに変わる。
        const next = item.nextSibling;
        const end = next?.name === 'HardBreak' && next.to === line.to + 1 ? next.from : line.to;
        if (item.to > line.to || state.sliceDoc(item.to, end).trim()) continue;
        let start = line.from - 1;
        for (
          let prev = item.prevSibling;
          prev?.name === 'HardBreak' && prev.to === start + 1;
          prev = prev.prevSibling
        ) {
          const row = state.doc.lineAt(prev.from);
          if (row.from <= node.from || state.sliceDoc(row.from, prev.from).trim()) {
            start = prev.from;
            break;
          }
          start = row.from - 1;
        }
        let until = line.to + 1;
        for (
          let br = next?.to === until ? next.nextSibling : next;
          br?.name === 'HardBreak';
          br = br.nextSibling
        ) {
          if (state.sliceDoc(until, br.from).trim()) break;
          until = br.to;
        }
        // 段落の途中では普通の文でも、先頭に移るとコードやリストになる。参照の定義は名前の続きやURLが次の行に来ることもある。
        if (node.to > line.to) {
          const first = state.doc.lineAt(until).text;
          const text = first.trimStart().startsWith('[') ? state.sliceDoc(until, node.to) : first;
          const block = blockParser.parse(text).cursor();
          block.firstChild();
          if (block.name !== 'Paragraph') continue;
        }
        const before =
          node.from < line.from ? { from: start, to: line.from, insert: '\n\n' } : null;
        const after = node.to > line.to ? { from: end, to: until, insert: '\n\n' } : null;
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

/** 前後の行と段落を分け、separate のとき以外はカードと埋め込みを切り替える。まとめて1回で取り消せる */
export const toggleEmbed = ({
  from,
  embedded,
  separate,
  before,
  after,
}: BodyFileLine): TransactionSpec => ({
  changes: [
    ...(before === null ? [] : [before]),
    ...(separate ? [] : [embedded ? { from, to: from + 1 } : { from, insert: '!' }]),
    ...(after === null ? [] : [after]),
  ],
  annotations: isolateHistory.of('full'),
  userEvent: 'input',
});
