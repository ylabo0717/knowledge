import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { BodyRange } from './markup.js';
import { isReviewable, manuscriptOf, type ReviewState, reviewStateAt, scopeIn } from './review.js';

/* ---------- 頼んだ範囲 ---------- */

const PIECES = ['あ', ' ', '\n', '\r\n', '🍣'];
const bodies = (length: number): string[][] =>
  length === 0 ? [[]] : bodies(length - 1).flatMap((l) => [l, ...PIECES.map((p) => [...l, p])]);
const written = [...new Map(bodies(3).map((pieces) => [pieces.join('|'), pieces])).values()];

/** 画面が数える 1 つずつ（UTF-16 の単位。改行は 1 つ）と、原文でのその始まり */
function unitsOf(pieces: readonly string[]): { char: string; at: number }[] {
  let at = 0;
  return pieces.flatMap((piece) => {
    const start = at;
    at += piece.length;
    return piece === '\r\n'
      ? [{ char: '\n', at: start }]
      : piece.split('').map((char, i) => ({ char, at: start + i }));
  });
}

interface Chosen {
  pieces: string[];
  scope: BodyRange | null;
}

oracleProperty({
  id: 'review-scope',
  owns: [
    'src/domain/review.ts#isReviewable',
    'src/domain/review.ts#isInsidePair',
    'src/domain/review.ts#manuscriptOf',
    'src/domain/review.ts#scopeIn',
    'src/domain/review.ts#indexAt',
  ],
  law: {
    statement:
      'AI に渡す原稿は、画面で選んだ範囲の文だけで、下書きの改行が CRLF でもずれない。本文の外に出る範囲、空か空白だけの範囲、絵文字の途中で切れた範囲は頼めない。',
    authority: 'issue #503（選んだ範囲だけを送る）',
    limits: '5 種類の字を 3 つまで並べた本文と、そのすべての範囲。',
  },
  histories: written.flatMap((pieces): Chosen[] => {
    const { length } = unitsOf(pieces);
    const ends = Array.from({ length: length + 3 }, (_, i) => i - 1);
    return [
      { pieces, scope: null },
      ...ends.flatMap((start) => ends.map((end) => ({ pieces, scope: { start, end } }))),
    ];
  }),
  label: ({ pieces, scope }) =>
    `${JSON.stringify(pieces.join(''))} の ${scope ? `${scope.start}〜${scope.end}` : '全文'}`,
  model: ({ pieces, scope }) => {
    const units = unitsOf(pieces);
    const { start, end } = scope ?? { start: 0, end: units.length };
    const inside = units.filter((_, i) => start <= i && i < end);
    const cut = [start, end].some((i) => units[i - 1]?.char === '\ud83c' && i < units.length);
    const outside = scope !== null && (start < 0 || end > units.length || start >= end);
    if (outside || cut || !inside.some(({ char }) => !/\s/.test(char))) return null;
    const total = pieces.join('').length;
    return {
      text: inside.map(({ char }) => char).join(''),
      range: { start: units[start]?.at ?? total, end: units[end]?.at ?? total },
    };
  },
  driver: ({ pieces, scope }, observe) => {
    const body = pieces.join('');
    try {
      observe(
        '原稿',
        isReviewable(body, scope)
          ? { text: manuscriptOf(body, scope), range: scopeIn(body, scope) }
          : null,
      );
    } catch (error) {
      observe('原稿', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('原稿', '選んだ文だけを渡す', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '範囲の前の文まで渡す',
      history: { enumerated: '"ああ" の 1〜2' },
      law: '選んだ文だけを渡す',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), text: 'ああ' } })),
    },
  ],
});

/* ---------- 期限 ---------- */

const expiresAt = new Date('2027-01-01T10:15:00+09:00');
const past = new Date('2027-01-01T10:05:00+09:00');
const STATES = {
  running: { kind: 'running' },
  done: { kind: 'done', at: past, suggested: 1, refused: 0 },
  failed: { kind: 'failed', at: past, failure: 'timed_out' },
  canceled: { kind: 'canceled', at: past },
} satisfies Record<ReviewState['kind'], ReviewState>;

oracleProperty({
  id: 'review-expiry',
  owns: ['src/domain/review.ts#reviewStateAt'],
  law: {
    statement:
      '結果が届かないまま期限の時刻になった依頼は、期限切れになる。終わった依頼は、期限を過ぎても終わったときのまま。',
    authority: 'issue #503（止まったレビューをいつまでも待たせない）',
    limits: '期限の前後 1 ミリ秒だけ。',
  },
  histories: (Object.keys(STATES) as ReviewState['kind'][]).flatMap((kind) =>
    [-1, 0, 1].map((late) => ({ kind, late })),
  ),
  label: ({ kind, late }) => `${kind} で期限の ${late} ミリ秒あと`,
  model: ({ kind, late }) => (kind === 'running' && late >= 0 ? 'expired' : kind),
  driver: ({ kind, late }, observe) => {
    const now = new Date(expiresAt.getTime() + late);
    observe('状態', reviewStateAt({ state: STATES[kind], expiresAt }, now).kind);
  },
  check: (_, trace, expected) => differs('状態', '期限で終わる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '期限が切れても動いていると答える',
      history: { enumerated: 'running で期限の 0 ミリ秒あと' },
      law: '期限で終わる',
      corrupt: () => [{ checkpoint: '状態', value: 'running' }],
    },
  ],
});
