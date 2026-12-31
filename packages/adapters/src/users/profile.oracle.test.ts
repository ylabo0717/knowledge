import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryUserRepository } from './memory.js';

const savedAt = new Date('2026-12-31T00:00:00Z');
const old = { affiliation: '', bio: '', interests: [] };
const changes = {
  none: {},
  retry: { displayName: '新しい名前', introduction: { ...old, bio: '新しい紹介', savedAt } },
  nameOnly: { displayName: '新しい名前' },
  introOnly: { introduction: { ...old, bio: '新しい紹介', savedAt } },
  sameName: { displayName: '新しい名前', introduction: { ...old, bio: '紹介', savedAt } },
  sameIntro: { displayName: '別の名前', introduction: { ...old, bio: '新しい紹介', savedAt } },
  name: { displayName: '別の名前' },
  affiliation: { introduction: { ...old, affiliation: '開発部', savedAt } },
  bio: { introduction: { ...old, bio: '紹介', savedAt } },
  retryAffiliation: { introduction: { ...old, bio: '新しい紹介', affiliation: '開発部', savedAt } },
  retryInterests: { introduction: { ...old, bio: '新しい紹介', interests: ['検索'], savedAt } },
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
      '表示名と自己紹介（所属・ひとこと・興味をまとめて）は別々に、確認時と同じか、送る値と一致すれば受け付ける。書き換える項目に一つでもそのどちらでもないものがあれば何も書かない。',
    authority: 'Issue #484',
    limits: '同じ時刻の2画面。SQLの条件と同時書き込みは共通テストで確かめる。',
  },
  histories,
  label: ({ other, write }) => `${other}/${write}`,
  model: ({ other, write }) => {
    const nameConflict = other === 'name' || other === 'sameIntro';
    const introConflict = [
      'sameName',
      'bio',
      'affiliation',
      'interests',
      'retryAffiliation',
      'retryInterests',
    ].includes(other);
    const ok = (!nameConflict || write === 'intro') && (!introConflict || write === 'name');
    const after = changes[other];
    return [
      ok,
      ok && write !== 'intro' ? '新しい名前' : 'displayName' in after ? after.displayName : '最初',
      'introduction' in after ? after.introduction.affiliation : '',
      ok && write !== 'name' ? '新しい紹介' : 'introduction' in after ? after.introduction.bio : '',
      'introduction' in after ? after.introduction.interests : [],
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
      name: 'ひとことだけが同じなら再送とみなす',
      history: { enumerated: 'retryAffiliation/intro' },
      law: '更新した項目',
      corrupt: () => [{ checkpoint: '保存', value: [true, '最初', '', '新しい紹介', []] }],
    },
    {
      name: '再送を拒む',
      history: { enumerated: 'retry/both' },
      law: '更新した項目',
      corrupt: () => [{ checkpoint: '保存', value: [false, '新しい名前', '', '新しい紹介', []] }],
    },
    {
      name: '同じ表示名を理由に自己紹介を上書きする',
      history: { enumerated: 'sameName/both' },
      law: '更新した項目',
      corrupt: () => [{ checkpoint: '保存', value: [true, '新しい名前', '', '新しい紹介', []] }],
    },
    {
      name: '所属が変わっても上書きする',
      history: { enumerated: 'affiliation/intro' },
      law: '更新した項目',
      corrupt: () => [{ checkpoint: '保存', value: [true, '最初', '', '新しい紹介', []] }],
    },
  ],
});
