import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import { fromHtml } from 'hast-util-from-html';
import { visit } from 'unist-util-visit';
import { renderNote, textBlocks } from './index.js';

/** 段落の中に並べるもの。「」で囲んだ所だけが、そのまま画面に出る文字（「」は書かない） */
const PIECES = {
  日本語: '「漢字かな」',
  英数字: '「英 ab 12 字」',
  絵文字: '「🍣と𠮷」',
  // 記法にならない記号は文字のまま
  記号: '「記号 C#4 と a_b と 2 * 3 と [x] と "」',
  太字: '**強い**',
  リンク: '[文字](/a)',
  参照のリンク: '[文字][名前]',
  内部リンク: '[[題]]',
  番号: '「の」#12',
  名前: '「と」@yamada',
  番号と名前でない: '「##7@a@b」',
  URL: '「は、」https://example.com/a?b=1#c「。」',
  角かっこの中のURL: '「前[」https://example.com/a「。」',
  メール: '「へ」a@example.com「。」',
  コード: '`x`',
  数式: '$x$',
  HTML: '<b>「中」</b>',
  HTMLのコメント: '「あ」<!-- 見えない -->',
  逃がした記号のある行: '\n逃がし\\*\n',
  文字参照のある行: '\n&amp;\n',
  改行: '\n「行の頭」',
  強い改行: '  \n「行の頭」',
} satisfies Record<string, string>;
type Piece = keyof typeof PIECES;

/** 段落を置く所。行を本文にし、段落として読むかを返す */
const PLACES = {
  そのまま: { lines: (text: string) => text, reads: true },
  見出しの下: { lines: (text: string) => `# 前\n\n## 節 #12\n\n${text}`, reads: true },
  引用: { lines: (text: string) => `> ${text.replaceAll('\n', '\n> ')}`, reads: true },
  リスト: {
    lines: (text: string) => `- 前の項目\n- ${text.replaceAll('\n', '\n  ')}`,
    reads: true,
  },
  アコーディオン: { lines: (text: string) => `:::details 題\n${text}\n:::`, reads: true },
  脚注: {
    lines: (text: string) => `参照[^1]\n\n[^1]: ${text.replaceAll('\n', '\n    ')}`,
    reads: false,
  },
  コードの囲み: { lines: (text: string) => `\`\`\`\n${text}\n\`\`\``, reads: false },
} satisfies Record<string, { lines: (text: string) => string; reads: boolean }>;
type Place = keyof typeof PLACES;

interface Input {
  place: Place;
  pieces: Piece[];
}
const pieces = Object.keys(PIECES) as Piece[];
const places = Object.keys(PLACES) as Place[];
/** 手前に置く書き方。後ろの書き方の読まれ方を変えうるもの */
const BEFORE = ['日本語', '太字', '番号', 'URL', 'HTML', '逃がした記号のある行', '改行'] as const;
const histories: Input[] = [
  ...pieces.flatMap((piece) =>
    places.map((place) => ({
      place,
      pieces: ['日本語' as const, piece, '日本語' as const, piece],
    })),
  ),
  ...BEFORE.flatMap((before) =>
    pieces
      // 同じ印を並べると、まとめて 1 つの印になる
      .filter((piece) => piece !== '太字' || piece !== before)
      .map((piece) => ({ place: 'そのまま' as const, pieces: [before, piece] })),
  ),
];

/** 本文と、そのまま画面に出るはずの所。続く文字は、間に記法も改行もなければ 1 つになる */
function written({ place, pieces }: Input): { body: string; plain: [number, number][] } {
  const { lines, reads } = PLACES[place];
  const [first = '', ...rest] = pieces.map((name) => PIECES[name]);
  // 行の頭の空白は、記法でも文字でもなく捨てられる
  const marked = lines([first.replace(/^\s+/, ''), ...rest].join('').trimEnd());
  const body = `${marked.replace(/[「」]/g, '')}\n\n[名前]: https://example.com/r`;
  if (!reads) return { body, plain: [] };
  const plain: [number, number][] = [];
  let at = 0;
  let open = -1;
  for (const char of marked.replaceAll('」「', '').split('')) {
    if (char === '「') open = at;
    else if (char === '」') plain.push([open, at]);
    else at++;
  }
  return { body, plain };
}

