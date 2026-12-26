import { isolateHistory } from '@codemirror/commands';
import { ensureSyntaxTree } from '@codemirror/language';
import type { EditorState, TransactionSpec } from '@codemirror/state';

/** 最上位の行にファイルだけを書いた記法の場所。embedded は、本文の中に表示する書き方（![名前](/files/…)）か */
export interface BodyFileLine {
  from: number;
  to: number;
  embedded: boolean;
}

/** 本文の中に表示できるファイル。種類はサーバーに尋ねず、名前の終わりで見分ける */
const EMBEDDABLE_URL = /^\/files\/[^/]+\/[^/?#]+\.(?:pdf|docx?|pptx?|mp4|m4v|mov|webm)$/i;

/** 本文の from〜to にある、公開するとカードか埋め込みになるファイル（めくって読む資料と動画）の行 */
export function embeddableFiles(state: EditorState, from: number, to: number): BodyFileLine[] {
  const found: BodyFileLine[] = [];
  ensureSyntaxTree(state, to)?.iterate({
    from,
    to,
    enter({ name, node }) {
      if (name === 'Document') return;
      const only = name === 'Paragraph' ? node.firstChild : null;
      // 最上位の段落だけを見る（リストや引用の中のファイルは、公開してもリンクのまま）
      if (only === null || (only.name !== 'Link' && only.name !== 'Image')) return false;
      const link = only.getChild('URL');
      if (link === null) return false;
      const url = state.sliceDoc(link.from, link.to).replace(/^<(.*)>$/, '$1');
      const alone =
        state.sliceDoc(node.from, only.from).trim() === '' &&
        state.sliceDoc(only.to, node.to).trim() === '';
      if (alone && EMBEDDABLE_URL.test(url)) {
        found.push({ from: only.from, to: only.to, embedded: only.name === 'Image' });
      }
      return false;
    },
  });
  return found;
}

/** カードの書き方と、本文の中に表示する書き方を入れ替える。前後に書いた文字とは別に、1 回で取り消せる */
export const toggleEmbed = ({ from, embedded }: BodyFileLine): TransactionSpec => ({
  changes: embedded ? { from, to: from + 1 } : { from, insert: '!' },
  annotations: isolateHistory.of('full'),
  userEvent: 'input',
});
