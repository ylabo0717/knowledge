import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteOwner } from './note.js';
import {
  canceled,
  canReadPeerReview,
  confirmed,
  isRequestedByOwner,
  type PeerReview,
  type PeerReviewState,
  sameManuscript,
} from './peer-review.js';

const at = (n: number) => new Date(Date.UTC(2027, 0, n));
const day = (n: number) => at(n).toISOString();

const person = (id: string): NoteOwner => ({ id, handle: id, displayName: id, disabled: false });
const PEOPLE = ['頼んだ人', '頼まれた人', '共同編集者', 'ほかの人'] as const;
type Person = (typeof PEOPLE)[number];

const review = (state: PeerReviewState): PeerReview => ({
  id: 'p-1',
  noteId: 'n-1',
  manuscriptId: 'm-1',
  version: 3,
  owner: person('頼んだ人'),
  reviewer: person('頼まれた人'),
  message: null,
  createdAt: at(1),
  state,
});

/* ---------- だれが原稿を読めるか ---------- */

const STATES = {
  依頼中: { kind: 'requested' },
  確認済み: { kind: 'confirmed', at: at(2) },
  取り消し: { kind: 'canceled', at: at(3), confirmedAt: null },
  確認のあとで取り消し: { kind: 'canceled', at: at(3), confirmedAt: at(2) },
} satisfies Record<string, PeerReviewState>;
interface Reading {
  viewer: Person;
  state: keyof typeof STATES;
  owner: Person;
  trashed: boolean;
}

oracleProperty({
  id: 'peer-review-readable',
  owns: [
    'src/domain/peer-review.ts#canReadPeerReview',
    'src/domain/peer-review.ts#isRequestedByOwner',
  ],
  law: {
    statement:
      '原稿を読めるのは、頼まれた本人だけ。取り消した依頼、ゴミ箱にあるノート、頼んだ人がもう持ち主でないノートの原稿は、頼まれた本人にも読めない。書き手の側に見せる依頼は、いまの持ち主が頼んだものだけ。',
    authority:
      'issue #235（書き手が選んだ人にだけ見せ、共有をやめられる。通常の下書きの読める範囲は広げない）',
    limits:
      '人・状態・持ち主・ゴミ箱のすべての組み合わせ。管理者とトークンの扱いは peer-reviews.oracle.test.ts で確かめる。',
  },
  histories: PEOPLE.flatMap((viewer) =>
    (Object.keys(STATES) as Reading['state'][]).flatMap((state) =>
      PEOPLE.flatMap((owner) =>
        [false, true].map((trashed): Reading => ({ viewer, state, owner, trashed })),
      ),
    ),
  ),
  label: ({ viewer, state, owner, trashed }) =>
    `${viewer}が${state}を読む 持ち主は${owner}${trashed ? ' ゴミ箱' : ''}`,
  model: ({ viewer, state, owner, trashed }) => ({
    readable:
      viewer === '頼まれた人' &&
      (state === '依頼中' || state === '確認済み') &&
      owner === '頼んだ人' &&
      !trashed,
    shownToWriters: owner === '頼んだ人',
  }),
  driver: ({ viewer, state, owner, trashed }, observe) => {
    const note = { ownerId: owner, deletedAt: trashed ? at(4) : null };
    const found = review(STATES[state]);
    observe('見え方', {
      readable: canReadPeerReview(note, found, { userId: viewer }),
      shownToWriters: isRequestedByOwner(note, found),
    });
  },
  check: (_, trace, expected) =>
    differs('見え方', '頼まれた本人だけが読む', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '取り消したあとも読める',
      history: { enumerated: '頼まれた人が取り消しを読む 持ち主は頼んだ人' },
      law: '頼まれた本人だけが読む',
      corrupt: () => [{ checkpoint: '見え方', value: { readable: true, shownToWriters: true } }],
    },
    {
      name: '引き継いだ人に、前の持ち主の依頼が見える',
      history: { enumerated: 'ほかの人が依頼中を読む 持ち主はほかの人' },
      law: '頼まれた本人だけが読む',
      corrupt: () => [{ checkpoint: '見え方', value: { readable: false, shownToWriters: true } }],
    },
  ],
});

