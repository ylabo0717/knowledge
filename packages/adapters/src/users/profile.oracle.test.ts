import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryUserRepository } from './memory.js';

const savedAt = new Date('2026-12-31T00:00:00Z');
// 全項目で3者の値を変え、興味は並びの違いも含める。
const initial = {
  base: { displayName: '最初', affiliation: '', bio: '', interests: [] },
  sent: {
    displayName: '新しい名前',
    affiliation: '研究部',
    bio: '新しい紹介',
    interests: ['和食', '洋食', '写真', 'C++', '設計'],
  },
  other: {
    displayName: '別の名前',
    affiliation: '開発部',
    bio: '紹介',
    interests: ['洋食', '和食', '写真', 'C++', '設計'],
  },
};
const previous = {
  displayName: '最初',
  affiliation: '営業部',
  bio: '前の紹介',
  interests: ['旅行', '写真'],
};
const examples = {
  initial,
  replace: { ...initial, base: previous },
  clear: { ...initial, base: previous, sent: { ...initial.base, displayName: '新しい名前' } },
};
const sources = ['base', 'sent', 'other'] as const;
const combinations = sources.flatMap((name) =>
  sources.flatMap((affiliation) =>
    sources.flatMap((bio) =>
      sources.flatMap((interests) =>
        (['name', 'intro', 'both'] as const).map((write) => ({
          name,
          affiliation,
          bio,
          interests,
          write,
        })),
      ),
    ),
  ),
);
const histories = (['initial', 'replace', 'clear'] as const).flatMap((example) =>
  combinations.map((combination) => ({ ...combination, example })),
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
  label: ({ name, affiliation, bio, interests, write, example }) =>
    [name, affiliation, bio, interests, write, ...(example === 'initial' ? [] : [example])].join(
      '/',
    ),
  model: ({ name, affiliation, bio, interests, write, example }) => {
    const values = examples[example];
    const introAgrees = affiliation === bio && bio === interests && bio !== 'other';
    const ok = (name !== 'other' || write === 'intro') && (introAgrees || write === 'name');
    const changeIntro = ok && write !== 'name';
    return [
      ok,
      values[ok && write !== 'intro' ? 'sent' : name].displayName,
      values[changeIntro ? 'sent' : affiliation].affiliation,
      values[changeIntro ? 'sent' : bio].bio,
      values[changeIntro ? 'sent' : interests].interests,
    ];
  },
  driver: async ({ name, affiliation, bio, interests, write, example }, observe) => {
    try {
      const values = examples[example];
      const { displayName: baseDisplayName, ...baseIntroduction } = values.base;
      const { displayName, ...introduction } = values.sent;

      const users = new MemoryUserRepository();
      const id = users.insert({ handle: 'alice', displayName: baseDisplayName });
      await users.updateProfile(id, { introduction: { ...baseIntroduction, savedAt } });
      await users.updateProfile(id, {
        displayName: values[name].displayName,
        introduction: {
          affiliation: values[affiliation].affiliation,
          bio: values[bio].bio,
          interests: values[interests].interests,
          savedAt,
        },
      });
      const result = await users.updateProfile(id, {
        ...(write !== 'intro' && { displayName, baseDisplayName }),
        ...(write !== 'name' && { introduction: { ...introduction, savedAt }, baseIntroduction }),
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
      name: '入れ替えた興味に前の値を残す',
      history: { enumerated: 'base/base/base/base/intro/replace' },
      law: '更新した項目',
      corrupt: () => [
        {
          checkpoint: '保存',
          value: [
            true,
            '最初',
            '研究部',
            '新しい紹介',
            ['旅行', '写真', '和食', '洋食', 'C++', '設計'],
          ],
        },
      ],
    },
    {
      name: '自己紹介を空にしても興味が残る',
      history: { enumerated: 'base/base/base/base/intro/clear' },
      law: '更新した項目',
      corrupt: () => [{ checkpoint: '保存', value: [true, '最初', '', '', ['旅行', '写真']] }],
    },

    {
      name: '自己紹介の一部だけ送る値と一致すれば受け付ける',
      history: { enumerated: 'base/base/sent/base/intro' },
      law: '更新した項目',
      corrupt: () => [
        {
          checkpoint: '保存',
          value: [true, '最初', '研究部', '新しい紹介', ['和食', '洋食', '写真', 'C++', '設計']],
        },
      ],
    },
    {
      name: '興味の順序の違いを無視する',
      history: { enumerated: 'base/sent/sent/other/intro' },
      law: '更新した項目',
      corrupt: () => [
        {
          checkpoint: '保存',
          value: [true, '最初', '研究部', '新しい紹介', ['和食', '洋食', '写真', 'C++', '設計']],
        },
      ],
    },
    {
      name: '再送を拒む',
      history: { enumerated: 'sent/sent/sent/sent/both' },
      law: '更新した項目',
      corrupt: () => [
        {
          checkpoint: '保存',
          value: [
            false,
            '新しい名前',
            '研究部',
            '新しい紹介',
            ['和食', '洋食', '写真', 'C++', '設計'],
          ],
        },
      ],
    },
    {
      name: '同じ表示名を理由に自己紹介を上書きする',
      history: { enumerated: 'sent/other/other/other/both' },
      law: '更新した項目',
      corrupt: () => [
        {
          checkpoint: '保存',
          value: [
            true,
            '新しい名前',
            '研究部',
            '新しい紹介',
            ['和食', '洋食', '写真', 'C++', '設計'],
          ],
        },
      ],
    },
    {
      name: '同じ自己紹介を理由に表示名を上書きする',
      history: { enumerated: 'other/sent/sent/sent/both' },
      law: '更新した項目',
      corrupt: () => [
        {
          checkpoint: '保存',
          value: [
            true,
            '新しい名前',
            '研究部',
            '新しい紹介',
            ['和食', '洋食', '写真', 'C++', '設計'],
          ],
        },
      ],
    },
  ],
});
