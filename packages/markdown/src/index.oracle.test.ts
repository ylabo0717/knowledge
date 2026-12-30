import { oracleProperty, pass, violation } from '@tanstack/oracles';
import { HEADING_MAX_LENGTH, renderNote } from './index.js';

interface Input {
  name: string;
  /** 見出しの文字。上から順に書く */
  headings: string[];
}

interface Rendered {
  headings: { text: string; anchor: string }[];
  ids: string[];
  contexts: ({ text: string; anchor: string } | null | undefined)[];
}

const LIMIT = HEADING_MAX_LENGTH;
const texts = [
  '手順',
  'a'.repeat(LIMIT - 1),
  'a'.repeat(LIMIT),
  'a'.repeat(LIMIT + 1),
  `${'a'.repeat(LIMIT)}-1`,
  'a'.repeat(LIMIT * 5),
  `${'a'.repeat(LIMIT - 1)}𠮷野`,
  `__${'a'.repeat(LIMIT)}`,
];
const histories: Input[] = texts.flatMap((first) =>
  texts.map((second) => ({
    name: `${first.length} 文字と ${second.length} 文字（${second.slice(0, 2)}）`,
    headings: [first, second, first],
  })),
);
const noteId = (i: number) => `00000000-0000-4000-8000-00000000000${i}`;

const isLoneSurrogate = (text: string) => /\p{Surrogate}/u.test(text);

oracleProperty({
  id: 'heading-copies',
  owns: ['src/index.ts#rehypeHeadingAnchors'],
  law: {
    statement:
      '目次とリンクのまわりに写す見出しは、上限までは原文のまま、超えたら原文の先頭と「…」になる。アンカーは重ならず、本文の id と同じで、写しの長さは本文の見出しの長さによらない。',
    authority: 'HEADING_MAX_LENGTH のコメント、CLAUDE.md の「計算の手間に上限があること」',
    limits: '最上位の見出し 3 つ。見出しの中の強調・画像・脚注は index.test.ts で確かめる。',
  },
  histories,
  label: (input) => input.name,
  model: ({ headings }: Input) => headings,
  driver: async ({ headings }, observe) => {
    const body = headings.map((text, i) => `# ${text}\n\n[参照](/notes/${noteId(i)})`).join('\n\n');
    try {
      const r = await renderNote(body);
      observe('変換', {
        headings: r.headings.map(({ text, anchor }) => ({ text, anchor })),
        ids: [...r.html.matchAll(/<h1 id="([^"]*)"/g)].map((m) => m[1] ?? ''),
        contexts: headings.map((_, i) => r.linkContexts.get(noteId(i))?.heading),
      });
    } catch (error) {
      observe('変換', { error: String(error) });
    }
  },
  check: (_, trace, expected) => {
    const value = trace[0]?.value as Rendered | { error: string } | undefined;
    if (value === undefined || 'error' in value) return violation('変換', '変換できない', 'copies');
    if (value.headings.length !== expected.length) {
      return violation('変換', '見出しの数が違う', 'copies');
    }
    for (const [i, full] of expected.entries()) {
      const { text, anchor } = value.headings[i] ?? { text: '', anchor: '' };
      const copied = text.endsWith('…') ? text.slice(0, -1) : text;
      const complete = full.length <= LIMIT;
      if (complete ? text !== full : !text.endsWith('…') || !full.startsWith(copied)) {
        return violation('変換', `見出し ${i} の文字が原文と合わない`, 'copies');
      }
      if (!complete && (copied.length > LIMIT || copied.length < LIMIT - 1)) {
        return violation('変換', `見出し ${i} の写しの長さが上限と合わない`, 'copies');
      }
      if (isLoneSurrogate(text) || isLoneSurrogate(anchor)) {
        return violation('変換', `見出し ${i} を文字の途中で切った`, 'copies');
      }
      // 見本の見出しは記号も空白も含まないので、アンカーは見出しの頭から始まる（__ の前にだけ h が付く）
      if (!anchor.startsWith(full.replace(/^__/, 'h__').slice(0, 2))) {
        return violation('変換', 'アンカーが見出しの文字ではない', 'copies');
      }
      // 連番（-1 など）と、__ を避けるための h の分だけ長くなる
      if (anchor.length > LIMIT + 4) return violation('変換', 'アンカーが長い', 'copies');
      if (value.ids[i] !== anchor) return violation('変換', '本文の id と違う', 'copies');
      const context = value.contexts[i];
      if (context?.text !== text || context.anchor !== anchor) {
        return violation('変換', 'リンクのまわりの見出しが違う', 'copies');
      }
    }
    if (new Set(value.ids).size !== value.ids.length) {
      return violation('変換', 'アンカーが重なる', 'copies');
    }
    return pass;
  },
  calibrations: [
    {
      name: 'アンカーが重なる',
      history: { enumerated: 0 },
      law: 'copies',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => {
          const { headings, ids, contexts } = value as unknown as Rendered;
          const [first] = headings;
          if (first === undefined) throw new Error('見出しがない');
          return {
            checkpoint,
            value: {
              headings: headings.map(({ text }) => ({ text, anchor: first.anchor })),
              ids: ids.map(() => first.anchor),
              contexts: contexts.map((c) => ({ text: c?.text ?? '', anchor: first.anchor })),
            },
          };
        }),
    },
  ],
});
