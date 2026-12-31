import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { vi } from 'vitest';
import { visibleArea } from './selection-place';

const full = { top: 0, left: 0, right: 390, bottom: 844 };
const histories = [
  { label: '未実装', props: {}, expected: full },
  { label: '取得不能', props: { visualViewport: null }, expected: full },
  {
    label: '拡大中',
    props: { visualViewport: { offsetTop: 42, offsetLeft: 13, width: 180, height: 300 } },
    expected: { top: 42, left: 13, right: 193, bottom: 342 },
  },
];

oracleProperty({
  id: 'selection-visible-area',
  owns: ['lib/selection-place.ts#visibleArea'],
  law: {
    statement: '候補を置ける範囲は表示中の領域に合わせ、取得できないときはウィンドウ全体を使う。',
    authority: '#323',
    limits: '未実装、null、拡大中。実際のキーボードによる領域の変化は実機で確認する。',
  },
  histories,
  label: ({ label }) => label,
  model: ({ expected }) => expected,
  driver: ({ props }, observe) => {
    vi.stubGlobal('window', { innerWidth: 390, innerHeight: 844, ...props });
    observe('表示', visibleArea());
  },
  check: (_, trace, expected) => differs('表示', '表示領域', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '拡大してもウィンドウ全体を使う',
      history: { enumerated: '拡大中' },
      law: '表示領域',
      corrupt: () => [{ checkpoint: '表示', value: full }],
    },
  ],
});
