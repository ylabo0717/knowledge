import { EditorSelection, type EditorState } from '@codemirror/state';
import { renderNote } from '@knowledge/markdown';
import { describe, expect, it } from 'vitest';
import { filesTarget } from './file-paste';
import { stateOf } from './testing/marked-state';
import { parsed } from './testing/parsed-state';

const ROWS = ['| h1 | h2 |', '| --- | --- |', '| a1 | a2 |', '| b1 | b2 |', '| c1 | c2 |'];
/** 前文と空行のあとに表を置くので、表は 3 行目から */
const FIRST_LINE = 3;
const HEAD_LINES = 2;

const TABLES = {
  両端に縦棒がある表: ROWS,
  両端に縦棒がない表: ROWS.map((row) => row.slice(2, -2)),
};
const WRAPS: Record<string, (row: string, index: number) => string> = {
  '': (row) => row,
  引用の中の: (row) => `> ${row}`,
  リストの中の: (row, index) => (index === 0 ? '- ' : '  ') + row,
  引用のリストの中の: (row, index) => (index === 0 ? '> - ' : '>   ') + row,
  字下げした: (row) => ` ${row}`,
};

/** カーソルを置く所と、選ぶ範囲のすべて。複数の行を選ぶのは、行の頭から、行の終わりか次の行の頭まで。見出しと区切りの行は消さない */
function* selectionsIn({ doc }: EditorState): Generator<{ from: number; to: number }> {
  const lines = ROWS.map((_, index) => doc.line(FIRST_LINE + index));
  const start = doc.line(FIRST_LINE).from;
  const end = doc.line(FIRST_LINE + ROWS.length - 1).to + 1;
  for (let from = start; from <= end; from++) {
    yield { from, to: from };
    const line = doc.lineAt(from);
    if (line.number < FIRST_LINE + HEAD_LINES) continue;
    for (const { to } of lines) {
      if (from !== line.from && to > line.to) continue;
      if (to > from) yield { from, to };
      if (to >= from) yield { from, to: to + 1 };
    }
  }
}

/** 選んだ範囲に触れていない行のセル */
const cellsOutside = ({ doc }: EditorState, { from, to }: { from: number; to: number }) =>
  ROWS.flatMap((row, index) => {
    const line = doc.line(FIRST_LINE + index);
    const touched =
      from === to ? from >= line.from && from <= line.to : line.from < to && line.to > from;
    return touched ? [] : (row.match(/[habc]\d/g) ?? []);
  });

describe('表とそのそばに画像を 2 枚貼る（カーソルと選択のすべての位置）', () => {
  it.each(
    Object.entries(TABLES).flatMap(([table, rows]) =>
      Object.entries(WRAPS).map(([place, wrap]) => ({ name: place + table, rows: rows.map(wrap) })),
    ),
  )('$name で、公開した表のほかの行が残り、画像が 2 枚とも出る', async ({ rows }) => {
    // 貼った結果が同じになる位置は多いので、変換は 1 度だけにする
    const rendered = new Map<string, Promise<{ images: number; table: string }>>();
    const render = (markdown: string) => {
      const known = rendered.get(markdown);
      if (known !== undefined) return known;
      const result = renderNote(markdown).then(({ html }) => ({
        images: html.match(/<img/g)?.length ?? 0,
        table: /<table>[\s\S]*?<\/table>/.exec(html)?.[0] ?? '',
      }));
      rendered.set(markdown, result);
      return result;
    };
    const problems: unknown[] = [];
    const body = `前文\n\n${rows.join('\n')}\n\n後の文`;
    const state = stateOf(body);
    for (const range of selectionsIn(state)) {
      const selected = parsed(
        state.update({ selection: EditorSelection.single(range.from, range.to) }).state,
      );
      const { at, to, prefix, separator } = filesTarget(selected, range);
      const pasted = `${body.slice(0, at)}${prefix}![](/files/x.png)${separator}![](/files/y.png)${body.slice(to)}`;
      const { images, table } = await render(pasted);
      const lost = cellsOutside(state, range).filter((cell) => !table.includes(cell));
      if (images !== 2 || lost.length > 0) problems.push({ range, pasted, images, lost });
    }
    expect(problems).toEqual([]);
  });
});
