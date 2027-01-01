import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { resumeNoteId } from './books';

const MAX = 5;

/** 本のノートを読んだか（○ と ・）の並び。本にないノートを読んでいることも試す */
const histories = Array.from({ length: MAX + 1 }, (_, length) => length).flatMap((length) =>
  Array.from({ length: 2 ** length }, (_, bits) =>
    Array.from({ length }, (_, i) => Boolean(bits & (1 << i))),
  ).flatMap((reads) => [
    { reads, elsewhere: false },
    { reads, elsewhere: true },
  ]),
);

oracleProperty({
  id: 'book-resume',
  owns: ['lib/books.ts#resumeNoteId'],
  law: {
    statement:
      '途中まで読んだ本の「続きから」は、読む順でまだ読んでいない最初のノートを開く。「最初から」と同じ所を開くか、読むものが残っていなければ出さない。',
    authority: 'issue #542（途中まで読んだ本では、続きから読める）',
    limits: `ノートは ${MAX} 件までで、読んだかどうかのすべての組。読めないノートは API が並びから除く。`,
  },
  histories,
  label: ({ reads, elsewhere }) =>
    // 名前が空だと、変異検査が違反を見つけたことを読み取れない
    `${reads.map((read) => (read ? '○' : '・')).join('') || 'ノートなし'}${elsewhere ? '＋本の外' : ''}`,
  model: ({ reads }) => {
    // 先頭から続けて読んだ件数が、そのまま次に開く位置になる
    const row = reads.map((read) => (read ? '○' : '・')).join('');
    const run = /^○+(?=・)/.exec(row)?.[0].length;
    return run === undefined ? 'null' : `n${run}`;
  },
  driver: ({ reads, elsewhere }, observe) => {
    const notes = reads.map((_, i) => ({ id: `n${i}` }));
    const read = new Set(notes.filter((_, i) => reads[i]).map(({ id }) => id));
    if (elsewhere) read.add('x');
    try {
      observe('続き', String(resumeNoteId(notes, read)));
    } catch (error) {
      observe('続き', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('続き', '抜けた所の最初を開く', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '最後に読んだノートの次を開き、飛ばしたノートに戻れない',
      history: { enumerated: '○・○・' },
      law: '抜けた所の最初を開く',
      corrupt: () => [{ checkpoint: '続き', value: 'n3' }],
    },
  ],
});
