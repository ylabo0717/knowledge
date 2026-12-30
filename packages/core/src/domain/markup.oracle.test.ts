import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { markupOf, plainRange } from './markup.js';

const PARTS = ['[', ']', '](u)', '!', '\n'];
/** 部品を length 個まで並べた、すべての文字 */
const strings = (length: number): string[] =>
  length === 0 ? [''] : ['', ...strings(length - 1).flatMap((s) => PARTS.map((p) => s + p))];

/** [[題]] はノートの題のリンクで、別の決まりで外すので除く */
const isNoteLink = (text: string) => /\[\[.*\]\]/.test(text);

/** [ を行き先の前に探す長さの境目。行き先が続くとき、離れているとき、前の行き先の [ が残るとき */
const distant = [298, 299, 300, 301, 700].flatMap((n) => {
  const gap = 'x'.repeat(n);
  return [
    `[${gap}](u)`,
    `![${gap}](u)`,
    `[[a](u)${gap}](u)`,
    `[${gap}[a](u)](u)`,
    `[a](u)${gap}[b](u)`,
    `]${gap}](u)[c](u)`,
  ];
});

const texts = [...new Set(strings(5))].filter((text) => !isNoteLink(text)).concat(distant);

oracleProperty({
  id: 'link-openings',
  owns: ['src/domain/markup.ts#linkOpenings'],
  law: {
    statement:
      'リンクと画像の行き先を外すとき、同じ行の 300 文字前までにある、対になる [（画像なら ![）も外す。対のない角かっこは文字として残す。',
    authority: 'plainRange と LINK_TEXT_MAX のコメント',
    limits:
      '部品 5 種類を 5 つまで並べた文字と、300 文字の境目。[[題]] と、手間が長さに比例することは調べない（search.bench.ts で測る）。',
  },
  histories: texts.flatMap((text) => [
    { text, start: 0, end: text.length },
    // 抜粋の範囲が、リンクの途中で始まる・終わるとき
    { text, start: 1, end: Math.max(1, text.length - 2) },
  ]),
  label: ({ text, start, end }) => `${start}-${end} ${JSON.stringify(text)}`,
  model: ({ text, start, end }) => {
    const removed = new Set<number>();
    for (let at = text.indexOf('](u)'); at >= 0; at = text.indexOf('](u)', at + 1)) {
      for (let i = at; i < at + 4; i++) removed.add(i);
      // 間の角かっこがすべて対になっている [ のうち、いちばん近いもの
      for (let from = at - 1; from >= Math.max(0, at - 300); from--) {
        if (text[from] !== '[') continue;
        let inside = text.slice(from + 1, at);
        if (inside.includes('\n')) break;
        inside = inside.replace(/[^[\]]/g, '');
        while (inside.includes('[]')) inside = inside.replace('[]', '');
        if (inside !== '') continue;
        removed.add(from);
        if (text[from - 1] === '!') removed.add(from - 1);
        break;
      }
    }
    return [...text].filter((_, i) => i >= start && i < end && !removed.has(i)).join('');
  },
  driver: ({ text, start, end }, observe) => {
    try {
      observe('文字', plainRange(text, { start, end }, start, [], markupOf(text)).text);
    } catch (error) {
      observe('文字', `例外: ${String(error)}`);
    }
  },
  check: (_, trace, expected) =>
    differs('文字', '対になる [ だけを外す', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '対になる [ を残す',
      history: { enumerated: '0-5 "[](u)"' },
      law: '対になる [ だけを外す',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: `[${String(o.value)}` })),
    },
  ],
});
