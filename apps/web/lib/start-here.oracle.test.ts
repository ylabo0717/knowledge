import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { startHereIn, startHerePath } from './start-here';

const ID = '018f0000-0000-7000-8000-00000000000a';
const origins = ['', 'https://knowledge.example', 'http://localhost:3000', 'knowledge.example'];
const pages = {
  '/notes/': 'note',
  '/books/': 'book',
  '/Books/': 'book',
  '/users/': null,
  '/me/notes/': null,
} as const;
const ids = {
  [ID]: true,
  [ID.toUpperCase()]: true,
  [`${ID}0`]: false,
  [ID.slice(1)]: false,
  new: false,
};
const ends = { '': true, '/': true, '#手順': true, '?book=1': true, '/edit': true, x: false };
const around = ['', ' ', '\n'];

const histories = [
  ...around.map((text) => ({ text, answer: null })),
  ...origins.flatMap((origin) =>
    Object.entries(pages).flatMap(([page, kind]) =>
      Object.entries(ids).flatMap(([id, whole]) =>
        Object.entries(ends).flatMap(([end, closed]) =>
          around.map((space) => ({
            text: `${space}${origin}${page}${id}${end}${space}`,
            answer:
              kind !== null && whole && closed && origin !== 'knowledge.example'
                ? { kind, id: ID }
                : undefined,
          })),
        ),
      ),
    ),
  ),
];

oracleProperty({
  id: 'start-here',
  owns: ['lib/start-here.ts#startHereIn', 'lib/start-here.ts#startHerePath'],
  law: {
    statement:
      'ノートか本のページの URL だけを、その種類と ID に読む。空なら選ばないことにし、ほかの文字は読み間違えずに断る。読んだものをパスに戻すと、同じものに読める。',
    authority: 'issue #539（管理者が、案内する本かノートを選べる）',
    limits: 'ホストの書き方 4 通り、ページ 5 種類、ID 5 通り、末尾 6 通り、前後の空白 3 通り。',
  },
  histories,
  label: ({ text }) => JSON.stringify(text),
  model: ({ answer }) => ({ read: answer, again: answer }),
  driver: ({ text }, observe) => {
    try {
      const read = startHereIn(text);
      observe('読んだもの', { read, again: read && startHereIn(startHerePath(read)) });
    } catch (error) {
      observe('読んだもの', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('読んだもの', 'ページの URL のとおり', trace[0]?.value, {
      ...expected,
      // 読めなかったものは、戻すものもない
      again: expected.read && expected.again,
    }) ?? pass,
  calibrations: [
    {
      name: '本をノートと読む',
      history: { enumerated: JSON.stringify(`/books/${ID}`) },
      law: 'ページの URL のとおり',
      corrupt: () => [
        {
          checkpoint: '読んだもの',
          value: { read: { kind: 'note', id: ID }, again: { kind: 'note', id: ID } },
        },
      ],
    },
  ],
});
