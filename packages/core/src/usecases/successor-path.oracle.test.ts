import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { findSuccessor } from './notes.js';

const long = Array.from({ length: 16 }, (_, i) => String(i));
const paths = [
  { name: 'なし', targets: [], stop: undefined },
  { name: '終点', targets: ['b'], stop: undefined },
  { name: '直線', targets: ['b', 'c'], stop: undefined },
  { name: '自分', targets: ['a'], stop: 'cycle' },
  { name: '元に戻る', targets: ['b', 'a'], stop: 'cycle' },
  { name: '途中に戻る', targets: ['b', 'c', 'b'], stop: 'cycle' },
  { name: '上限で終点', targets: long, stop: undefined },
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
      '読み手と各案内元の持ち主がともに読める先だけをたどる。同じノートに戻る場合と16件を超える場合を区別する。',
    authority: 'GitHub #358 R12 と SECURITY.md の非公開ノートの扱い',
    limits:
      '直線、起点と途中への循環、16件の前後。各段階で一人の権限を外して戻す。実際の認可は接続口でも検証する。',
  },
  histories,
  label: (h) => [h.name, h.hidden, h.denied].join('・'),
  model: ({ targets, stop, hidden }) =>
    [false, true, false].map((changed) => {
      const blocked = changed && hidden >= 0;
      const first = targets[0];
      return {
        案内:
          !first || (blocked && hidden === 0)
            ? null
            : {
                id: first,
                title: `題-${first}`,
                status: targets.length > 1 || first === 'a' ? 'outdated' : 'normal',
                ...(!blocked && stop ? { stop } : {}),
              },
        照会: targets
          .slice(0, blocked ? hidden + 1 : 17)
          .map((target, i) => [target, owner(targets[i - 1] ?? 'a'), 'viewer']),
      };
    }),
  driver: async ({ targets, hidden, denied }, observe) => {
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
            status: successorId ? ('outdated' as const) : ('normal' as const),
          };
        },
      };
      try {
        const result = await findSuccessor(
          { notes },
          { kind: 'session', role: 'member', userId: 'viewer' },
          {
            id: 'a',
            owner: { id: owner('a'), handle: 'a', displayName: 'a', disabled: false },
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
      name: '読めなくなった先の循環を伝える',
      history: { enumerated: '途中に戻る・1・読み手' },
      law: '案内と照会',
      corrupt: (trace) => trace.map((o, i) => (i === 1 ? { ...o, value: trace[0]?.value } : o)),
    },
  ],
});
