import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { AuthorCount, BookSummary, DraftItem, SearchResult } from './api';
import { loadSuggestions } from './header-search';

const groups = ['notes', 'drafts', 'books', 'tags', 'authors'] as const;
type Group = (typeof groups)[number];

/** どの群の読み込みが失敗するかの、すべての組み合わせ（32 通り） */
const histories = Array.from({ length: 2 ** groups.length }, (_, bits) =>
  groups.filter((_group, i) => (bits >> i) % 2 === 1),
);

/** 群ごとに 1 件だけ見つかる候補。どの群の候補かを取り違えたら分かるよう、群の名前を付ける */
const found = (group: Group) => ({ id: group, name: group, title: group });

oracleProperty({
  id: 'header-search-groups',
  owns: ['lib/header-search.ts#loadSuggestions'],
  law: {
    statement:
      'ヘッダーの検索の候補は、どの群の読み込みが失敗しても、読めた群にはその群の候補を出し、読めなかった群だけを失敗とする。',
    authority:
      'header-search.ts の SuggestionGroup と verify-knowledge の web-header-search-failed',
    limits:
      '番号を分ける 2 回目の検索と、記事に出ている下書きを除くことは header-search.test.ts で確かめる。',
  },
  histories,
  label: (failed) => (failed.length === 0 ? '失敗なし' : `失敗: ${failed.join('・')}`),
  model: (failed) =>
    Object.fromEntries(groups.map((g) => [g, failed.includes(g) ? 'failed' : [g]])),
  driver: async (failed, observe) => {
    const read = async <T>(group: Group, value: T) => {
      if (failed.includes(group)) throw new Error('届かない');
      return value;
    };
    const suggestions = await loadSuggestions(
      {
        search: () =>
          read('notes', {
            results: [found('notes') as unknown as SearchResult],
            hasIdentifierTerms: false,
            highlights: [],
            nextCursor: null,
          }),
        drafts: () => read('drafts', [found('drafts') as unknown as DraftItem]),
        books: () => read('books', [found('books') as unknown as BookSummary]),
        tags: () => read('tags', [{ name: 'tags', count: 1 }]),
        authors: () => read('authors', [found('authors') as unknown as AuthorCount]),
      },
      'tags',
      5,
    ).catch((error: unknown) => ({ error: String(error) }));
    observe(
      '群',
      'error' in suggestions
        ? suggestions
        : Object.fromEntries(
            groups.map((g) => {
              const group = suggestions[g];
              return [
                g,
                group.kind === 'failed'
                  ? 'failed'
                  : group.items.map((item) => ('name' in item ? item.name : item.id)),
              ];
            }),
          ),
    );
  },
  check: (_, trace, expected) => differs('群', 'groups', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '1 つの失敗で本の候補が消える',
      history: { enumerated: 1 },
      law: 'groups',
      corrupt: (trace) =>
        trace.map(({ checkpoint, value }) => ({
          checkpoint,
          value: { ...(value as object), books: 'failed' },
        })),
    },
  ],
});
