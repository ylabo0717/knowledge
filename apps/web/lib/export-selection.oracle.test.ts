import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  changedSelections,
  downloadFailure,
  exportFilters,
  missingSelections,
  recheckMarks,
  rereadSelection,
  resolvePreview,
} from './export-selection';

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

oracleProperty({
  id: 'export-confirmation',
  owns: ['lib/export-selection.ts#missingSelections', 'lib/export-selection.ts#resolvePreview'],
  law: {
    statement:
      '確認中の原稿の同じ版だけを読める。閉じた確認の応答は使わない。見つからない選択には以前の題と ID だけを残す。',
    authority: 'Issue #351 P16・P17',
    limits:
      '2件のうち片方は常に見つからない選択。もう片方の選択、題の記録の有無、原稿と版を変え、確認中、閉じた後、開き直しを照合する。',
  },
  histories: [false, true].flatMap((selected) =>
    [null, '', '議事録'].flatMap((title) =>
      (['一致', '別の版', '別の原稿', '不在'] as const).map((result) => ({
        selected,
        title,
        result,
      })),
    ),
  ),
  label: ({ selected, title, result }) => `${selected}/${title}/${result}`,
  model: ({ selected, title, result }) => [
    { id: 'a', version: 1, text: result === '一致' ? '第2段落' : null },
    { id: 'a', version: 1 },
    null,
    selected && result === '不在'
      ? [
          { id: 'b', title: '議事録' },
          { id: 'a', title: title ?? '' },
        ]
      : [{ id: 'b', title: '議事録' }],
  ],
  driver: ({ selected, title, result }, observe) => {
    const a = {
      id: 'a',
      title: title ?? '',
      version: 1,
      opening: '冒頭',
      provisionalTitle: '仮の題',
      tags: ['東部'],
    };
    const prior = new Map([
      ['a', a],
      ['b', { ...a, id: 'b', title: '議事録' }],
    ]);
    if (title === null) prior.delete('a');
    const request = { id: 'a', version: 1 };
    const chosen = new Map([['b', 1]]);
    if (selected) chosen.set('a', 1);
    const draft =
      result === '不在'
        ? undefined
        : {
            id: result === '別の原稿' ? 'c' : 'a',
            version: result === '別の版' ? 2 : 1,
            markdown: '第2段落',
          };
    try {
      observe('確認', [
        resolvePreview(request, request, draft),
        resolvePreview({ ...request }, request, draft),
        resolvePreview(null, request, draft),
        missingSelections(result === '不在' ? ['b', 'a'] : ['b'], chosen, prior),
      ]);
    } catch (error) {
      observe('確認', String(error));
    }
  },
  check: (_, trace, expected) => differs('確認', '選択した原稿', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '仮の題を残す',
      history: { enumerated: 'true//不在' },
      law: '選択した原稿',
      corrupt: () => [
        {
          checkpoint: '確認',
          value: [
            { id: 'a', version: 1, text: null },
            { id: 'a', version: 1 },
            null,
            [
              { id: 'b', title: '議事録' },
              { id: 'a', title: '仮の題' },
            ],
          ],
        },
      ],
    },
  ],
});

oracleProperty({
  id: 'export-failure-scope',
  owns: ['lib/export-selection.ts#downloadFailure'],
  law: {
    statement: '書き出しの失敗は送った範囲にだけ知らせ、選択の失敗をログインの案内に替えない。',
    authority: 'Issue #351 P16・PR #385',
    limits: '全件、選択分の表示と直近の失敗の有無。',
  },
  histories: (['all', 'selected'] as const).flatMap((mode) =>
    ([null, 'all', 'selected'] as const).map((failed) => ({ mode, failed })),
  ),
  label: ({ mode, failed }) => `${mode}/${failed}`,
  model: ({ mode, failed }) => {
    if (mode === 'all' && failed === 'all') return 'downloadFailed';
    if (mode === 'selected' && failed === 'selected') return 'selectionFailed';
    return null;
  },
  driver: ({ mode, failed }, observe) => observe('案内', downloadFailure(mode, failed)),
  check: (_, trace, expected) => differs('案内', '失敗した範囲', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '選択の失敗にログインを案内する',
      history: { enumerated: 'selected/selected' },
      law: '失敗した範囲',
      corrupt: () => [{ checkpoint: '案内', value: 'downloadFailed' }],
    },
  ],
});
oracleProperty({
  id: 'own-export-filter',
  owns: ['lib/export-selection.ts#exportFilters'],
  law: {
    authority: '#351 P20',
    statement: '所有分の検索条件だけを受け取り、タイトル・本文とタグの空欄は絞り込まない。',
    limits: '6種類の状態、共同編集と不明値、語句とタグの空白・指定ありを組み合わせる。',
  },
  histories: [
    'all',
    'public',
    'restricted',
    'private',
    'unpublished',
    'changed',
    'co_editing',
    'unknown',
  ].flatMap((state) =>
    [false, true].flatMap((search) => [false, true].map((tag) => ({ state, search, tag }))),
  ),
  label: ({ state, search, tag }) => [state, search, tag].join('/'),
  model: ({ state, search, tag }) => ({
    state: state === 'co_editing' || state === 'unknown' ? 'all' : state,
    ...(search && { q: '離島' }),
    ...(tag && { tag: '見積' }),
  }),
  driver: ({ state, search, tag }, observe) => {
    observe('取得', exportFilters(state, search ? ' 離島 ' : ' ', tag ? ' 見積 ' : ' '));
  },
  check: (_, trace, expected) => differs('取得', '絞り込み', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '共同編集分も対象にする',
      history: { enumerated: 'co_editing/false/false' },
      law: '絞り込み',
      corrupt: () => [{ checkpoint: '取得', value: { state: 'co_editing' } }],
    },
  ],
});
