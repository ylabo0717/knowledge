import { type ChangeSpec, EditorState, type Extension } from '@codemirror/state';
import { UNSTORABLE_TEXT } from '@knowledge/contract';

/**
 * 保存できない文字（UNSTORABLE_TEXT）を本文に入れない。1 文字でも入ると、消すまで自動保存がすべて断られるため、
 * 打つ・貼る・落とす・エージェントの書き換えなど、本文を変えるどの変更からも取り除く。
 * 変更は絵文字などのペアの片方だけを入れ替えることがあるので、入れる文字ではなく、変えたあとの本文で見る
 */
export const storableDoc: Extension = EditorState.transactionFilter.of((tr) => {
  if (!tr.docChanged) return tr;
  const removals: ChangeSpec[] = [];
  tr.changes.iterChangedRanges((_fromA, _toA, from, to) => {
    // 変えた範囲と、ペアが切れたかもしれない両隣の文字を見る。隣の文字のペアまで読まないと、切れていないペアも切れて見える
    const start = Math.max(0, from - 2);
    const text = tr.newDoc.sliceString(start, to + 2);
    for (const { index } of text.matchAll(UNSTORABLE_TEXT)) {
      const at = start + index;
      if (at >= from - 1 && at <= to) removals.push({ from: at, to: at + 1 });
    }
  });
  return removals.length === 0 ? tr : [tr, { changes: removals, sequential: true }];
});
