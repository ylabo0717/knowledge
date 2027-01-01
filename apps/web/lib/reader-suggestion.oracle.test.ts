// @vitest-environment jsdom
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { passageIn } from './body-quote';
import { suggestedPassage } from './reader-suggestion';

/** 選ぶ文。本文には 1 か所だけ置く */
const TEXT = '直したい文';
const PLACES = {
  段落: `<p>前${TEXT}後</p>`,
  リストの項目: `<ul>\n<li>前${TEXT}後</li>\n</ul>`,
  引用の中の段落: `<blockquote>\n<p>前${TEXT}後</p>\n</blockquote>`,
  '改行のある段落の 1 行': `<p>上の行<br>\n前${TEXT}後<br>\n下の行</p>`,
  見出し: `<h2>前${TEXT}後</h2>`,
  表: `<table><tbody><tr><td>前${TEXT}後</td></tr></tbody></table>`,
  コード: `<pre><code>前${TEXT}後</code></pre>`,
  文の中のコード: `<p>前<code>${TEXT}</code>後</p>`,
  リンク: `<p>前<a href="/a">${TEXT}</a>後</p>`,
  太字: `<p>前<strong>${TEXT}</strong>後</p>`,
  太字をまたぐ: '<p>前直し<strong>たい</strong>文後</p>',
  '2 つの段落をまたぐ': '<p>前直し</p>\n<p>たい文後</p>',
  脚注: `<section data-footnotes><ol>\n<li>\n<p>前${TEXT}後</p>\n</li>\n</ol></section>`,
} as const;
type Place = keyof typeof PLACES;
/** 文字だけが並ぶ、1 つの段落か項目 */
const PLAIN: readonly Place[] = ['段落', 'リストの項目', '引用の中の段落', '改行のある段落の 1 行'];

/** 選ぶ段落の外にある本文。近いものから並べる */
const AROUND = {
  なし: { html: '', text: '' },
  短い段落: { html: '<p>隣</p>', text: '隣' },
  長い段落: { html: `<p>${'隣の長い段落。'.repeat(10)}</p>`, text: '隣の長い段落。'.repeat(10) },
} as const;
const EDGES = ['', '前', ' '] as const;
interface Given {
  place: Place;
  around: keyof typeof AROUND;
  /** 段落の中で、選んだ文の前後にある文字 */
  before: (typeof EDGES)[number];
  after: (typeof EDGES)[number];
}
const histories: Given[] = [
  ...(Object.keys(PLACES) as Place[]).map(
    (place): Given => ({ place, around: '短い段落', before: '前', after: '前' }),
  ),
  ...(Object.keys(AROUND) as Given['around'][]).flatMap((around) =>
    EDGES.flatMap((before) =>
      EDGES.map((after): Given => ({ place: '段落', around, before, after })),
    ),
  ),
];
/** 前後に送る文字の数 */
const CONTEXT = 32;
const model = ({ place, around, before, after }: Given) => {
  if (!PLAIN.includes(place)) return null;
  const line = place === '改行のある段落の 1 行';
  const outside = AROUND[around].text;
  const prefix = (outside && `${outside}\n`) + (line ? '上の行\n' : '') + before;
  const suffix = after + (line ? '\n下の行' : '') + (outside && `\n${outside}`);
  return {
    exact: TEXT,
    prefix: prefix.trim() === '' ? '' : prefix.slice(-CONTEXT),
    suffix: suffix.trim() === '' ? '' : suffix.slice(0, CONTEXT),
  };
};

function choose({ place, around, before, after }: Given) {
  const body = document.createElement('div');
  const { html } = AROUND[around];
  body.innerHTML = [html, PLACES[place].replace('前', before).replace('後', after), html]
    .filter((part) => part !== '')
    .join('\n');
  const nodes: Text[] = [];
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) nodes.push(walker.currentNode as Text);
  const from = nodes.find(({ data }) => data.includes('直し')) as Text;
  const to = nodes.find(({ data }) => data.includes('文') && !data.includes('。')) as Text;
  const range = document.createRange();
  range.setStart(from, from.data.indexOf('直し'));
  range.setEnd(to, to.data.indexOf('文') + 1);
  const passage = passageIn(body, range);
  return passage && suggestedPassage(passage);
}

oracleProperty({
  id: 'reader-suggestion-passage',
  owns: ['lib/reader-suggestion.ts#suggestedPassage'],
  law: {
    statement:
      '修正を提案できるのは、1 つの段落かリストの項目の、装飾やリンクのない 1 か所の文だけ。前後の文字は選んだ所のとおりに添え、本文の端まで空白しかなければ空にする。',
    authority:
      'knowledge の issue #207（読者が選んだ文の前後と対象を示す）と API の契約（prefix と suffix を空にするのは本文の先頭と末尾だけ）',
    limits:
      '本文の HTML は代表の形。本物の変換の結果で API が受け取ることは、E2E と verify-knowledge の手順で確かめる。',
  },
  histories,
  label: ({ place, around, before, after }) =>
    `${place}、隣は${around}、「${before}」と「${after}」の間`,
  model,
  driver: (given, observe) => {
    let chosen: unknown;
    try {
      chosen = choose(given);
    } catch (error) {
      chosen = String(error);
    }
    observe('選んだ文', chosen);
  },
  check: (_, trace, expected) => differs('選んだ文', '送る文', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '直せない所でも送る',
      history: { enumerated: '見出し、隣は短い段落、「前」と「前」の間' },
      law: '送る文',
      corrupt: () => [{ checkpoint: '選んだ文', value: { exact: TEXT, prefix: '', suffix: '' } }],
    },
    {
      name: '本文の端の空白をそのまま送る',
      history: { enumerated: '段落、隣はなし、「 」と「 」の間' },
      law: '送る文',
      corrupt: () => [{ checkpoint: '選んだ文', value: { exact: TEXT, prefix: ' ', suffix: ' ' } }],
    },
  ],
});
