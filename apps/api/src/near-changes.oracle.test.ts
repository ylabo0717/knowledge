import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { nearChanges } from './near-changes.js';

const OPS = { '=': 'equal', '-': 'delete', '+': 'insert' } as const;
type Mark = keyof typeof OPS;

/** 変わっていない行と変わった行の、長さ 11 までのすべての並び。変わった行は、消した行と足した行を交互にする */
const histories = Array.from({ length: 12 }, (_, length) =>
  Array.from({ length: 2 ** length }, (_, bits) =>
    Array.from({ length }, (_, i): Mark => ((bits >> i) % 2 === 0 ? '=' : i % 2 === 0 ? '-' : '+')),
  ),
).flat();

oracleProperty({
  id: 'near-changes',
  owns: ['src/near-changes.ts#nearChanges'],
  law: {
    statement:
      'どんな差分でも、変わった行と、そこから 3 行以内の行は元の順にすべて残り、それより離れた行は、続く範囲ごとに行の数だけになる。',
    authority: '#226（変わった所だけを読んで、AI に渡る量を減らす）',
    limits: '11 行まで。変わった所が 2 つあり、間の行を省く場合と省かない場合（7 行と 6 行）を含む',
  },
  histories,
  label: (marks) => marks.join('') || '空',
  model: (marks) => {
    const far = (i: number) => marks.every((mark, j) => mark === '=' || Math.abs(i - j) > 3);
    // 1 文字ずつに直してから、続く「.」を数に置き換える
    return marks
      .map((mark, i) => (far(i) ? '.' : `[${mark}${i}]`))
      .join('')
      .replace(/\.+/g, (run) => `(${run.length})`);
  },
  driver: (marks, observe) => {
    try {
      const lines = marks.map((mark, i) => ({ op: OPS[mark], text: `${mark}${i}` }));
      observe(
        '行',
        nearChanges(lines)
          .map((line) => (line.op === 'skipped' ? `(${line.count})` : `[${line.text}]`))
          .join(''),
      );
    } catch (error) {
      observe('行', String(error));
    }
  },
  check: (_, trace, expected) => differs('行', '残す行と省く数', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '省いた行の数を返さない',
      history: { enumerated: '====-' },
      law: '残す行と省く数',
      corrupt: () => [{ checkpoint: '行', value: '[=1][=2][=3][-4]' }],
    },
  ],
});
