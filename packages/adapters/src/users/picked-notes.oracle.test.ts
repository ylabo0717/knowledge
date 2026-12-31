import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryUserRepository } from './memory.js';

// 一文字を1件のノートとする。先頭だけ同じものと、順序だけ違うものも入れる。
const lists = ['', 'a', 'ab', 'ac', 'ba', 'abc'];
const histories = lists.flatMap((base) =>
  lists.flatMap((current) => lists.map((next) => ({ base, current, next }))),
);

oracleProperty({
  id: 'picked-notes-repository',
  owns: ['src/users/memory.ts#MemoryUserRepository.updateProfile'],
  law: {
    statement:
      '保存先の並びが確認したときと違えば、同時に送る設定も含めて何も書き込まず null を返す。',
    authority: 'Issue #484',
    limits: '並びを合わせる処理の後の最後の書き込み。PostgreSQLの同時実行は共通テストで検査する。',
  },
  histories,
  label: ({ base, current, next }) =>
    [base, current, next].map((order) => order || 'empty').join('/'),
  model: ({ base, current, next }) =>
    base === current ? [true, [...next], '新しい名前 +'] : [false, [...current], '最初'],
  driver: async ({ base, current, next }, observe) => {
    try {
      const users = new MemoryUserRepository();
      const id = users.insert({ handle: 'alice', displayName: '最初' });
      await users.updateProfile(id, { pickedNoteIds: [...current] });
      const saved = await users.updateProfile(id, {
        basePickedNoteIds: [...base],
        pickedNoteIds: [...next],
        baseDisplayName: '最初',
        displayName: '新しい名前 +',
      });
      const after = await users.findById(id);
      observe('保存', [saved !== null, after?.pickedNoteIds, after?.displayName]);
    } catch (error) {
      observe('保存', String(error));
    }
  },
  check: (_, trace, expected) => differs('保存', '並びと名前', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '並び替えを見逃して消す',
      history: { enumerated: 'ab/ba/empty' },
      law: '並びと名前',
      corrupt: () => [{ checkpoint: '保存', value: [true, [], '新しい名前 +'] }],
    },
    {
      name: '競合を断っても表示名だけ保存する',
      history: { enumerated: 'empty/a/abc' },
      law: '並びと名前',
      corrupt: () => [{ checkpoint: '保存', value: [false, ['a'], '新しい名前 +'] }],
    },
  ],
});
