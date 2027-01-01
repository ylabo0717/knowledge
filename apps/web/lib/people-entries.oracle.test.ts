import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { splitPeople } from './people-entries.js';

/** 入れる文字と、そこから探す名前かアドレス（なければ null） */
const WRITTEN: [string, string | null][] = [
  ['山田 花子', '山田 花子'],
  [' yamada　', 'yamada'],
  ['y@example.com', 'y@example.com'],
  ['山田 <y@example.com>', 'y@example.com'],
  ['"鈴木, 一郎" <s@example.com>', 's@example.com'],
  ['<名札>', '<名札>'],
  ['', null],
];
const SEPARATORS = ['\n', '\r\n', '\t', ',', '、', '，', ';', '；'];

const histories = WRITTEN.flatMap((first) =>
  WRITTEN.flatMap((second) => [
    ...SEPARATORS.map((separator) => ({ people: [first, second], separator })),
    ...WRITTEN.map((third) => ({ people: [first, second, third], separator: '、' })),
  ]),
);

oracleProperty({
  id: 'people-entries',
  owns: ['lib/people-entries.ts#splitPeople'],
  law: {
    statement:
      '並べて入れた人を、入れた順に 1 人ずつに分ける。空のものと重なりは除き、メールの宛先の形はアドレスだけにする。',
    authority: 'issue #550 の「複数の名前かメールアドレスを一度に入れられる」',
    limits: '8 種類の区切りで 2 人、読点で 3 人を並べた場合。',
  },
  histories,
  label: ({ people, separator }) => JSON.stringify(people.map(([text]) => text).join(separator)),
  model: ({ people }) => {
    const entries: string[] = [];
    for (const [, entry] of people) {
      if (entry !== null && !entries.includes(entry)) entries.push(entry);
    }
    return entries;
  },
  driver: ({ people, separator }, observe) =>
    observe('分けたもの', splitPeople(people.map(([text]) => text).join(separator))),
  check: (_, trace, expected) =>
    differs('分けたもの', '並べた人を 1 人ずつに分ける', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '1 人を落とす',
      history: { enumerated: '"山田 花子\\ny@example.com"' },
      law: '並べた人を 1 人ずつに分ける',
      corrupt: () => [{ checkpoint: '分けたもの', value: ['山田 花子'] }],
    },
  ],
});
