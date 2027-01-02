// @vitest-environment jsdom
import { renderNote } from '@knowledge/markdown';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { convertTableOffer, pasteTransactions, tableOffer } from './paste-commands';
import { richMarkdown } from './rich-markdown';
import { pastedCells } from './table-grid';
import { apply, stateOf } from './testing/marked-state';

/** 行の並び。画面に見えるとおりに、行ごとの文字を並べたもの */
type Lines = readonly string[];
/** セルの中身の HTML と、画面に見える行 */
type Inside = readonly [html: string, lines: Lines];

/** 文字を囲む要素。塊は、前後の文字と行が分かれる */
const wraps: Record<string, { block: boolean; wrap: (text: string) => string }> = {
  文字: { block: false, wrap: (text) => text },
  太字: { block: false, wrap: (text) => `<b>${text}</b>` },
  取り消し線: { block: false, wrap: (text) => `<s>${text}</s>` },
  段落: { block: true, wrap: (text) => `<p class="MsoNormal">${text}</p>\n` },
  div: { block: true, wrap: (text) => `<div>${text}</div>` },
  箇条書き: { block: true, wrap: (text) => `<ul>\n<li>${text}</li>\n</ul>` },
  引用: { block: true, wrap: (text) => `<blockquote><p>${text}</p></blockquote>` },
  塊を囲む太字: { block: true, wrap: (text) => `<b><div>${text}</div></b>` },
  塊を囲む取り消し線: { block: true, wrap: (text) => `<s><p>${text}</p></s>` },
};
const pairs = Object.entries(wraps).flatMap(([before, first]) =>
  Object.entries(wraps).map(([after, second]): [string, Inside] => [
    `${before}と${after}`,
    [
      first.wrap('山田') + second.wrap('佐藤'),
      first.block || second.block ? ['山田', '佐藤'] : ['山田佐藤'],
    ],
  ]),
);
/** 組み合わせでは出てこない分かれ方 */
const forms: Record<string, Inside> = {
  改行: ['山田<br>佐藤', ['山田', '佐藤']],
  改行で終わる段落: ['<p>山田<br></p><p>佐藤</p>', ['山田', '佐藤']],
  '改行 2 つ': ['山田<br><br>佐藤', ['山田', '', '佐藤']],
  '太字の中の改行 3 つ': ['<b>山田<br><br><br>佐藤</b>', ['山田', '', '', '佐藤']],
  コードの中の改行: ['<code>山田<br>佐藤</code>', ['山田', '佐藤']],
  '段落の中の改行 2 つ': ['<p>山田<br><br></p><p>佐藤</p>', ['山田', '', '佐藤']],
  空の段落: ['<p>山田</p><p></p><p>佐藤</p>', ['山田', '佐藤']],
  改行だけの段落: ['<p>山田</p><p><br></p><p>佐藤</p>', ['山田', '', '佐藤']],
  '3 つの項目': ['<ol><li>山田</li><li>佐藤</li><li>鈴木</li></ol>', ['山田', '佐藤', '鈴木']],
  入れ子の箇条書き: ['<ul><li>山田<ul><li>佐藤</li></ul></li></ul>', ['山田', '佐藤']],
  用語と説明: ['<dl><dt>山田</dt><dd>佐藤</dd></dl>', ['山田', '佐藤']],
  区切り線: ['山田<hr>佐藤', ['山田', '佐藤']],
  '1 つの段落': ['<p>山田</p>', ['山田']],
  折り返した段落: ['<p>山田の\n  <span>名前\n</span>と組</p>', ['山田の名前と組']],
  記号の行: ['<p>$5 [[題]]</p><p>6$ @sato</p>', ['$5 [[題]]', '6$ @sato']],
  空のセル: ['<p></p>', ['']],
  複数行のコード: ['<pre>山田\n佐藤\n</pre>', ['山田', '佐藤']],
};
const insides = { ...Object.fromEntries(pairs), ...forms };

