import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { NoteSummary } from '../domain/note.js';
import type { NoteRepository, User, UserRepository } from '../ports/index.js';
import { pickNotes } from './picked-notes.js';

const cases = [
  ['利用者なし', '', '', 'a', 'not_found'],
  ['保存のたびに競合', 'a', 'a', 'ab', 'conflict'],
  ['選んだ後に持ち主が変わった', 'a', 'ax', 'ab', 'conflict'],
  ['入れ替えを再送', 'ab', 'ac', 'ac', 'ac'],
  ['追加なし', 'a', 'a', 'ab', 'ab'],
  ['空から同時追加', '', 'b', 'c', 'bc'],
  ['同時追加', 'a', 'ab', 'ac', 'abc'],
  ['同じものを追加', 'a', 'ab', 'ab', 'ab'],
  ['同じものを再送', 'a', 'abc', 'ab', 'abc'],
  ['上限に達した', 'ab', 'abc', 'abd', 'conflict'],
  ['外した後に追加', 'ab', 'a', 'abc', 'conflict'],
  ['入れ替えた後に追加', 'ab', 'ac', 'abd', 'conflict'],
  ['順序を変えた後に追加', 'ab', 'ba', 'abc', 'conflict'],
  ['並べ替え', 'ab', 'ab', 'ba', 'ba'],
  ['同時に並べ替え', 'abc', 'bac', 'bca', 'conflict'],
  ['入れ替え', 'abc', 'abc', 'adc', 'adc'],
  ['同時に入れ替え', 'abc', 'dbc', 'adc', 'conflict'],
  ['追加の後に外す', 'ab', 'abc', 'b', 'conflict'],
  ['すべて外す', 'ab', 'ab', '', ''],
  ['再送後に追加', 'a', 'ab', 'a', 'conflict'],
  ['ほかの人のもの', 'a', 'a', 'ax', 'not_found'],
  ['未公開', 'a', 'a', 'ay', 'not_found'],
  ['ゴミ箱を除いた表示から追加', 'a', 'az', 'ab', 'ab'],
] as const;

oracleProperty({
  id: 'picked-notes-confirmed',
  owns: ['src/usecases/picked-notes.ts#pickNotes', 'src/usecases/picked-notes.ts#combinePicks'],
  law: {
    statement:
      '確認した順に更新し、別の画面の追加と両立する場合だけ末尾に追加する。入れ替えや上限超過では現在の並びを残す。',
    authority: 'Issue #484',
    limits: '上限3件、1文字を1件とした2画面の操作。保存先での競合は実DBの共通テストでも確かめる。',
  },
  histories: cases.flatMap(([name, base, current, request, result]) =>
    [false, true].map((late) => ({ name, base, current, request, result, late })),
  ),
  label: ({ name, late }) => name + (late ? '・保存直前' : '・読取前'),
  model: ({ current, result }) => [
    result,
    result === 'conflict' || result === 'not_found' ? current : result,
  ],
  driver: async ({ name, base, current, request, late }, observe) => {
    let failed = 0;
    let stored: string = late ? base : current;
    const users = {
      findById: async () =>
        name === '利用者なし' ? null : ({ pickedNoteIds: [...stored] } as User),
      updateProfile: async (_, changes) => {
        if (name === '保存のたびに競合' && failed++ < 3) return null;
        if (late) {
          stored = current;
          late = false;
        }
        if (changes.basePickedNoteIds && changes.basePickedNoteIds.join('') !== stored) return null;
        stored = changes.pickedNoteIds?.join('') ?? '';
        return { pickedNoteIds: [...stored] } as User;
      },
    } satisfies Pick<UserRepository, 'findById' | 'updateProfile'>;
    const notes = {
      findSummaries: async (ids) =>
        ids
          .filter((id) => id !== 'z')
          .map(
            (id) =>
              ({
                id,
                published: id !== 'y',
                owner: { id: id === 'x' ? 'bob' : 'alice' },
              }) as NoteSummary,
          ),
    } satisfies Pick<NoteRepository, 'findSummaries'>;
    try {
      const result = await pickNotes(
        { users, notes },
        { kind: 'session', role: 'member', userId: 'alice' },
        [...request],
        [...base],
        3,
      );
      observe('選択', [
        result === null
          ? 'not_found'
          : result === 'conflict'
            ? result
            : result.map((n) => n.id).join(''),
        stored,
      ]);
    } catch (error) {
      observe('選択', String(error));
    }
  },
  check: (_, trace, expected) => differs('選択', '結果と保存順', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '別のタブで足したノートを消す',
      history: { enumerated: '同時追加・保存直前' },
      law: '結果と保存順',
      corrupt: () => [{ checkpoint: '選択', value: ['ac', 'ac'] }],
    },
  ],
});
