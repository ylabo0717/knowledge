import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { canCompareContent } from './usage-display';

const histories = [
  { from: '2026-11-29', to: '2026-12-26', since: null, compare: false },
  { from: '2026-11-29', to: '2026-12-26', since: '2026-12-01', compare: false },
  { from: '2026-11-29', to: '2026-12-26', since: '2026-11-29', compare: false },
  { from: '2026-11-29', to: '2026-12-26', since: '2026-11-02', compare: false },
  { from: '2026-11-29', to: '2026-12-26', since: '2026-11-01', compare: true },
  { from: '2026-11-29', to: '2026-12-26', since: '2026-10-31', compare: true },
  { from: '2024-03-01', to: '2024-03-28', since: '2024-02-02', compare: true },
  { from: '2026-01-01', to: '2026-01-28', since: '2025-12-05', compare: false },
  { from: '2026-11-29', to: '2026-12-28', since: '2026-10-31', compare: false },
  { from: '2026-11-29', to: '2026-12-28', since: '2026-10-30', compare: true },
  { from: '2026-11-29', to: '2026-11-29', since: '2026-11-28', compare: true },
];

oracleProperty({
  id: 'usage-content-comparison',
  owns: ['lib/usage-display.ts#canCompareContent'],
  law: {
    statement: '今期と同じ長さの前期の記録がすべてそろうときだけ比較する。',
    authority: '#272',
    limits: '1日・28日・30日の集計で記録なし、今期内、境界の前後、うるう日と年をまたぐ有効な日付。',
  },
  histories,
  label: ({ from, to, since }) => `${from}/${to}/${since}`,
  model: ({ compare }) => compare,
  driver: ({ from, to, since }, observe) => {
    try {
      observe('集計', canCompareContent({ from, to }, since));
    } catch (error) {
      observe('集計', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('集計', '比較の可否', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '27日だけで比べる',
      history: { enumerated: '2026-11-29/2026-12-26/2026-11-02' },
      law: '比較の可否',
      corrupt: () => [{ checkpoint: '集計', value: true }],
    },
  ],
});