/** 表のほかのセル。文字だけでは失われる書式があると、HTML を読む別の変換を通る */
const others = { 文字: '朝', 改行: '朝<br>夕', 下付き: 'H<sub>2</sub>O' };
/** 調べるセルを置く表。3 列の真ん中では、どの行も同じ数のタブで分かれ、運ばれた文字だけでは行の区切りと見分けられない */
const CELL = '調べるセル';
const OTHER = 'ほかのセル';
const tables: Record<string, { rows: string[][]; only?: string }> = {
  '2 列の表': {
    rows: [
      ['担当', '時間'],
      [CELL, OTHER],
    ],
  },
  '3 列の真ん中': {
    rows: [
      ['a', CELL, OTHER],
      ['b', CELL, OTHER],
    ],
  },
  縦に結合した行: { rows: [[CELL, OTHER], ['夜']] },
  // 本文では 1 行や 1 列を表にしない
  '1 行だけ': { rows: [[CELL, OTHER]], only: '升目' },
  '1 列だけ': { rows: [[OTHER], [CELL]], only: '升目' },
  '1 つだけ': { rows: [[CELL]], only: '升目' },
  '横に結合した 1 つだけ': { rows: [[CELL]], only: '升目' },
};
const fill = <T>(rows: string[][], cell: T, other: T, rest: (text: string) => T): T[][] =>
  rows.map((row) =>
    row.map((name) => (name === CELL ? cell : name === OTHER ? other : rest(name))),
  );

/** 表の形によって通る道が変わる場合だけを、2 列の表のほかでも調べる */
const shaped = new Set([
  '段落と段落',
  'divとdiv',
  '文字とdiv',
  '文字と太字',
  '記号の行',
  '空のセル',
]);

const textOf = (html: string) => {
  const cell = document.createElement('div');
  cell.innerHTML = html;
  return cell.textContent;
};
const squash = (text: string) => text.replace(/\s+/g, ' ').trim();

/** 公開した表のセルの行。改行（br）で分かれる */
function shownLines(cell: Element): string[] {
  for (const br of cell.querySelectorAll('br')) br.replaceWith('\v');
  return cell.textContent.split('\v').map(squash);
}

/** 本文に貼ったときに「表にする」を案内したかと、案内が出れば押して公開したときの、表のセルの行 */
async function published(text: string, html: string) {
  const pasted = pasteTransactions(stateOf('', tableOffer), { text, html, plain: false }, (h, t) =>
    richMarkdown(h, t, 'https://knowledge.example'),
  )?.at(-1)?.state;
  if (pasted === undefined) return null;
  const offered = pasted.field(tableOffer)?.kind === 'cells';
  const state = offered ? apply(convertTableOffer('header'), pasted) : pasted;
  const note = await renderNote(state.doc.toString(), {
    resolveTitle: () => '0190c3a2-1111-7000-8000-00000000000a',
    resolveMention: (handle) => `u-${handle}`,
  });
  const { body } = new DOMParser().parseFromString(note.html, 'text/html');
  return {
    offered,
    marks: body.querySelectorAll('td a, td math').length,
    rows: [...body.querySelectorAll('tr')].map((row) => [...row.cells].map(shownLines)),
  };
}

