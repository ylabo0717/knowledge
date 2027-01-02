import { PEOPLE_NAMES_MAX } from '@knowledge/contract';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { jaBodyWords } from '../i18n/testing';
import { fillMentionNames, findMentionedPeople } from './mention-names';

/** 呼んだ人。shown は本文の @ のあとの文字、name は読むときに添えるはずの名前（なければ添えない） */
const PEOPLE = {
  山田: { shown: 'yamada', displayName: '山田 太郎', disabled: false, name: '山田 太郎' },
  大文字で呼んだ山田: {
    shown: 'Yamada',
    displayName: '山田 太郎',
    disabled: false,
    name: '山田 太郎',
  },
  同じ名前の人: { shown: 'yamada.t', displayName: '山田 太郎', disabled: false, name: '山田 太郎' },
  記号のある名前: { shown: 'k+1', displayName: '<b>$1&"', disabled: false, name: '<b>$1&"' },
  名前を決めていない人: { shown: 'ken', displayName: 'Ken', disabled: false, name: null },
  やめた人: { shown: 'mori', displayName: '森', disabled: true, name: '利用を終了したユーザー' },
  名前を決めずにやめた人: {
    shown: 'aki',
    displayName: 'aki',
    disabled: true,
    name: '利用を終了したユーザー',
  },
  いない人: { shown: 'gone', displayName: null, disabled: false, name: null },
} as const;
type Who = keyof typeof PEOPLE;
const whos = Object.keys(PEOPLE) as Who[];

/** ほかの要求と分かれるよう、先に並べる人の数 */
const CROWDS = [0, PEOPLE_NAMES_MAX - 1, PEOPLE_NAMES_MAX];
const calls: Who[][] = [
  [],
  ...whos.map((a) => [a]),
  ...whos.flatMap((a) => whos.map((b) => [a, b])),
];
const histories = calls.flatMap((called) =>
  CROWDS.flatMap((crowd) =>
    (['取れる', '初めの要求が失敗'] as const).map((api) => ({ called, crowd, api })),
  ),
);

const link = (shown: string, inside = '') =>
  `<a href="/users/${encodeURIComponent(shown.toLowerCase())}" class="mention">@${shown}${inside}</a>`;
const crowdOf = (size: number) => Array.from({ length: size }, (_, i) => `u${i}`);
const LAW = '呼んだ人のいまの名前を添える';

oracleProperty({
  id: 'mention-names',
  owns: ['lib/mention-names.ts#findMentionedPeople', 'lib/mention-names.ts#fillMentionNames'],
  law: {
    statement:
      '本文のどの @ユーザー名 にも、その人のいまの表示名を、文字として添える。無効になった人は「利用を終了したユーザー」。名前がユーザー名と同じ人、いない人、名前を取れなかった人には添えず、@ユーザー名 を残す。1 回に頼む人は上限を超えない',
    authority: 'issue #547 の完了条件「押さなくても表示名が分かる」「今の名前になる」',
    limits: '2 人まで。1 回の上限の前後になるよう、先に別の人を並べた場合も調べる',
  },
  histories,
  label: ({ called, crowd, api }) => `${crowd} 人のあとに ${called.join('、') || 'なし'}（${api}）`,
  model: ({ called, crowd, api }) => {
    const order = [
      ...new Set([...crowdOf(crowd), ...called.map((w) => PEOPLE[w].shown.toLowerCase())]),
    ];
    const shown = called.map((who) => {
      const { shown, name } = PEOPLE[who];
      const lost = api !== '取れる' && order.indexOf(shown.toLowerCase()) < PEOPLE_NAMES_MAX;
      return name === null || lost ? `@${shown}` : `@${shown}（${name}）`;
    });
    return { shown, requests: Math.ceil(order.length / PEOPLE_NAMES_MAX) };
  },
  driver: async ({ called, crowd, api }, observe) => {
    let requests = 0;
    const names = async ({ handles }: { handles: string[] }) => {
      requests += 1;
      if (handles.length > PEOPLE_NAMES_MAX || (api !== '取れる' && requests === 1))
        throw new TypeError('通信の失敗');
      return {
        users: handles.flatMap((handle) => {
          const person = Object.values(PEOPLE).find(({ shown }) => shown === handle);
          const displayName = person ? person.displayName : handle;
          return displayName === null
            ? []
            : [{ id: handle, handle, displayName, disabled: person?.disabled ?? false }];
        }),
      };
    };
    const html = [
      crowdOf(crowd)
        .map((shown) => link(shown))
        .join(''),
      `<p>${called.map((who) => link(PEOPLE[who].shown)).join('と')}</p>`,
    ];
    try {
      const people = await findMentionedPeople(html, { users: { names } });
      const filled = fillMentionNames(html[1] ?? '', people, jaBodyWords.cards, jaBodyWords.note);
      const plain = (text: string) =>
        text
          .replaceAll('&lt;', '<')
          .replaceAll('&gt;', '>')
          .replaceAll('&quot;', '"')
          .replaceAll('&amp;', '&');
      observe('見える文字', {
        shown: [
          ...filled.matchAll(
            /class="mention">([^<]*)(?:<span class="mention-name"(?: lang="ja")?>([^<]*)<\/span>)?<\/a>/g,
          ),
        ].map(([, call = '', name = '']) => plain(call + name)),
        requests,
      });
    } catch (error) {
      observe('見える文字', String(error));
    }
  },
  check: (_, trace, expected) => differs('見える文字', LAW, trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '名前を添えない',
      history: { enumerated: '0 人のあとに 山田（取れる）' },
      law: LAW,
      corrupt: () => [{ checkpoint: '見える文字', value: { shown: ['@yamada'], requests: 1 } }],
    },
  ],
});
