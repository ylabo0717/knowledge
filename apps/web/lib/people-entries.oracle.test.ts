import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { isSurnameOf, splitPeople } from './people-entries.js';

/** 入れる文字と、そこから探す名前かアドレス（なければ null） */
const WRITTEN: [string, string | null][] = [
  ['山田 花子', '山田 花子'],
  [' yamada　', 'yamada'],
  ['y@example.com', 'y@example.com'],
  ['山田 <y@example.com>', 'y@example.com'],
  ['"鈴木, 一郎" <s@example.com>', 's@example.com'],
  ['全角 <z＠example.com>', 'z＠example.com'],
  ['<名札>', '<名札>'],
  ['', null],
];
/** 名前だけのもの */
const NAMES = ['山田 花子', ' yamada　'];
const SEPARATORS = ['\n', '\r\n', '\t', ',', '、', '，', ';', '；'];

const histories = WRITTEN.flatMap((first) =>
  WRITTEN.flatMap((second) => [
    ...SEPARATORS.map((separator) => ({ people: [first, second], separator })),
    ...WRITTEN.flatMap((third) =>
      ['、', ','].map((separator) => ({ people: [first, second, third], separator })),
    ),
  ]),
);

oracleProperty({
  id: 'people-entries',
  owns: ['lib/people-entries.ts#splitPeople'],
  law: {
    statement:
      '並べて入れた人を、入れた順に 1 人ずつに分ける。空のものと重なりは除き、メールの宛先の形はアドレスだけにする。入れたものは 1 つも失わない。カンマを挟んで「姓, 名 <アドレス>」とも読めるときは、前の名前を 1 人に数えず、姓かもしれないものとして分けて返す。',
    authority: 'issue #550 の「複数の名前かメールアドレスを一度に入れられる」',
    limits: '8 種類の区切りで 2 人、読点とカンマで 3 人を並べた場合。',
  },
  histories,
  label: ({ people, separator }) => JSON.stringify(people.map(([text]) => text).join(separator)),
  model: ({ people, separator }) => {
    const entries: string[] = [];
    const maybeSurnames: ReturnType<typeof splitPeople>['maybeSurnames'] = [];
    const isName = (i: number) => NAMES.includes(people[i]?.[0] ?? '');
    for (const [i, [, entry]] of people.entries()) {
      if (entry === null) continue;
      const next = people[i + 1];
      // 「姓, 名 <アドレス>」の姓とも読める
      const maybe =
        /[,，]/.test(separator) &&
        isName(i) &&
        !isName(i - 1) &&
        /^[^"<].*<.+[@＠]/.test(next?.[0] ?? '');
      if (maybe) {
        const given = next?.[0].split('<')[0] ?? '';
        maybeSurnames.push({ name: entry, given, address: next?.[1] ?? '' });
      } else if (!entries.includes(entry)) entries.push(entry);
    }
    return { entries, maybeSurnames };
  },
  driver: ({ people, separator }, observe) =>
    observe('分けたもの', splitPeople(people.map(([text]) => text).join(separator))),
  check: ({ people }, trace, expected) => {
    const got = trace[0]?.value as ReturnType<typeof splitPeople>;
    const kept = new Set([...got.entries, ...got.maybeSurnames.map(({ name }) => name)]);
    const written = new Set(people.flatMap(([, entry]) => entry ?? []));
    return (
      differs(
        '分けたもの',
        '入れたものを失わない',
        [...kept].toSorted(),
        [...written].toSorted(),
      ) ??
      differs('分けたもの', '並べた人を 1 人ずつに分ける', got, expected) ??
      pass
    );
  },
  calibrations: [
    {
      name: '1 人を落とす',
      history: { enumerated: '"山田 花子\\ny@example.com"' },
      law: '入れたものを失わない',
      corrupt: () => [
        { checkpoint: '分けたもの', value: { entries: ['山田 花子'], maybeSurnames: [] } },
      ],
    },
    {
      name: '姓かもしれない名前を、1 人に数える',
      history: { enumerated: '"山田 花子,山田 <y@example.com>"' },
      law: '並べた人を 1 人ずつに分ける',
      corrupt: () => [
        {
          checkpoint: '分けたもの',
          value: { entries: ['山田 花子', 'y@example.com'], maybeSurnames: [] },
        },
      ],
    },
  ],
});

/** 「山田, 花子 <アドレス>」の人の表示名と、山田がその人の姓だと分かるか */
const DISPLAYED: [string, boolean][] = [
  ['山田 花子', true],
  ['山田花子', true],
  ['花子　山田', true],
  ['花子', false],
  ['山田 太郎', false],
  ['山田 花子（営業）', false],
  ['', false],
];

oracleProperty({
  id: 'people-entries-surname',
  owns: ['lib/people-entries.ts#isSurnameOf'],
  law: {
    statement:
      'カンマの前の名前は、続くアドレスの人の表示名が姓と名を合わせたものと同じときだけ、その人の姓とみなす。ほかは、並べた別の人かもしれない。',
    authority: 'issue #550 の「見つからなかった人が分かる」',
    limits: '1 組の姓と名と、7 通りの表示名。',
  },
  histories: DISPLAYED.map(([displayName]) => displayName),
  label: (displayName) => `表示名「${displayName}」`,
  model: (displayName) => DISPLAYED.find(([name]) => name === displayName)?.[1],
  driver: (displayName, observe) =>
    observe('姓か', isSurnameOf({ name: '山田', given: ' 花子 ' }, displayName)),
  check: (_, trace, expected) =>
    differs('姓か', '同じ人のときだけ姓とみなす', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '名だけが同じ人の姓とみなす',
      history: { enumerated: '表示名「花子」' },
      law: '同じ人のときだけ姓とみなす',
      corrupt: () => [{ checkpoint: '姓か', value: true }],
    },
  ],
});
