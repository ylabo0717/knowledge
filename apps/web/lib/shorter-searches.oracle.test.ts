import { differs, type Observation, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import { shorterSearches } from './search-display';

const words = { condition: wordsIn('SearchConditions'), text: wordsIn('SearchDisplay') };

/** 打ち方（語の並びと区切り）ごとに、API が数える語を手で書いたもの。記号を含む語・重なり・大小だけの違い・濁点を分けた文字を含める */
const written = [
  { q: '', terms: [] },
  { q: '領収書', terms: ['領収書'] },
  { q: '領収書 いつまで', terms: ['領収書', 'いつまで'] },
  { q: ' 領収書　\n いつまで ', terms: ['領収書', 'いつまで'] },
  { q: '設計 設計', terms: ['設計'] },
  { q: 'CSV 取込 csv', terms: ['CSV', '取込'] },
  { q: 'が か\u3099 設計', terms: ['が', '設計'] },
  { q: 'C++ & 50%', terms: ['C++', '&', '50%'] },
  { q: '経費 精算 締め切り', terms: ['経費', '精算', '締め切り'] },
  { q: 'a b c d e f g h', terms: [...'abcdefgh'] },
];
const matches = ['hybrid', 'all', 'partial', 'literal'] as const;
const filters = [
  {},
  { tag: '人事', author: 'bob', period: '7d', scope: 'bookmarks', aiGenerated: 'hide' },
] as const;
const histories = written.flatMap((input) =>
  matches.flatMap((match) => filters.map((filter) => ({ ...input, match, filter }))),
);

const corrupt = (change: (rounds: unknown[][]) => unknown) => (trace: readonly Observation[]) =>
  trace.map(({ checkpoint, value }) => ({ checkpoint, value: change(value as unknown[][]) }));

oracleProperty({
  id: 'shorter-searches',
  owns: ['lib/search-display.ts#shorterSearches'],
  law: {
    statement:
      '2 語以上なら、どの 1 語を外した検索も後ろの語から 1 回ずつ、3 語以上ならそのあとにどの 1 語だけの検索も前から 1 回ずつ試す。言葉のほかの条件は変えず、先頭から読み、外した語か残した語を文に書く。1 語と連続一致では試さない。',
    authority: '#538 S02 の完了条件、契約の searchTerms',
    limits: '見つかるかどうかと、並べる数は search-page.test.tsx で確かめる。',
  },
  histories,
  label: ({ q, match, filter }) => `${JSON.stringify(q)} ${match} ${Object.keys(filter).length}`,
  model: ({ terms, match, filter }) => {
    if (match === 'literal' || terms.length < 2) return [];
    const expected = (q: string, says: string) => ({
      says,
      query: { ...filter, q, match, sort: 'relevance', target: 'any' },
    });
    const withoutOne = [];
    for (let i = terms.length - 1; i >= 0; i -= 1) {
      const rest = [...terms.slice(0, i), ...terms.slice(i + 1)].join(' ');
      withoutOne.push(expected(rest, `「${terms[i]}」を外して「${rest}」で検索`));
    }
    const only = terms.map((term) => expected(term, `「${term}」だけで検索`));
    return terms.length === 2 ? [withoutOne] : [withoutOne, only];
  },
  driver: ({ q, match, filter }, observe) => {
    let result: unknown;
    try {
      const query = {
        ...filter,
        q,
        match,
        sort: 'relevance',
        target: 'any',
        related: '言い換え',
        cursor: 'c2',
      } as const;
      result = shorterSearches(query, words).map((round) =>
        round.map((retry) => ({
          says: retry.label,
          // 未定義の項目は URL に出ないので、ないものとして比べる
          query: JSON.parse(JSON.stringify(retry.query)),
        })),
      );
    } catch (error) {
      result = String(error);
    }
    observe('候補', result);
  },
  check: (_, trace, expected) => differs('候補', '語を減らす', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '最後の語を外す検索が抜ける',
      history: { enumerated: '"領収書 いつまで" hybrid 0' },
      law: '語を減らす',
      corrupt: corrupt(([first = []]) => [first.slice(1)]),
    },
    {
      name: '1 語だけの検索が抜ける',
      history: { enumerated: '"経費 精算 締め切り" all 5' },
      law: '語を減らす',
      corrupt: corrupt((rounds) => rounds.slice(0, 1)),
    },
  ],
});
