import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { User } from '../ports/index.js';
import { matchPeople, type PersonMatch } from './mentions.js';

/** いるかもしれない人。「田中 太郎」は 2 人いることがある */
const people = {
  tanaka: { displayName: '田中 太郎', email: 'tanaka@example.com' },
  tanaka2: { displayName: '田中太郎', email: 'taro@example.com' },
  sato: { displayName: 'tanaka', email: 'sato@example.com' },
  gone: { displayName: '利用を終了した人', email: 'gone@example.com', disabled: true },
  twin: { displayName: '山本', email: 'twin@example.com' },
  shop: { displayName: '山田@営業', email: 'shop@example.com' },
  me: { displayName: '山本', email: 'me@example.com' },
} as const;
type Handle = keyof typeof people;
const others = ['tanaka', 'tanaka2', 'sato', 'gone', 'twin', 'shop'] as const;
const crowds = [...Array(2 ** others.length).keys()].map((bits): Handle[] => [
  'me',
  ...others.filter((_, i) => bits & (1 << i)),
]);

/** 入れた文字ごとの、ぴったり当たる人と、一部だけ当たる人 */
const entries: Record<string, { exact: Handle[]; part: Handle[] }> = {
  '田中 太郎': { exact: ['tanaka', 'tanaka2'], part: [] },
  田中太郎: { exact: ['tanaka', 'tanaka2'], part: [] },
  田中: { exact: [], part: ['tanaka', 'tanaka2'] },
  '@tanaka': { exact: ['tanaka', 'sato'], part: ['tanaka2'] },
  ＴＡＮＡＫＡ２: { exact: ['tanaka2'], part: [] },
  sato: { exact: ['sato'], part: [] },
  'TARO@example.com': { exact: ['tanaka2'], part: [] },
  'ｔａｒｏ＠example.com': { exact: ['tanaka2'], part: [] },
  '山田@営業': { exact: ['shop'], part: [] },
  '山田＠': { exact: [], part: ['shop'] },
  'sato@example.co': { exact: [], part: [] },
  'gone@example.com': { exact: [], part: [] },
  利用を終了した人: { exact: [], part: [] },
  山本: { exact: ['me', 'twin'], part: [] },
  'me@example.com': { exact: ['me'], part: [] },
  いない人: { exact: [], part: [] },
  // 名前もユーザー名も書いていない
  '@': { exact: [], part: [] },
  '＠': { exact: [], part: [] },
};
const histories = crowds.flatMap((crowd) =>
  // 候補を読む数の上限に届くほど、似た名前の人がいるか
  [false, true].flatMap((crowded) =>
    Object.keys(entries).map((entry) => ({ crowd, entry, crowded })),
  ),
);
type History = (typeof histories)[number];

const userOf = (handle: Handle): User =>
  ({
    id: `u-${handle}`,
    handle,
    disabled: false,
    pending: false,
    introduction: { affiliation: '' },
    ...people[handle],
  }) as unknown as User;
const fold = (s: string) => s.normalize('NFKC').toLowerCase().replaceAll(' ', '');

async function match({ crowd, entry, crowded }: History) {
  const deps = {
    users: {
      findById: async () => userOf('me'),
      findByEmail: async (email: string) =>
        crowd.map(userOf).find((user) => user.email === email) ?? null,
      searchActive: async (query: { text: string; excludeId: string; limit: number }) => {
        const found = crowd
          .map(userOf)
          .filter((u) => !u.disabled && u.id !== query.excludeId)
          .filter((u) => [u.displayName, u.handle].some((s) => fold(s).includes(fold(query.text))));
        const alike = Array.from({ length: query.limit }, (_, i) => ({
          ...userOf('gone'),
          id: `u-${i}`,
          handle: `alike-${i}`,
        }));
        return [...found, ...(crowded ? alike : [])].slice(0, query.limit);
      },
    },
  } as unknown as Parameters<typeof matchPeople>[0];
  const [found] = await matchPeople(deps, { kind: 'session', userId: 'u-me', role: 'member' }, [
    entry,
  ]);
  return shown(found);
}
const shown = (found: PersonMatch | undefined) => ({
  kind: found?.kind,
  handles: found?.users.map((u) => u.handle).filter((h) => !h.startsWith('alike')) ?? [],
});

oracleProperty({
  id: 'match-people',
  owns: ['src/usecases/mentions.ts#matchPeople'],
  law: {
    statement:
      '入れた文字が、いま有効な 1 人の名前・ユーザー名・メールアドレスとぴったり同じときだけ、その人に決める。同じ名前の人がいるか、一部だけが同じなら選ばせ、メールアドレスは全部が同じ人だけを返す。自分に当たれば加えず、自分だと知らせる（同じ名前の人がいれば、その人を選ばせる）。',
    authority: 'issue #550 の完了条件',
    limits: '名前の照合のしかた（全角・半角など）は adapters の共通テストで確かめる。',
  },
  histories,
  label: ({ crowd, entry, crowded }) =>
    `「${entry}」・${crowd.join('、')}${crowded ? '・似た名前の人が多い' : ''}`,
  model: ({ crowd, entry, crowded }) => {
    const here = (handles: Handle[]) => handles.filter((handle) => crowd.includes(handle));
    const { exact = [], part = [] } = entries[entry] ?? {};
    if (/^[@＠]$/.test(entry)) return { kind: 'none', handles: [] };
    const mail = /[@＠]example/.test(entry);
    const exacts = here(exact).filter((handle) => handle !== 'me');
    // 自分と同じ名前の人がいれば、自分だと決めない
    if (exact.includes('me')) {
      return exacts.length > 0 ? { kind: 'some', handles: exacts } : { kind: 'self', handles: [] };
    }
    const parts = here(part);
    if (mail)
      return exacts.length > 0 ? { kind: 'one', handles: exacts } : { kind: 'none', handles: [] };
    if (exacts.length === 1) return { kind: 'one', handles: exacts };
    if (exacts.length > 1) return { kind: 'some', handles: exacts };
    return { kind: parts.length > 0 || crowded ? 'some' : 'none', handles: parts };
  },
  driver: async (history, observe) => {
    try {
      observe('見つけた人', await match(history));
    } catch (error) {
      observe('見つけた人', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('見つけた人', '1 人に決まるときだけ決める', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '同じ名前の人がいても先頭の人に決める',
      history: { enumerated: '「田中 太郎」・me、tanaka、tanaka2' },
      law: '1 人に決まるときだけ決める',
      corrupt: () => [{ checkpoint: '見つけた人', value: { kind: 'one', handles: ['tanaka'] } }],
    },
  ],
});
