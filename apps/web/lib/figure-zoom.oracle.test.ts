import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { swipeStep } from './figure-zoom';

const distances = [-200, -100, -60, -48, -47, -20, 0, 20, 47, 48, 60, 100, 200];

oracleProperty({
  id: 'figure-swipe',
  owns: ['lib/figure-zoom.ts#swipeStep'],
  law: {
    statement:
      '指を横に 48px 以上払うと、左なら次、右なら前へ 1 枚だけ移る。縦の動きが横の半分を超えるときと、短いときは移らない',
    authority: 'issue #559（ボタン・矢印キー・指の横の動きで移れる）',
    limits: '横と縦の距離を 13 通りずつ。始める所は 2 通り',
  },
  histories: distances.flatMap((x) =>
    distances.flatMap((y) => [0, 300].map((start) => ({ x, y, start }))),
  ),
  label: ({ x, y, start }) => `${start}から横${x}・縦${y}`,
  model: ({ x, y }) => {
    const flat = Math.abs(x) >= 48 && 2 * Math.abs(y) <= Math.abs(x);
    if (!flat) return '移らない';
    return x < 0 ? '次' : '前';
  },
  driver: ({ x, y, start }, observe) => {
    let result: unknown;
    try {
      const step = swipeStep({ x: start, y: start }, { x: start + x, y: start + y });
      result = { '-1': '前', 0: '移らない', 1: '次' }[String(step)];
    } catch (error) {
      result = String(error);
    }
    observe('移る向き', result);
  },
  check: (_, trace, expected) =>
    differs('移る向き', '横に払ったときだけ移る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '縦に送る動きでも移る',
      history: { enumerated: '0から横-60・縦200' },
      law: '横に払ったときだけ移る',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '次' })),
    },
  ],
});
