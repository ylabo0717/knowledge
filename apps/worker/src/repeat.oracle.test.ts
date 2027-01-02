import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';
import { repeat } from './repeat.js';

/** 手。「回」は行っている回（終わるか、続ける仕事を 1 つ残すか、失敗する）、「仕事」は回が残した仕事のうち古いもの */
const MOVES = [
  '回が終わる',
  '回が仕事を残す',
  '回が失敗する',
  '仕事が終わる',
  '仕事が失敗する',
  '1 秒たつ',
  '1 分たつ',
  '止める',
] as const;
type Move = (typeof MOVES)[number];

/** テストが終わらせる仕事 */
function manual<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (error: Error) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const sequences = (length: number): Move[][] =>
  length === 0 ? [[]] : sequences(length - 1).flatMap((s) => MOVES.map((m) => [...s, m]));

/** 手ごとの、始めた回の数・知らせた失敗の数・止まったか */
function expectedOf(moves: Move[]) {
  let started = 1;
  let errors = 0;
  /** 次の回まで待つ秒数。行っている間は null */
  let wait: number | null = null;
  let jobs = 0;
  let stopping = false;
  return moves.map((move) => {
    if (wait === null && move.startsWith('回')) {
      wait = move === '回が失敗する' ? 60 : 1;
      if (move === '回が失敗する') errors++;
      if (move === '回が仕事を残す') jobs++;
    }
    if (jobs > 0 && move.startsWith('仕事')) {
      jobs--;
      if (move === '仕事が失敗する') errors++;
    }
    if (move === '止める') stopping = true;
    if (wait !== null && !stopping && (move === '1 秒たつ' || move === '1 分たつ')) {
      wait -= move === '1 秒たつ' ? 1 : 60;
      if (wait <= 0) {
        started++;
        wait = null;
      }
    }
    return { started, errors, stopped: stopping && wait !== null && jobs === 0 };
  });
}

oracleProperty({
  id: 'repeat-order',
  owns: ['src/repeat.ts#repeat'],
  law: {
    statement:
      '前の回が終わってから、決めた間を空けて次の回を始め、回が残した仕事は待たない。回と仕事の失敗は 1 回ずつ知らせ、長めに空けるのは回が失敗したときだけ。止めると次の回を始めず、行っている回と残った仕事がすべて終わってから止まる。',
    authority:
      'issue #696 の完了条件（止めるときは、送っている途中のものを待つ）、repeat のコメント',
    limits:
      '自由な手は 4 つ。そのあとに止め、行っている回と残った仕事を終わらせる。1 つの回が残す仕事は 1 つまで。',
  },
  histories: sequences(4).map((moves): Move[] => [
    ...moves,
    '止める',
    '回が終わる',
    '仕事が終わる',
    '仕事が終わる',
    '仕事が失敗する',
  ]),
  label: (moves) => moves.join('→'),
  model: expectedOf,
  driver: async (moves, observe) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      let started = 0;
      let errors = 0;
      let stopped = false;
      let round: ReturnType<typeof manual<Promise<void>[]>> | undefined;
      const jobs: ReturnType<typeof manual<void>>[] = [];
      const stop = repeat(
        () => {
          started++;
          round = manual();
          return round.promise;
        },
        { waitMs: 1000, retryMs: 60_000, onError: () => errors++ },
      );
      for (const move of moves) {
        if (move === '回が終わる') round?.resolve([]);
        if (move === '回が失敗する') round?.reject(new Error('失敗'));
        if (move === '回が仕事を残す' && round) {
          const job = manual<void>();
          jobs.push(job);
          round.resolve([job.promise]);
        }
        if (move.startsWith('回')) round = undefined;
        if (move === '仕事が終わる') jobs.shift()?.resolve();
        if (move === '仕事が失敗する') jobs.shift()?.reject(new Error('失敗'));
        if (move === '止める') {
          void stop().then(() => {
            stopped = true;
          });
        }
        await vi.advanceTimersByTimeAsync(
          { '1 秒たつ': 1000, '1 分たつ': 60_000 }[move as string] ?? 0,
        );
        observe(move, { started, errors, stopped });
      }
    } finally {
      vi.useRealTimers();
    }
  },
  check: (_, trace, expected) =>
    differs(
      '回の進み方',
      '繰り返しの順番',
      trace.map(({ value }) => value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '残した仕事が終わる前に止まる',
      history: {
        enumerated:
          '回が仕事を残す→1 秒たつ→1 秒たつ→1 秒たつ→止める→回が終わる→仕事が終わる→仕事が終わる→仕事が失敗する',
      },
      law: '繰り返しの順番',
      corrupt: (trace) =>
        trace.map((o, i) =>
          i < 4 ? o : { ...o, value: { ...(o.value as object), stopped: true } },
        ),
    },
  ],
});
