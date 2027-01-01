import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { applyTaskMarks } from './task-marks.js';

const KEYS = ['a', 'b', 'c'] as const;
/** 3 つの印の、重なりのないすべての並べ方（空も含む） */
const orders: string[][] = KEYS.reduce<string[][]>(
  (found) => [
    ...found,
    ...found
      .filter((keys) => keys.length === (found.at(-1)?.length ?? 0))
      .flatMap((keys) => KEYS.filter((key) => !keys.includes(key)).map((key) => [...keys, key])),
  ],
  [[]],
);
const subsets = Array.from({ length: 2 ** KEYS.length }, (_, bits) =>
  KEYS.filter((_, i) => bits & (1 << i)),
);
const show = (keys: readonly string[]) => keys.join('') || '-';

oracleProperty({
  id: 'task-marks',
  owns: ['src/domain/task-marks.ts#applyTaskMarks'],
  law: {
    statement:
      '外す印は残らず、付ける印は必ず残る（上限まで）。触れていない印は、前の順のまま付ける印の前に残る。上限を超えたら先に付けたものから捨てる',
    authority: 'issue #544（読む人が、チェックリストを自分用に進められる）',
    limits: '印 3 つまでのすべての並びと、付ける・外すのすべての組、上限 1〜3 件',
  },
  histories: orders.flatMap((keys) =>
    orders.flatMap((add) =>
      subsets.flatMap((remove) => [1, 2, 3].map((max) => ({ keys, add, remove, max }))),
    ),
  ),
  label: ({ keys, add, remove, max }) =>
    `${show(keys)} に ${show(add)} を足し ${show(remove)} を外す（${max} 件まで）`,
  model: ({ keys, add, remove, max }) => {
    // 1 つずつの操作を順に行った結果と同じになる
    const list = [...keys];
    const take = (key: string) => {
      const at = list.indexOf(key);
      if (at >= 0) list.splice(at, 1);
    };
    for (const key of remove) take(key);
    for (const key of add) {
      take(key);
      list.push(key);
    }
    while (list.length > max) list.shift();
    return show(list);
  },
  driver: ({ keys, add, remove, max }, observe) => {
    try {
      // 続けて 2 回送っても同じ
      const once = applyTaskMarks(keys, { add, remove }, max);
      observe('1 回', show(once));
      observe('2 回', show(applyTaskMarks(once, { add: [...add, ...add], remove }, max)));
    } catch (error) {
      observe('1 回', String(error));
      observe('2 回', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('1 回', '変更どおりの印になる', trace[0]?.value, expected) ??
    differs('2 回', '送り直しても同じ', trace[1]?.value, expected) ??
    pass,
  calibrations: [
    {
      name: '上限を超えたとき、新しい印を捨てる',
      history: { enumerated: 'ab に c を足し - を外す（2 件まで）' },
      law: '変更どおりの印になる',
      corrupt: (trace) => trace.map((entry) => ({ ...entry, value: 'ab' })),
    },
  ],
});
