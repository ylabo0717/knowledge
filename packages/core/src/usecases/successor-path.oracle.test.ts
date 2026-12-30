import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteSummary } from '../domain/note.js';
import { findSuccessor, setNoteStatus } from './notes.js';

const long = Array.from({ length: 16 }, (_, i) => String(i));
const paths = [
  { name: 'なし', targets: [], stop: undefined },
  { name: '終点', targets: ['b'], stop: undefined },
  { name: '直線', targets: ['b', 'c'], stop: undefined },
  { name: '古いまま終点', targets: ['b', 'c'], stop: undefined },
  { name: '自分', targets: ['a'], stop: 'cycle' },
  { name: '元に戻る', targets: ['b', 'a'], stop: 'cycle' },
  { name: '途中に戻る', targets: ['b', 'c', 'b'], stop: 'cycle' },
  { name: '上限で終点', targets: long, stop: undefined },
  { name: '上限の次で終点', targets: [...long, '16'], stop: 'limit' },
  { name: '上限で戻る', targets: [...long, 'a'], stop: 'cycle' },
  { name: '長いだけ', targets: [...long, '16', '17'], stop: 'limit' },
];
const histories = paths.flatMap((path) => [
  { ...path, hidden: -1, denied: 'なし' },
  ...path.targets
    .slice(0, 17)
    .flatMap((_, hidden) =>
      ['読み手', '案内元の持ち主'].map((denied) => ({ ...path, hidden, denied })),
    ),
]);
const owner = (id: string) => `持ち主-${id}`;
oracleProperty({
  id: 'successor-path',
  owns: ['src/usecases/notes.ts#findSuccessor'],
  law: {
    statement:
      '読み手と各案内元の持ち主がともに読める先だけをたどる。同じノートに戻る場合と16件を超える場合を区別する。途中に古い案内があれば、古い印のない終点を示す。',
    authority: 'GitHub #358 R12・R13 と SECURITY.md の非公開ノートの扱い',
    limits:
      '直線、起点と途中への循環、16件の前後。各段階で一人の権限を外して戻す。実際の認可は接続口でも検証する。',
  },
  histories,
  label: (h) => [h.name, h.hidden, h.denied].join('・'),
  model: ({ name, targets, stop, hidden }) =>
    [false, true, false].map((changed) => {
      const blocked = changed && hidden >= 0;
      const first = targets[0];
      const end = targets.at(-1);
      return {
        案内:
          !first || (blocked && hidden === 0)
            ? null
            : {
                id: first,
                title: `題-${first}`,
                status: targets.length > 1 || first === 'a' ? 'outdated' : 'normal',
                ...(!blocked && stop ? { stop } : {}),
                ...(!blocked && (name === '直線' || name === '上限で終点')
                  ? { current: { id: end, title: `題-${end}` } }
                  : {}),
              },
        照会: targets
          .slice(0, blocked ? hidden + 1 : 17)
          .map((target, i) => [target, owner(targets[i - 1] ?? 'a'), 'viewer']),
      };
    }),
  driver: async ({ name, targets, hidden, denied }, observe) => {
    const path = ['a', ...targets];
    for (const changed of [false, true, false]) {
      const calls: string[][] = [];
      const notes = {
        async findSuccessorStep(id: string, from: string, reader: string) {
          if (calls.length >= 17) throw new Error('探索の上限を超えた');
          const step = calls.length;
          calls.push([id, from, reader]);
          if (
            changed &&
            step === hidden &&
            (denied === '読み手' ? reader === 'viewer' : from === owner(path[step] ?? ''))
          )
            return null;
          const successorId = path[path.indexOf(id) + 1] ?? null;
          return {
            id,
            title: `題-${id}`,
            ownerId: owner(id),
            successorId,
            status:
              successorId || name === '古いまま終点' ? ('outdated' as const) : ('normal' as const),
          };
        },
      };
      try {
        const result = await findSuccessor(
          { notes },
          { kind: 'session', role: 'member', userId: 'viewer' },
          {
            id: 'a',
            owner: { id: owner('a') },
            successorId: targets[0] ?? null,
          },
        );
        observe('閲覧', { 案内: result, 照会: calls });
      } catch (error) {
        observe('閲覧', { 例外: String(error) });
      }
    }
  },
  check: (_, trace, expected) =>
    differs(
      '閲覧',
      '案内と照会',
      trace.map((o) => o.value),
      expected,
    ) ?? pass,
  calibrations: [
    {
      name: '途中の閲覧権限を失っても近道を残す',
      history: { enumerated: '直線・0・読み手' },
      law: '案内と照会',
      corrupt: (trace) => trace.map((o, i) => (i === 1 ? { ...o, value: trace[0]?.value } : o)),
    },
    {
      name: '読めなくなった先の循環を伝える',
      history: { enumerated: '途中に戻る・1・読み手' },
      law: '案内と照会',
      corrupt: (trace) => trace.map((o, i) => (i === 1 ? { ...o, value: trace[0]?.value } : o)),
    },
  ],
});

