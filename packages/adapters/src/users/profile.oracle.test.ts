import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryUserRepository } from './memory.js';

const savedAt = new Date('2026-12-31T00:00:00Z');
const old = { affiliation: '', bio: '', interests: [] };
const changes = {
  none: {},
  retry: { displayName: '新しい名前', introduction: { ...old, bio: '新しい紹介', savedAt } },
  name: { displayName: '別の名前' },
  affiliation: { introduction: { ...old, affiliation: '開発部', savedAt } },
  bio: { introduction: { ...old, bio: '紹介', savedAt } },
  interests: { introduction: { ...old, interests: ['検索'], savedAt } },
};
const histories = (Object.keys(changes) as (keyof typeof changes)[]).flatMap((other) =>
  (['name', 'intro', 'both'] as const).map((write) => ({ other, write })),
);

oracleProperty({
  id: 'profile-base',
  owns: ['src/users/memory.ts#MemoryUserRepository.updateProfile'],
  law: {
    statement:
      '書き換える表示名や自己紹介が確認後に変わったら、どの項目も上書きしない。別の項目だけの変更は妨げない。',
    authority: 'Issue #484',
    limits: '同じ時刻の2画面。SQLの条件と同時書き込みは共通テストで確かめる。',
  },
  histories,
  label: ({ other, write }) => `${other}/${write}`,
  model: ({ other, write }) => {
    if (other === 'retry') return [true, '新しい名前', '', '新しい紹介', []];
    const name = other === 'name';
    const intro = other !== 'none' && !name;
    const ok = !(name && write !== 'intro') && !(intro && write !== 'name');
    return [
      ok,
      ok && write !== 'intro' ? '新しい名前' : name ? '別の名前' : '最初',
      other === 'affiliation' ? '開発部' : '',
      ok && write !== 'name' ? '新しい紹介' : other === 'bio' ? '紹介' : '',
      other === 'interests' ? ['検索'] : [],
    ];
  },
  driver: async ({ other, write }, observe) => {
    try {
      const users = new MemoryUserRepository();
      const id = users.insert({ handle: 'alice', displayName: '最初' });
      await users.updateProfile(id, changes[other]);
      const result = await users.updateProfile(id, {
        ...(write !== 'intro' && { displayName: '新しい名前', baseDisplayName: '最初' }),
        ...(write !== 'name' && {
          introduction: { ...old, bio: '新しい紹介', savedAt },
          baseIntroduction: old,
        }),
      });
      const user = await users.findById(id);
      const after = user?.introduction;
      observe('保存', [
        result !== null,
        user?.displayName,
        after?.affiliation,
        after?.bio,
        after?.interests,
      ]);
    } catch (error) {
      observe('保存', String(error));
    }
  },
  check: (_, trace, expected) => differs('保存', '更新した項目', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '所属が変わっても上書きする',
      history: { enumerated: 'affiliation/intro' },
      law: '更新した項目',
      corrupt: () => [{ checkpoint: '保存', value: [true, '最初', '', '新しい紹介', []] }],
    },
  ],
});
