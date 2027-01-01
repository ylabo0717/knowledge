import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import type { Nodes as HastNodes } from 'hast';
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
  逃がした番号と名前のある行: '\n\\#1と\\@a\n',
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
    'src/text-blocks.ts#refsIn',
    'src/text-blocks.ts#linesIn',
    'src/text-blocks.ts#linesOf',
  ],
  law: {
    statement:
      '本文の段落のうち、文字のまま画面に出る所だけを、原文の位置で返す。装飾・リンク・番号・名前・URL・コードなどの中と、段落でない所は返さない。返した所の文字を替えると、読む画面でもその文字だけが替わる。',
    authority: 'issue #207（修正提案は、確かめた 1 か所だけを書き換える）',
    limits:
      '段落の中に並べる 23 種類の書き方を、手前の書き方を替えて 4 つまで。見出しの文字は text-blocks.test.ts で確かめる。',
  },
  histories,
  label: ({ place, pieces }: Input) => `${place}: ${pieces.join('・')}`,
  model: (input) => written(input).plain,
  driver: async (input, observe) => {
    const { body } = written(input);
    try {
      const found = textBlocks(body).blocks.flatMap(({ plain }) => plain);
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

/** 段落のほかの、本文に並べる書き方と、画面に出ると分かる文字 */
const BLOCKS: Record<string, [markdown: string, known: string]> = {
  見出し: ['## 見出し **強い** #12', '見出し強い'],
  下線の見出し: ['下線の見出し\n===', '下線の見出し'],
  表: ['| 列 | **太** |\n| --- | --- |\n| 値 a | `b` |', '列太値ab'],
  コード: ['```ts\nconst a = 1;\n\n終わり\n```', 'consta=1;終わり'],
  名前のあるコード: ['```ts:名前.ts\nconst b = 2;\n```', 'constb=2;'],
  字下げのコード: ['    字下げ\n    続き', '字下げ続き'],
  図: ['```mermaid\ngraph TD;\nA-->B;\n```', ''],
  数式: ['$$\nx + y\n$$', ''],
  キャプションのある画像: ['![代わりの文](https://example.com/a.png)\n*説明の文*', '説明の文'],
  折りたたみ: [':::details 題の文\n中の文\n:::', '中の文'],
  題のない折りたたみ: [':::details\n中の文\n:::', '中の文'],
  メッセージ: [':::message\n補足の文\n:::', '補足の文'],
  リスト: ['- [ ] する\n- **した**\n  1. 中の項目', 'するした中の項目'],
  引用: ['> 引用の文\n> 続き', '引用の文続き'],
  区切り線: ['---', ''],
  升目の多い表: ['| あ |\n| - |\n| い | 出ない |\n|', 'あい'],
  逃がした記号: ['# \\#1\n\n\\@a と *\\#2*', '#1@aと#2'],
  名前を変えたファイル: ['[仕様書](/files/01890000-0000-7000-8000-000000000001/a.pdf)', ''],
  記号で書いた名前のファイル: [
    '[資料.pdf](/files/01890000-0000-7000-8000-000000000001/%E8%B3%87%E6%96%99.pdf)',
    '',
  ],
  参照のファイル: ['[別の名][f]\n\n[f]: /files/01890000-0000-7000-8000-000000000001/a.pdf', ''],
  動画: ['https://www.youtube.com/watch?v=abcdefghijk', ''],
  動画の埋め込みコード: [
    '<iframe src="https://www.youtube.com/embed/abcdefghijk" title="題"></iframe>',
    '',
  ],
  HTML: ['<div>\n箱の中\n</div>', ''],
  ファイル: ['[資料.pdf](/files/01890000-0000-7000-8000-000000000001/資料.pdf)', ''],
  脚注: ['注のある文[^1]\n\n[^1]: 注の文', '注のある文'],
};
const blocks = Object.keys(BLOCKS);
const documents = [
  ...histories.map((input) => ({
    label: `${input.place}: ${input.pieces.join('・')}`,
    body: written(input).body,
    known: null,
  })),
  ...blocks.flatMap((a) =>
    blocks.map((b) => {
      const [first, known] = BLOCKS[a] ?? ['', ''];
      // 脚注を 2 回書くと、あとの定義は読まれない
      const [second, rest] = (a === '脚注' && b === a ? null : BLOCKS[b]) ?? ['', ''];
      return {
        label: `${a}・${b}`,
        body: [first, '間の文', second, '終わりの文'].join('\n\n'),
        known: `${known}間の文${rest}終わりの文`,
      };
    }),
  ),
];
const withoutSpaces = (text: string) => text.replace(/\s/g, '');

/** 画面が本文の文字として読まない、変換した HTML の所 */
const SKIPPED = [
  ...['mermaid', 'sr-only', 'details-untitled'],
  ...['note-card-slot', 'file-card-slot', 'file-embed-slot', 'external-video-slot'],
];

/** 読む画面の本文の文字として、画面が読むもの（apps/web/lib/body-quote.ts の readBodyText と同じものを除く） */
async function readText(body: string): Promise<string> {
  let text = '';
  const read = (node: HastNodes) => {
    if (node.type === 'text') text += node.value;
    if (!('children' in node)) return;
    if (node.type === 'element') {
      const { className, dataFootnoteRef, dataFootnoteBackref } = node.properties;
      const classes = Array.isArray(className) ? className : [];
      if (dataFootnoteRef !== undefined || dataFootnoteBackref !== undefined) return;
      if (['button', 'svg'].includes(node.tagName)) return;
      if (SKIPPED.some((name) => classes.includes(name))) return;
    }
    node.children.forEach(read);
  };
  read(fromHtml((await renderNote(body)).html, { fragment: true }));
  return withoutSpaces(text);
}

oracleProperty({
  id: 'shown-text',
  owns: [
    'src/index.ts#textBlocks',
    'src/text-blocks.ts#paragraphsIn',
    'src/text-blocks.ts#mayBeCard',
    'src/escaped-marks.ts#restoreMarks',
    'src/text-blocks.ts#leafParts',
    'src/text-blocks.ts#textParts',
    'src/text-blocks.ts#linesIn',
  ],
  law: {
    statement:
      '画面に出る文字を、読む画面と同じ順に、余りも抜けもなく返す。決められない所だけを null にし、違う文字を返さない。段落の文字は、書いた所を返す。',
    authority: 'issue #207（読者が画面で選んだ 1 か所を、推測せずに決める）',
    limits:
      '段落の中の書き方の並びと、25 種類の塊を 2 つずつ。空白の違いは見ない。リンク先のカードと、画面が足す部品は画面の側の検査で確かめる。',
  },
  histories: documents,
  label: ({ label }) => label,
  model: ({ known }) => known,
  driver: async ({ body }, observe) => {
    const page = await readText(body);
    const { shown: parts, blocks: paragraphs } = textBlocks(body);
    const texts = parts.map((part) =>
      part === null
        ? null
        : withoutSpaces(typeof part === 'string' ? part : body.slice(part.start, part.end)),
    );
    // null の所を好きな長さの文字とみなして、画面の文字の初めから終わりまで合わせる
    let ends = new Set([0]);
    for (const text of texts) {
      const next = new Set<number>();
      for (const end of ends) {
        if (text === null) for (let i = end; i <= page.length; i++) next.add(i);
        else if (page.startsWith(text, end)) next.add(end + text.length);
      }
      ends = next;
    }
    observe('画面', ends.has(page.length) ? '同じ' : { page, texts });
    observe('分かる文字', texts.join(''));
    const ranges = parts.filter((part) => part !== null && typeof part === 'object');
    observe('段落', JSON.stringify(ranges) === JSON.stringify(paragraphs.flatMap((p) => p.plain)));
  },
  check: (_, [page, texts, ranges], known) =>
    differs('画面', '画面と同じ文字', page?.value, '同じ') ??
    (known === null ? null : differs('分かる文字', '分かる文字を返す', texts?.value, known)) ??
    differs('段落', '段落の文字は書いた所', ranges?.value, true) ??
    pass,
  calibrations: [
    {
      name: '見出しの文字が抜ける',
      history: { enumerated: '見出し・見出し' },
      law: '画面と同じ文字',
      corrupt: ([, ...rest]) => [{ checkpoint: '画面', value: { texts: ['間の文'] } }, ...rest],
    },
  ],
});
