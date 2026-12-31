import { markdown } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { expect, it, vi } from 'vitest';
import { treeSoFar } from './lib/syntax-tree';

it('機械がどれだけ遅くても、エディターは本文を変えた時点で終わりまで構文を読み終えている', () => {
  // 見るたびに 1 分進む時計。時間で打ち切る読み方なら、1 段落しか読めない
  let now = 0;
  vi.spyOn(Date, 'now').mockImplementation(() => (now += 60_000));
  const opened = EditorState.create({ doc: '一\n\n二\n\n# 三', extensions: markdown() });
  expect(treeSoFar(opened).length).toBe(opened.doc.length);
  const { state } = opened.update({ changes: { from: 0, insert: '# 初め\n\n' } });
  expect(treeSoFar(state).length).toBe(state.doc.length);
});
