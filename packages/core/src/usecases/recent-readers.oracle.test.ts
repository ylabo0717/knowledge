import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteOwner } from '../domain/note.js';
import { recentReaders } from './recent-readers.js';

/** ノートの読める人。c は無効になった人 */
const CREWS = ['a', 'ab', 'ba', 'c', 'ac'] as const;
type Crew = (typeof CREWS)[number];
const person = (id: string): NoteOwner => ({
  id,
  handle: id,
  displayName: id,
  disabled: id === 'c',
});

const histories: Crew[][] = [[]];
for (const history of histories) {
  if (history.length < 4) for (const crew of CREWS) histories.push([...history, crew]);
}
// 返す数の上限を超える、違う人たちのノート
const many = Array.from({ length: 7 }, (_, i) => 'pqrstuv'.slice(0, i + 1) as Crew);
histories.push(many, [...many, ...many]);

oracleProperty({
  id: 'recent-readers',
  owns: ['src/usecases/recent-readers.ts#recentReaders'],
  law: {
    statement:
      '前に公開したノートの読める人を、新しい順に 5 組まで返す。いま選べない人は除き、残る人が同じノートは新しいほうだけにする。',
    authority: 'issue #550 の完了条件',
    limits: 'どのノートを読むかと並びは、adapters の共通テストで確かめる。',
  },
  histories,
  label: (history) => history.join('、') || 'ノートがない',
  model: (history) => {
    const groups: string[] = [];
    for (const [index, crew] of history.entries()) {
      const names = [...crew].filter((id) => id !== 'c').toSorted();
      const newer = history.slice(0, index);
      const same = newer.some(
        (other) =>
          [...other]
            .filter((id) => id !== 'c')
            .toSorted()
            .join() === names.join(),
      );
      if (names.length > 0 && !same) groups.push(`n-${index}: ${names.join()}`);
    }
    return groups.slice(0, 5);
  },
  driver: async (history, observe) => {
    const deps = {
      notes: {
        listOwnRestricted: async (_: string, limit: number) =>
          history
            .map((crew, i) => ({ id: `n-${i}`, title: crew, readers: [...crew].map(person) }))
            .slice(0, limit),
      },
    };
    try {
      const groups = await recentReaders(deps, { kind: 'session', userId: 'me', role: 'member' });
      observe(
        '組',
        groups.map(
          ({ id, readers }) =>
            `${id}: ${readers
              .map((r) => r.id)
              .toSorted()
              .join()}`,
        ),
      );
    } catch (error) {
      observe('組', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('組', '同じ人たちは 1 つにまとめる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '同じ人たちを 2 つ並べる',
      history: { enumerated: 'ab、ba' },
      law: '同じ人たちは 1 つにまとめる',
      corrupt: () => [{ checkpoint: '組', value: ['n-0: a,b', 'n-1: a,b'] }],
    },
  ],
});