/** 読む画面に出る文字 */
async function shown(body: string): Promise<string> {
  let text = '';
  visit(fromHtml((await renderNote(body)).html, { fragment: true }), (node) => {
    if (node.type === 'text') text += node.value;
    else if (node.type === 'element' && node.tagName === 'br') text += '\n';
  });
  return text;
}

/** 記法にならない、本文にない文字 */
const MARK = '〇';

oracleProperty({
  id: 'plain-text-in-paragraphs',
  owns: [
    'src/index.ts#textBlocks',
    'src/text-blocks.ts#paragraphsIn',
    'src/text-blocks.ts#plainIn',
    'src/text-blocks.ts#refsIn',
    'src/text-blocks.ts#plainLines',
    'src/text-blocks.ts#linesOf',
  ],
  law: {
    statement:
      '本文の段落のうち、文字のまま画面に出る所だけを、原文の位置で返す。装飾・リンク・番号・名前・URL・コードなどの中と、段落でない所は返さない。返した所の文字を替えると、読む画面でもその文字だけが替わる。',
    authority: 'issue #207（修正提案は、確かめた 1 か所だけを書き換える）',
    limits:
      '段落の中に並べる 22 種類の書き方を、手前の書き方を替えて 4 つまで。見出しの文字は text-blocks.test.ts で確かめる。',
  },
  histories,
  label: ({ place, pieces }: Input) => `${place}: ${pieces.join('・')}`,
  model: (input) => written(input).plain,
  driver: async (input, observe) => {
    const { body } = written(input);
    try {
      const found = textBlocks(body).flatMap(({ plain }) => plain);
      observe(
        '文字',
        found.map(({ start, end }) => [start, end]),
      );
      const olds = found.map(({ start, end }) => body.slice(start, end));
      const marked = found.reduceRight(
        (text, { start, end }) => text.slice(0, start) + MARK.repeat(end - start) + text.slice(end),
        body,
      );
      observe('替えた画面', {
        before: await shown(body),
        after: await shown(marked),
        olds: olds.join(''),
      });
    } catch (error) {
      observe('文字', String(error));
    }
  },
  check: ({ place }, trace, expected) => {
    const [found, change] = trace;
    // 前に置いた項目と、脚注を参照する段落も文字なので、確かめる段落の分だけを比べる
    const others = place === 'リスト' || place === '脚注' ? 1 : 0;
    const ranges = Array.isArray(found?.value) ? found.value.slice(others) : found?.value;
    const wrong = differs('文字', '文字の所だけを返す', ranges, expected);
    if (wrong) return wrong;
    const { before = '', after = '', olds = '' } = (change?.value ?? {}) as Record<string, string>;
    let next = 0;
    const restored = after.replaceAll(MARK, () => olds[next++] ?? MARK);
    if (restored !== before || next !== olds.length) {
      return violation('替えた画面', `${before} → ${after}`, 'そこだけが替わる');
    }
    return pass;
  },
  calibrations: [
    {
      name: '太字の中も文字とみなす',
      history: { enumerated: 'そのまま: 日本語・太字' },
      law: '文字の所だけを返す',
      corrupt: ([found, ...changes]) => [
        { checkpoint: '文字', ...found, value: [[2, 4]] },
        ...changes,
      ],
    },
    {
      name: '替えると、ほかの所も替わる',
      history: { enumerated: 'そのまま: 日本語・日本語' },
      law: 'そこだけが替わる',
      corrupt: (trace) =>
        trace.map((o) =>
          o.checkpoint === '替えた画面'
            ? {
                ...o,
                value: { before: '漢字', after: `${MARK}${MARK}。`, olds: '漢字' },
              }
            : o,
        ),
    },
  ],
});
