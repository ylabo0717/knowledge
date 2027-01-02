import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { usageGroups } from './usage-stats.js';

oracleProperty({
  id: 'usage-groups',
  owns: ['src/domain/usage-stats.ts#usageGroups'],
  law: {
    statement:
      'どの長さの期間でも、使った日数が何日の人も、ちょうど 1 つの分け方に入る。28 日のうち 15 日と同じ割合以上の日に使えば「よく使う」、7 日に 1 日くらい以上なら「週に 1 日ほど」、それより少なければ「ときどき」、0 日なら「使っていない」になる。28 日では、これまでと同じ 15 日・4 日・1 日で分ける。',
    authority: '依頼「28日集計のところの期間って変えられないの？」',
    limits: '日数の割合だけを見る。どの曜日に使ったかは見ない。',
  },
  // 1 日から 2 年まで。日数は区切りの前後が入るよう、期間の中のすべて
  histories: Array.from({ length: 730 }, (_, i) => ({ days: i + 1 })),
  label: ({ days }) => `${days} 日の期間`,
  model: ({ days }) =>
    Array.from({ length: days + 1 }, (_, used) => {
      if (used === 0) return 'never';
      if (used * 28 >= days * 15) return 'often';
      // days / 7 を四捨五入した日数以上か。整数だけで比べる
      return used * 14 > days * 2 - 7 ? 'weekly' : 'sometimes';
    }),
  driver: ({ days }, observe) => {
    try {
      const groups = usageGroups(days);
      observe(
        '分け方',
        Array.from({ length: days + 1 }, (_, used) =>
          groups
            .filter(({ min, max }) => used >= min && (max === null || used <= max))
            .map(({ group }) => group)
            .join('・'),
        ),
      );
    } catch (error) {
      observe('分け方', String(error));
    }
  },
  check: (_, trace, expected) => differs('分け方', 'groups', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '区切りを 28 日のときのまま動かさない',
      history: { enumerated: 89 },
      law: 'groups',
      corrupt: (trace) =>
        trace.map(({ checkpoint }) => ({
          checkpoint,
          value: Array.from({ length: 91 }, (_, used) =>
            used === 0 ? 'never' : used < 4 ? 'sometimes' : used < 15 ? 'weekly' : 'often',
          ),
        })),
    },
  ],
});
