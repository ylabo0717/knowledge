import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { changedSelections, recheckMarks, rereadSelection } from './export-selection';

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

const outcomes = (['選択', '印', 'なし'] as const).flatMap((state) =>
  (['一致', '改訂', '不在'] as const).map((result) => ({ state, result })),
);
type Outcome = (typeof outcomes)[number];
const scenes: Outcome[][] = [
  [],
  ...outcomes.map((one) => [one]),
  ...outcomes.flatMap((one) => outcomes.map((two) => [one, two])),
  [
    { state: '選択', result: '改訂' },
    { state: '選択', result: '一致' },
    { state: '選択', result: '不在' },
    { state: '印', result: '不在' },
  ],
];
oracleProperty({
  id: 'reread-removed',
  owns: ['lib/export-selection.ts#recheckMarks'],
  law: {
    statement:
      '再読み込みで選択を外した原稿は見つかれば印を残す。再び不在の原稿の印だけを消し、ほかの印は消さない。',
    authority: '#351 P14、#366 のページをまたぐ選択の再確認',
    limits:
      '0～2件の全組み合わせと、改訂・一致・初回と再度の不在が重なる4件。取得に成功した場合のみ。',
  },
  histories: scenes,
  label: (rows) => rows.map(({ state, result }) => state + result).join('/') || '空',
  model: (rows) =>
    rows.flatMap(({ state, result }, i) => {
      if (state === '選択' && result !== '一致') return [String(i)];
      if (state === '印' && result !== '不在') return [String(i)];
      return [];
    }),
  driver: (rows, observe) => {
    const selected = new Map<string, number>();
    const marked = new Set<string>();
    const missing: string[] = [];
    const page: { id: string; version: number }[] = [];
    rows.forEach(({ state, result }, i) => {
      const id = String(i);
      if (state === '選択') selected.set(id, 1);
      if (state === '印') marked.add(id);
      if (result !== '不在') page.push({ id, version: result === '一致' ? 1 : 2 });
      else if (state !== 'なし') missing.push(id);
    });
    try {
      const stale = changedSelections(selected, page);
      observe('印', [...recheckMarks(marked, selected, stale, missing)].sort());
    } catch (error) {
      observe('印', String(error));
    }
  },
  check: (_, trace, expected) => differs('印', '再確認', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '不在を繰り返し知らせる',
      history: { enumerated: '印不在' },
      law: '再確認',
      corrupt: () => [{ checkpoint: '印', value: ['0'] }],
    },
    {
      name: '見つかった別の原稿の印まで消す',
      history: { enumerated: '印一致/印不在' },
      law: '再確認',
      corrupt: () => [{ checkpoint: '印', value: [] }],
    },
  ],
});
