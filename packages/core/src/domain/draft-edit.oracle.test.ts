import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { type DraftEdit, editBody } from './draft-edit.js';

/** 本文の行。見出しは「#…」で始まる行だけにする（コードの中の見出し風の行を除くのは、本文から見出しを取り出す側の役目） */
const LINES = ['# a', '## b', 'x', 'xx', ''];
const lists = (length: number): string[][] =>
  length === 0
    ? [[]]
    : [[], ...lists(length - 1).flatMap((l) => LINES.map((line) => [...l, line]))];
const bodies = [...new Set(lists(4).map((lines) => lines.join('\n')))];

/** n 番目の見出しのアンカーは、同じ題があっても重ならないよう番号にする */
const headingsOf = (body: string) =>
  [...body.matchAll(/^(#+) (.*)$/gm)].map((m, n) => ({
    depth: m[1]?.length ?? 0,
    text: m[2] ?? '',
    anchor: String(n),
    offset: m.index,
  }));

const edits: DraftEdit[] = [undefined, '0', '1', '9'].flatMap((heading) => [
  ...['x', '\n', '# a'].flatMap((oldText) =>
    ['y', ''].map((newText) => ({ heading, oldText, newText })),
  ),
  ...(heading === undefined
    ? []
    : ['# c\ny', '# c\n\n', ''].map((newText) => ({ heading, newText }))),
]);

oracleProperty({
  id: 'draft-edit',
  owns: ['src/domain/draft-edit.ts#editBody'],
  law: {
    statement:
      '指定した節か、その中に 1 か所だけある旧文だけを書き換え、ほかの行は変えない（節をまるごと替えて次の見出しとつながるところにだけ、空行を足す）。見出しがない、旧文がない、2 か所以上あるときは、理由を返して何も変えない。',
    authority: '#227（動作の表と受け入れ条件）',
    limits:
      '見出しは # で始まるものだけ。下線の見出しと大きさの上限は別のテストで確かめる。5 種類の行を 4 行まで並べた本文。本文から見出しを取り出す処理は別のテストで確かめる。',
  },
  histories: bodies.flatMap((body) => edits.map((edit) => ({ body, edit }))),
  label: ({ body, edit }) => `${JSON.stringify(body)} ${JSON.stringify(edit)}`,
  // 文字の位置ではなく行の並びで節を決める
  model: ({ body, edit: { heading, oldText, newText } }) => {
    const lines = body.split('\n');
    const depth = (line: string) => /^#+(?= )/.exec(line)?.[0].length ?? 9;
    let from = 0;
    let to = lines.length;
    if (heading !== undefined) {
      const at = lines.flatMap((line, i) => (depth(line) < 9 ? [i] : []))[Number(heading)];
      if (at === undefined) return 'heading_not_found';
      from = at;
      const next = lines.findIndex((line, i) => i > at && depth(line) <= depth(lines[at] ?? ''));
      to = next < 0 ? lines.length : next;
    }
    const before = lines.slice(0, from).map((line) => `${line}\n`);
    // 節のあとに行が続けば、節の終わりの改行も節に入る
    const section = lines.slice(from, to).join('\n') + (to < lines.length ? '\n' : '');
    const after = lines.slice(to).join('\n');
    let result: string;
    if (oldText !== undefined) {
      const starts = [...section].flatMap((_, i) => (section.startsWith(oldText, i) ? [i] : []));
      const [start] = starts;
      if (start === undefined) return 'text_not_found';
      if (starts.length > 1) return 'text_not_unique';
      result = section.slice(0, start) + newText + section.slice(start + oldText.length);
    } else {
      const kept = /\n*$/.exec(section)?.[0] ?? '';
      // 節のあとに見出しが続くなら、間に空行を 1 つは置く
      const blank = after === '' ? kept : kept.padEnd(2, '\n');
      result = newText === '' ? '' : newText.trimEnd() + blank;
    }
    return before.join('') + result + after;
  },
  driver: ({ body, edit }, observe) => {
    try {
      const result = editBody(body, headingsOf(body), edit);
      observe('本文', typeof result === 'string' ? result : result.body);
      if (typeof result !== 'string') {
        observe('範囲', result.body.slice(result.changed.start, result.changed.end));
      }
    } catch (error) {
      observe('本文', String(error));
    }
  },
  check: ({ edit }, trace, expected) =>
    differs('本文', '書き換えた本文', trace[0]?.value, expected) ??
    (trace[1] === undefined
      ? undefined
      : differs(
          '範囲',
          '書き換えた範囲',
          trace[1].value,
          edit.oldText === undefined ? edit.newText.trimEnd() : edit.newText,
        )) ??
    pass,
  calibrations: [
    {
      name: '同じ文が 2 か所あるのに、最初の 1 つを替える',
      history: { enumerated: '"x\\nx" {"oldText":"x","newText":"y"}' },
      law: '書き換えた本文',
      corrupt: () => [{ checkpoint: '本文', value: 'y\nx' }],
    },
    {
      name: '書き換えた範囲を 1 文字ずらす',
      history: { enumerated: '"x" {"oldText":"x","newText":"y"}' },
      law: '書き換えた範囲',
      corrupt: () => [
        { checkpoint: '本文', value: 'y' },
        { checkpoint: '範囲', value: '' },
      ],
    },
  ],
});
