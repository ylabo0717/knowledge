import { oracleProperty, pass, violation } from '@tanstack/oracles';
import { SMALL_BYTES, UploadTurns } from './upload-turns.js';

/** 手: 人と大きさ（s は小さい、L は大きい、? は長さが分からない）で 1 つ送る。数字なら、いま読んでいるもののうち、その番目を終える */
const MOVES = ['As', 'AL', 'BL', 'B?', 'CL', 'Cs', 0, 1] as const;
type Move = (typeof MOVES)[number];
const LENGTH = 4;
const BYTES = { s: SMALL_BYTES, L: SMALL_BYTES + 1, '?': null };

const sequences = (length: number): Move[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((s) =>
        MOVES.filter((m) => typeof m !== 'number' || s.some((x) => typeof x !== 'number')).map(
          (m) => [...s, m],
        ),
      );

interface Step {
  reading: string[];
  waiting: string[];
}

const by = (list: string[], person: string) => list.filter((x) => x.startsWith(person));
const large = (list: string[]) => list.filter((x) => !x.endsWith('s'));

oracleProperty({
  id: 'upload-turns',
  owns: ['src/upload-turns.ts#UploadTurns.run'],
  law: {
    statement:
      '同時に読むアップロードは 1 人 3 件まで、大きいか長さの分からないものは 1 人 2 件、全体で 4 件まで。小さなファイルは、ほかの人の大きなファイルを待たない。読めるものを待たせたままにしない。',
    authority: '2026-12-30 の依頼「計測で重かった 8 件も直す」',
    limits: `3 人が、大きい・小さい・長さの分からないファイルを ${LENGTH} 手まで送るか終える順番と、大きいものを 5 件以上送る順番。最後に残りをすべて終える。`,
  },
  histories: [
    ...sequences(LENGTH),
    ...(['CL', 'Cs', 'B?', 0, 1] as Move[]).flatMap((last) =>
      (['AL', 'BL', 'CL'] as Move[]).map(
        (fourth) => ['AL', 'AL', 'BL', 'BL', fourth, last, 0] as Move[],
      ),
    ),
    ...[0, 1].map((n) => ['As', 'As', 'As', 'As', n, 'As'] as Move[]),
  ],
  label: (moves) => moves.join(''),
  model: () => null,
  driver: async (moves, observe) => {
    const turns = new UploadTurns();
    const reading: { name: string; done: () => void }[] = [];
    const waiting: string[] = [];
    const record = async () => {
      // 譲られた側は、待たせた Promise が進んでから動く。順番待ちが 2 段あるので多めに待つ
      for (let i = 0; i < 20; i++) await Promise.resolve();
      observe('様子', { reading: reading.map((r) => r.name), waiting: [...waiting] });
    };
    for (const move of moves) {
      if (typeof move === 'number') {
        reading.splice(Math.min(move, reading.length - 1), 1)[0]?.done();
      } else {
        waiting.push(move);
        turns.run(
          move.charAt(0),
          BYTES[move.charAt(1) as keyof typeof BYTES],
          () =>
            new Promise<void>((done) => {
              waiting.splice(waiting.indexOf(move), 1);
              reading.push({ name: move, done });
            }),
        );
      }
      await record();
    }
    while (reading.length > 0) {
      reading.shift()?.done();
      await record();
    }
  },
  check: (_, trace) => {
    for (const { value } of trace) {
      const { reading, waiting } = value as Step;
      const at = JSON.stringify(value);
      const people = ['A', 'B', 'C'];
      if (
        large(reading).length > 4 ||
        people.some((p) => by(reading, p).length > 3 || large(by(reading, p)).length > 2)
      ) {
        return violation('様子', at, '数を超えない');
      }
      for (const p of people) {
        const mine = by(waiting, p);
        // 待ってよいのは、その人が 3 件送っているか、大きなファイルの空きがないときだけ
        const inTurn = by(reading, p).length + mine.length <= 3;
        const room = large(reading).length < 4 && large(by(reading, p)).length < 2;
        if (inTurn && mine.some((m) => m.endsWith('s') || room)) {
          return violation('様子', at, '読めるのに待たせない');
        }
      }
    }
    const last = trace.at(-1)?.value as Step;
    return last.waiting.length === 0
      ? pass
      : violation('様子', JSON.stringify(last), '待ったままにしない');
  },
  calibrations: [
    {
      name: '長さの分からないものを小さいとみなす',
      history: { enumerated: 'B?B?B?B?' },
      law: '数を超えない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { reading: ['B?', 'B?', 'B?'], waiting: ['B?'] } })),
    },
    {
      name: '小さなファイルを待たせる',
      history: { enumerated: 'AsAsAsAs0As' },
      law: '読めるのに待たせない',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { reading: [], waiting: ['As'] } })),
    },
  ],
});
