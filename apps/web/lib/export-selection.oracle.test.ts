import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { changedSelections } from './export-selection';

oracleProperty({
  id: 'confirmed-selection',
  owns: ['lib/export-selection.ts#changedSelections'],
  law: {
    statement: '一覧で再び見つかったノートのうち、選択後に下書きが変わったものだけを選び直す。',
    authority: 'Issue #351 P14',
    limits: '同じノートを含む次のページか再読み込み。入力は一覧のIDとバージョン。',
  },
  histories: [false, true].flatMap((selected) =>
    [null, 0, 1].map((version) => ({ selected, version })),
  ),
  label: ({ selected, version }) => `${selected}/${version}`,
  model: ({ selected, version }) => (selected && version === 1 ? ['a'] : []),
  driver: ({ selected, version }, observe) => {
    const selection = new Map([['b', 1]]);
    if (selected) selection.set('a', 0);
    const page =
      version === null
        ? []
        : [
            { id: 'x', version: 0 },
            { id: 'a', version },
          ];
    try {
      observe('更新', changedSelections(selection, page));
    } catch (error) {
      observe('更新', String(error));
    }
  },
  check: (_, trace, expected) => differs('更新', '再確認', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '更新前の選択を使う',
      history: { enumerated: 'true/1' },
      law: '再確認',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [] })),
    },
  ],
});