/* ---------- 状態の進み方 ---------- */

const STEPS = ['確認', '取り消し'] as const;
type Step = (typeof STEPS)[number];
const sequences = (length: number): Step[][] =>
  length === 0
    ? [[]]
    : [
        ...sequences(length - 1),
        ...sequences(length - 1)
          .filter((steps) => steps.length === length - 1)
          .flatMap((steps) => STEPS.map((step) => [...steps, step])),
      ];

oracleProperty({
  id: 'peer-review-state',
  owns: ['src/domain/peer-review.ts#confirmed', 'src/domain/peer-review.ts#canceled'],
  law: {
    statement:
      '確認と取り消しを、どの順に何度しても、確認した日時も取り消した日時も最初のものが残る。取り消したら戻らず、取り消したあとの確認は残らない。確認のあとで取り消しても、確認したことは残る。',
    authority: 'issue #235（どの版を確認したかを残す）と、CLAUDE.md の「失敗: 送り直し」',
    limits: '2 つの操作を 4 回まで並べた、すべての順。',
  },
  histories: sequences(4),
  label: (steps) => steps.join('→') || 'なし',
  model: (steps) => {
    const first = (step: Step) => steps.indexOf(step);
    const [done, stopped] = [first('確認'), first('取り消し')];
    const confirmedAt = done >= 0 && (stopped < 0 || done < stopped) ? day(done + 2) : null;
    if (stopped >= 0) return { kind: 'canceled', at: day(stopped + 2), confirmedAt };
    return confirmedAt === null ? { kind: 'requested' } : { kind: 'confirmed', at: confirmedAt };
  },
  driver: (steps, observe) => {
    const state = steps.reduce<PeerReviewState>(
      (now, step, i) => (step === '確認' ? confirmed(now, at(i + 2)) : canceled(now, at(i + 2))),
      { kind: 'requested' },
    );
    observe('状態', JSON.parse(JSON.stringify(state)));
  },
  check: (_, trace, expected) =>
    differs('状態', '最初に決まったことが残る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '取り消したあとに、確認済みへ戻る',
      history: { enumerated: '取り消し→確認' },
      law: '最初に決まったことが残る',
      corrupt: () => [{ checkpoint: '状態', value: { kind: 'confirmed', at: day(3) } }],
    },
    {
      name: '確認の送り直しで日時が変わる',
      history: { enumerated: '確認→確認' },
      law: '最初に決まったことが残る',
      corrupt: () => [{ checkpoint: '状態', value: { kind: 'confirmed', at: day(3) } }],
    },
  ],
});

/* ---------- レビュー後に変わったか ---------- */

const TEXTS = ['', 'あ', 'あ ', 'い'];

oracleProperty({
  id: 'peer-review-changed',
  owns: ['src/domain/peer-review.ts#sameManuscript'],
  law: {
    statement:
      '原稿といまの下書きは、題と本文の両方が 1 字も違わないときだけ同じで、どちらかが少しでも違えば変わっている。',
    authority: 'issue #235（確認したあとに変わったことが分かる）',
    limits: '空・空白だけの違いを含む 4 通りの題と本文の、すべての組み合わせ。',
  },
  histories: TEXTS.flatMap((title) =>
    TEXTS.flatMap((body) =>
      TEXTS.flatMap((nowTitle) => TEXTS.map((nowBody) => ({ title, body, nowTitle, nowBody }))),
    ),
  ),
  label: (texts) => JSON.stringify(texts),
  model: ({ title, body, nowTitle, nowBody }) =>
    [title, body].every((text, i) => text === [nowTitle, nowBody][i]),
  driver: ({ title, body, nowTitle, nowBody }, observe) => {
    observe('同じか', sameManuscript({ title, body }, { title: nowTitle, body: nowBody }));
  },
  check: (_, trace, expected) =>
    differs('同じか', '題か本文が違えば変わっている', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '題だけの変更を見落とす',
      history: { enumerated: '{"title":"あ","body":"い","nowTitle":"い","nowBody":"い"}' },
      law: '題か本文が違えば変わっている',
      corrupt: () => [{ checkpoint: '同じか', value: true }],
    },
  ],
});
