import { oracleProperty, pass, violation } from '@tanstack/oracles';
import { FairTurns } from './fair-turns.js';

/** 手: 人の名前なら 1 つ頼む。数字なら、いま使っているもののうち、その番目（足りなければ最後）を使い終える */
const MOVES = ['A', 'B', 'C', 0, 1] as const;
type Move = (typeof MOVES)[number];
const LENGTH = 6;
/** 同時に使える数と、1 人で使える数 */
const LIMITS = [
  [1, 1],
  [2, 1],
  [3, 2],
] as const;

/** 名前を入れ替えただけの順番は同じ結果になるので、初めて出る人は A・B・C の順にだけする */
const sequences = (length: number): Move[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1).flatMap((s) =>
        MOVES.filter((m) => (m !== 'B' || s.includes('A')) && (m !== 'C' || s.includes('B'))).map(
          (m) => [...s, m],
        ),
      );

/** 頼んだ順の番号と人 */
interface Request {
  n: number;
  person: string;
}

interface Step {
  running: Request[];
  waiting: Request[];
}

const countOf = (list: { person: string }[], person: string) =>
  list.filter((x) => x.person === person).length;

oracleProperty({
  id: 'fair-turns',
  owns: [
    'src/fair-turns.ts#FairTurns.run',
    'src/fair-turns.ts#FairTurns.canStart',
    'src/fair-turns.ts#FairTurns.start',
    'src/fair-turns.ts#FairTurns.leave',
  ],
  law: {
    statement:
      '全体でも 1 人でも決めた数を超えて使わず、使える人が待っていれば空けておかない。同じ人の中では頼んだ順に使い、ほかの人が使えるのに待っている間に、同じ人が 2 度続けて順番を取ることはない。',
    authority: '2026-12-30 の依頼「計測で重かった 8 件も直す」',
    limits: `3 人が ${LENGTH} 手まで頼むか使い終える順番。最後に、残りをすべて使い終える。`,
  },
  histories: LIMITS.flatMap(([slots, perPerson]) =>
    sequences(LENGTH).map((moves) => ({ slots, perPerson, moves })),
  ),
  label: ({ slots, perPerson, moves }) => `${slots}/${perPerson} ${moves.join('')}`,
  model: () => null,
  driver: async ({ slots, perPerson, moves }, observe) => {
    const turns = new FairTurns<string>(slots, perPerson);
    const running: (Request & { leave: () => void })[] = [];
    const waiting: Request[] = [];
    let asked = 0;
    const record = async () => {
      // 譲られた側は、待たせた Promise が進んでから動く
      for (let i = 0; i < 10; i++) await Promise.resolve();
      const shown = (list: Request[]) => list.map(({ n, person }) => ({ n, person }));
      observe('様子', { running: shown(running), waiting: shown(waiting) } satisfies Step);
    };
    for (const move of moves) {
      if (typeof move === 'number') {
        running.splice(Math.min(move, running.length - 1), 1)[0]?.leave();
      } else {
        const request = { n: asked++, person: move };
        waiting.push(request);
        // 1 つおきに失敗で終わらせ、失敗しても次に譲ることも確かめる
        const work = () =>
          new Promise<void>((resolve, reject) => {
            waiting.splice(waiting.indexOf(request), 1);
            running.push({
              ...request,
              leave: request.n % 2 === 0 ? resolve : () => reject(new Error('失敗')),
            });
          });
        turns.run(move, work).catch(() => {});
      }
      await record();
    }
    while (running.length > 0) {
      running.shift()?.leave();
      await record();
    }
  },
  check: ({ slots, perPerson }, trace) => {
    const steps = trace.map((o) => o.value as Step);
    let before: Step = { running: [], waiting: [] };
    /** 使える人が待っている間に、その人を抜いて順番を取った人 */
    const passed = new Map<string, Set<string>>();
    for (const step of steps) {
      const { running, waiting } = step;
      const free = (person: string) =>
        running.length < slots && countOf(running, person) < perPerson;
      if (
        running.length > slots ||
        running.some(({ person }) => countOf(running, person) > perPerson)
      ) {
        return violation('様子', JSON.stringify(step), '数を超えない');
      }
      if (waiting.some(({ person }) => free(person))) {
        return violation('様子', JSON.stringify(step), '使えるのに待たせない');
      }
      for (const started of before.waiting.filter((w) => running.some((r) => r.n === w.n))) {
        if (waiting.some((w) => w.person === started.person && w.n < started.n)) {
          return violation('様子', JSON.stringify(step), '同じ人の中では頼んだ順');
        }
        passed.delete(started.person);
        const left = before.running.filter((r) => running.some((x) => x.n === r.n));
        for (const person of new Set(waiting.map((w) => w.person))) {
          if (person === started.person || countOf(left, person) >= perPerson) continue;
          const by = passed.get(person) ?? new Set();
          if (by.has(started.person))
            return violation('様子', JSON.stringify(step), '1 人ずつ順に回す');
          passed.set(person, by.add(started.person));
        }
      }
      before = step;
    }
    return before.waiting.length === 0
      ? pass
      : violation('様子', JSON.stringify(before), '待ったままにしない');
  },
  calibrations: [
    {
      name: '終わっても次を呼ばない',
      history: { enumerated: '1/1 AB0000' },
      law: '使えるのに待たせない',
      corrupt: (trace) =>
        trace.map((o, i) =>
          i < 2 ? o : { ...o, value: { running: [], waiting: [{ n: 1, person: 'B' }] } },
        ),
    },
    {
      name: '1 人で決めた数より多く使う',
      history: { enumerated: '2/1 AA0000' },
      law: '数を超えない',
      corrupt: (trace) =>
        trace.map((o) => {
          const { running, waiting } = o.value as Step;
          return { ...o, value: { running: [...running, ...waiting], waiting: [] } };
        }),
    },
  ],
});
