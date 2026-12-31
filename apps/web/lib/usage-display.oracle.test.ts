import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { canCompareContent } from './usage-display';

const histories = [
  { from: '2026-11-29', since: null, compare: false },
  { from: '2026-11-29', since: '2026-12-01', compare: false },
  { from: '2026-11-29', since: '2026-11-29', compare: false },
  { from: '2026-11-29', since: '2026-11-02', compare: false },
  { from: '2026-11-29', since: '2026-11-01', compare: true },
  { from: '2026-11-29', since: '2026-10-31', compare: true },
  { from: '2024-03-01', since: '2024-02-02', compare: true },
  { from: '2026-01-01', since: '2025-12-05', compare: false },
];

oracleProperty({
  id: 'usage-content-comparison',
  owns: ['lib/usage-display.ts#canCompareContent'],
  law: {
    statement: '今期の初日より前に28日以上の記録があるときだけ比較する。',
    authority: '#272',
    limits: '記録なし、今期内、境界の前後、うるう日と年をまたぐ有効な日付。',
  },
  histories,
  label: ({ from, since }) => `${from}/${since}`,
  model: ({ compare }) => compare,
  driver: ({ from, since }, observe) => {
    try {
      observe('集計', canCompareContent(from, since));
    } catch (error) {
      observe('集計', { error: String(error) });
    }
  },
  check: (_, trace, expected) => differs('集計', '比較の可否', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '27日だけで比べる',
      history: { enumerated: '2026-11-29/2026-11-02' },
      law: '比較の可否',
      corrupt: () => [{ checkpoint: '集計', value: true }],
    },
  ],
});
