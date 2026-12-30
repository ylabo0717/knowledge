import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import {
  ANCESTOR_MAX_LENGTH,
  chunkIdentifierMatcher,
  EMBEDDING_CHUNK_MAX_LENGTH,
  embeddingChunks,
} from './embedding.js';

interface Section {
  heading: string;
  text: string;
}

interface Input {
  name: string;
  title: string;
  /** 1 つ目は大見出し、ほかはその下の小見出しの節 */
  sections: Section[];
}

const IDENTIFIER = 'ERR_42';
const pad = (length: number, tail: string) => `${'あ'.repeat(length - tail.length)}${tail}`;

const headings = [
  '手順',
  'ERR_42 の対処',
  'ERR_420 の対処',
  // 上限の手前、上限をまたぐ、上限のあとに識別子がある見出し
  `${pad(ANCESTOR_MAX_LENGTH, ' ERR_42')} の対処`,
  `${pad(ANCESTOR_MAX_LENGTH, ' ERR_42')}0 の対処`,
  `${pad(ANCESTOR_MAX_LENGTH + 3, ' ERR_42')} の対処`,
  `${'あ'.repeat(ANCESTOR_MAX_LENGTH * 20)} ERR_42`,
  `${'あ'.repeat(ANCESTOR_MAX_LENGTH - 1)}𠮷野家`,
];
const texts = [
  '再実行する。',
  'err_42 を消す。ERR_42 も消す。',
  'ERR_420 と ERR_42A。',
  // 節の長さの上限で識別子が切れる
  `${'x'.repeat(EMBEDDING_CHUNK_MAX_LENGTH - 7)} ERR_420 と ERR_42 の対処`,
];
const histories: Input[] = ['', 'ERR_42 の題'].flatMap((title) =>
  headings.flatMap((top) =>
    headings.flatMap((sub) =>
      texts.map((text, i) => ({
        name: `題 ${title.length}・大見出し ${headings.indexOf(top)}・小見出し ${headings.indexOf(sub)}・本文 ${i}`,
        title,
        sections: [
          { heading: top, text },
          { heading: sub, text: '続き。' },
          { heading: '手順', text },
        ],
      })),
    ),
  ),
);

function noteOf({ title, sections }: Input) {
  let body = '';
  const list = sections.map(({ heading, text }, i) => {
    const offset = body.length;
    body += `${i === 0 ? '#' : '##'} ${heading}\n\n${text}\n\n`;
    return { depth: i === 0 ? 1 : 2, text: heading, anchor: `a${i}`, offset };
  });
  return { title, body, headings: list };
}

/** 識別子が、前後に識別子の続きの文字のない所で始まり、範囲の中で終わるか。英字の大小は区別しない */
function holds(text: string, from: number, to: number): boolean {
  const upper = text.toUpperCase();
  for (let at = upper.indexOf(IDENTIFIER, from); at >= 0 && at < to; ) {
    const end = at + IDENTIFIER.length;
    if (end <= to && !/[A-Z0-9_]/.test(`${upper[at - 1] ?? ''}${upper[end] ?? ''}`)) return true;
    at = upper.indexOf(IDENTIFIER, at + 1);
  }
  return false;
}

/** 片方だけのサロゲートがないか */
const isWellFormed = (text: string) => !/\p{Surrogate}/u.test(text);

oracleProperty({
  id: 'embedding-chunks',
  owns: [
    'src/domain/embedding.ts#embeddingChunks',
    'src/domain/embedding.ts#chunkIdentifierMatcher',
    'src/domain/embedding.ts#ancestorText',
  ],
  law: {
    statement:
      '節の文字は、見出しがどれだけ長くても、題・見出しの上限・節の上限で決まる長さに収まる。節に識別子があると答えるのは、題か、節に添えた見出しの原文か、節の本文に、識別子全体であるときだけ。',
    authority: 'ANCESTOR_MAX_LENGTH と chunkIdentifierMatcher のコメント、embedding.test.ts',
    limits:
      '見出し 2 段と節 3 つ。上限より後ろにだけある見出しの識別子は、節にないものとする（全文検索で見つける）。節の数の上限は embedding.test.ts で確かめる。',
  },
  histories,
  label: (input) => input.name,
  model: (input: Input) => {
    const { title, body } = noteOf(input);
    const inTitle = holds(title, 0, title.length);
    return (start: number, end: number, path: string[]) =>
      inTitle ||
      holds(body, start, end) ||
      path.some((heading) => holds(heading, 0, ANCESTOR_MAX_LENGTH));
  },
  driver: (input, observe) => {
    const published = noteOf(input);
    try {
      const matches = chunkIdentifierMatcher(published, [IDENTIFIER]);
      observe(
        '節',
        embeddingChunks(published).map(({ start, end, anchor, text }) => ({
          start,
          end,
          anchor,
          length: text.length,
          wellFormed: isWellFormed(text),
          found: matches({ start, end }),
        })),
      );
    } catch (error) {
      observe('節', { error: String(error) });
    }
  },
  check: ({ title, sections }, trace, answer) => {
    const chunks = trace[0]?.value as unknown as {
      start: number;
      end: number;
      anchor: string;
      length: number;
      wellFormed: boolean;
      found: boolean;
    }[];
    if (!Array.isArray(chunks)) return violation('節', '節に分けられない', 'chunks');
    const longest = 10 + title.length + 2 * (ANCESTOR_MAX_LENGTH + 3) + EMBEDDING_CHUNK_MAX_LENGTH;
    if (chunks.some((c) => c.length > longest)) return violation('節', '節が長い', 'chunks');
    if (!chunks.every((c) => c.wellFormed)) return violation('節', '文字の途中で切った', 'chunks');
    if (new Set(chunks.map((c) => c.anchor)).size !== sections.length) {
      return violation('節', '節が欠けている', 'chunks');
    }
    const pathOf = (anchor: string) => {
      const own = sections[Number(anchor.slice(1))]?.heading ?? '';
      return anchor === 'a0' ? [own] : [sections[0]?.heading ?? '', own];
    };
    return (
      differs(
        '節',
        'chunks',
        chunks.map((c) => c.found),
        chunks.map((c) => answer(c.start, c.end, pathOf(c.anchor))),
      ) ?? pass
    );
  },
  calibrations: [
    {
      name: '識別子の有無が逆',
      history: { enumerated: 0 },
      law: 'chunks',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => {
          if (!Array.isArray(value)) throw new Error('節が配列ではない');
          return {
            checkpoint,
            value: value.map((c) => {
              const chunk = c as { found: boolean };
              return { ...chunk, found: !chunk.found };
            }),
          };
        }),
    },
  ],
});
