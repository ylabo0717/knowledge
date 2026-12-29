import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { changedSelections, rereadSelection } from './export-selection';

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

oracleProperty({
  id: 'reread-selection',
  owns: ['lib/export-selection.ts#rereadSelection'],
  law: {
    statement:
      '選んだノートがそろうか最終ページに着くまで読み、見つからない選択は外す。途中で失敗したら一部だけ返さない。',
    authority: 'Issue #351 P14・PR #366',
    limits: '3ページ、選択位置、削除、続きで失敗する場合。',
  },
  histories: ['先頭', '次', '最後', '削除', '失敗', '選択なし'],
  label: (h) => h,
  model: (h) =>
    h === '失敗'
      ? 'Error: 読み込み失敗'
      : h === '先頭' || h === '選択なし'
        ? [['a'], 'b', []]
        : h === '次'
          ? [['a', 'b'], 'c', []]
          : [['a', 'b', 'c'], null, h === '削除' ? ['x'] : []],
  driver: async (h, observe) => {
    const ids =
      h === '選択なし'
        ? []
        : h === '先頭'
          ? ['a']
          : h === '次'
            ? ['a', 'b']
            : h === '削除'
              ? ['a', 'x']
              : ['c'];
    try {
      const seen = new Set<string | undefined>();
      const r = await rereadSelection(ids, async (cursor) => {
        if (seen.has(cursor)) throw new Error('同じ位置を再取得');
        seen.add(cursor);
        if (h === '失敗' && cursor === 'b') throw new Error('読み込み失敗');
        if (cursor === undefined) return { notes: [{ id: 'a' }], nextCursor: 'b' };
        if (cursor === 'b') return { notes: [{ id: 'b' }], nextCursor: 'c' };
        if (cursor === 'c') return { notes: [{ id: 'c' }], nextCursor: null };
        throw new Error('不明な位置');
      });
      observe('一覧', [r.notes.map((n) => n.id), r.nextCursor, r.missing]);
    } catch (error) {
      observe('一覧', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('一覧', '選択の全件照合', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '先頭だけで終了',
      history: { enumerated: '次' },
      law: '選択の全件照合',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: [['a'], 'b', []] })),
    },
  ],
});