oracleProperty({
  id: 'pasted-cell-lines',
  owns: [
    'lib/cell-lines.ts#splitLines',
    'lib/text-paste.ts#webRows',
    'lib/text-paste.ts#cellMarkdown',
    'lib/text-paste.ts#parseCellRange',
    'lib/table-grid.ts#pastedCells',
    'lib/rich-html.ts#settleTables',
    'lib/rich-phrasing.ts#settleBreaks',
    'lib/rich-markdown.ts#cellLines',
  ],
  law: {
    statement:
      '貼った表のセルの中で、画面で行が分かれていた文字は、本文でも「表を編集」の升目でも同じ所で改行され、分かれていなかった文字はつながったまま残る。セルの行と列も変わらない。1 つのセルだけは、升目に分けずにいつもの貼り付けに任せる。本文では、行が分かれるだけの表はリンクなども残る書式つきの変換ですぐ表にし、ほかは「表にする」を案内する',
    authority:
      'issue #692 の完了条件「セルの中で行が分かれている文字は、貼ったあとも <br> で分かれる（本文と升目の両方）」、parseCellRange と pastedCells のコメント',
    limits:
      'スタイル（display: block など）だけで分けた行は対象外。見出しのあるセルは paste-table.test.ts、画像の行と見出しの中の塊は rich-markdown.test.ts で例を確かめる',
  },
  histories: Object.entries(insides).flatMap(([inside, [html, lines]]) =>
    Object.entries(others).flatMap(([other, otherHtml]) =>
      Object.entries(tables).flatMap(([table, { rows, only }]) =>
        (['本文', '升目'] as const)
          .filter((where) => only === undefined || only === where)
          .filter(() => table === '2 列の表' || shaped.has(inside))
          // コードを含む表は割り付けに使ったものとみなし、書式つきの変換では表にしない
          .filter((where) => !(inside === '複数行のコード' && other === '文字' && where === '本文'))
          .map((where) => ({ inside, html, lines, other, otherHtml, table, rows, where })),
      ),
    ),
  ),
  label: ({ inside, other, table, where }) => `${where}に${table}（${inside}、ほかは${other}）`,
  model: ({ html, lines, otherHtml, other, table, rows, where }) => {
    if (rows.flat().length === 1) return null;
    const otherLines = { 文字: ['朝'], 改行: ['朝', '夕'], 下付き: ['H_(2)O'] }[other] ?? [];
    const filled = fill<Lines>(rows, lines, otherLines, (text): Lines => [text]);
    const merged = table === '縦に結合した行';
    const shown = filled.map((row) => (merged && row.length === 1 ? [lines, ...row] : row));
    if (where === '升目') return shown;
    // 運ばれた文字だけでは、改行・取り消し線・下付き・結合が失われる
    const lost = merged || ['<br>', '<s>', '<sub>'].some((tag) => (html + otherHtml).includes(tag));
    return { offered: lost || lines.length === 1, marks: 0, rows: shown };
  },
  driver: async ({ html, lines, otherHtml, table, rows, where }, observe) => {
    const span =
      { 縦に結合した行: ' rowspan="2"', '横に結合した 1 つだけ': ' colspan="2"' }[table] ?? '';
    const cells = fill(
      rows,
      `<td${span}>${html}</td>`,
      `<td>${otherHtml}</td>`,
      (cell) => `<td>${cell}</td>`,
    );
    const source = `<table>${cells.map((row) => `<tr>${row.join('')}</tr>`).join('\n')}</table>`;
    // ブラウザーが一緒に運ぶ文字。セルをタブで、行を改行で分け、セルの中の行も改行で分ける
    const otherText = textOf(otherHtml.replace('<br>', '\n'));
    const text = fill(rows, lines.join('\n'), otherText, (cell) => cell)
      .map((row) => row.join('\t'))
      .join('\n');
    try {
      observe(
        '貼ったあと',
        where === '本文'
          ? await published(text, source)
          : (pastedCells(text, source)?.map((row) =>
              row.map((cell) =>
                cell.split('\n').map((line) => squash(line.replace(/[\\~`]/g, ''))),
              ),
            ) ?? null),
      );
    } catch (error) {
      observe('貼ったあと', { threw: String(error) });
    }
  },
  check: (_, trace, expected) =>
    differs('貼ったあと', 'セルの行', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '行の分かれ目をなくして、つなげる',
      history: { enumerated: '升目に2 列の表（段落と段落、ほかは改行）' },
      law: 'セルの行',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: (o.value as Lines[][]).map((row) => row.map((lines) => [lines.join('')])),
        })),
    },
    {
      name: 'つながっている文字まで分ける',
      history: { enumerated: '升目に2 列の表（文字と太字、ほかは文字）' },
      law: 'セルの行',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: (o.value as Lines[][]).map((row) => row.map((lines) => lines.join('').split(''))),
        })),
    },
  ],
});