oracleProperty({
  id: 'saved-successor',
  owns: ['src/usecases/notes.ts#setNoteStatus'],
  law: {
    statement:
      '保存した案内にも閲覧と同じ上限を適用する。保存直後に見えなくなれば、選択時に確認した題だけを返す。選択していない非公開の先は明かさない。',
    authority: 'PUT /notes/{id}/status と GET /notes/{id} の successor、#392 の17件目の指摘',
    limits:
      '保存が成功した直線と、保存後に17件目で起点に戻る案内が見える場合。印だけの変更、選択、保存直後の非公開化を組み合わせる。保存の可否は successor の検査で確認する。',
  },
  histories: [
    { length: 16, stop: undefined },
    { length: 17, stop: 'limit' },
    { length: 18, stop: 'limit' },
    { length: 17, stop: 'cycle' },
  ].flatMap((path) =>
    [true, false].flatMap((select) => [true, false].map((lost) => ({ ...path, select, lost }))),
  ),
  label: ({ length, stop, select, lost }) =>
    [
      stop === 'cycle' ? '起点に戻る' : length,
      select ? '選択' : '印のみ',
      lost ? '非公開化' : '公開',
    ].join('・'),
  model: ({ stop, select, lost }) => ({
    kind: 'changed',
    status: 'outdated',
    successor:
      lost && !select
        ? null
        : {
            id: '1',
            title: '先頭',
            status: 'outdated',
            ...(!lost && stop ? { stop } : {}),
            ...(!lost && !stop ? { current: { id: '16', title: '途中' } } : {}),
          },
  }),
  driver: async ({ length, stop, select, lost }, observe) => {
    const notes = {
      findSummaries: async () => [
        { id: '1', title: '先頭', status: 'outdated', published: true } as NoteSummary,
      ],
      setStatus: async () => ({ status: 'outdated', successorId: '1' }),
      findSuccessorStep: async (id, from, reader) =>
        lost || from !== 'u' || reader !== 'u'
          ? null
          : {
              id,
              title: id === '1' ? '先頭' : '途中',
              status: id === String(length) ? 'normal' : 'outdated',
              ownerId: 'u',
              successorId:
                stop === 'cycle' && id === '16'
                  ? 'a'
                  : id === 'a'
                    ? '1'
                    : id === String(length)
                      ? null
                      : String(Number(id) + 1),
            },
    } satisfies Parameters<typeof setNoteStatus>[0]['notes'];
    try {
      observe(
        '保存',
        await setNoteStatus(
          { notes, clock: { now: () => new Date(0) } },
          { kind: 'session', role: 'member', userId: 'u' },
          'A',
          { status: 'outdated', ...(select ? { successorId: '1' } : {}) },
        ),
      );
    } catch (error) {
      observe('保存', { 例外: String(error) });
    }
  },
  check: (_, trace, expected) => differs('保存', '保存後の案内', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '保存直後だけ上限を落とす',
      history: { enumerated: '17・選択・公開' },
      law: '保存後の案内',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: {
            kind: 'changed',
            status: 'outdated',
            successor: { id: '1', title: '先頭', status: 'outdated' },
          },
        })),
    },
  ],
});
