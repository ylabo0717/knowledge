import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { wordsIn } from '../i18n/testing';
import { suggestionMatch } from './header-search';
import { refusedText } from './note-display';
import { fullTextOnlyNotice, searchRetries } from './search-display';

const words = { condition: wordsIn('SearchConditions'), text: wordsIn('SearchDisplay') };
oracleProperty({
  id: 'query-limit',
  owns: [
    'lib/note-display.ts#refusedText',
    'lib/header-search.ts#suggestionMatch',
    'lib/search-display.ts#fullTextOnlyNotice',
    'lib/search-display.ts#widensBySplitting',
  ],
  law: {
    statement:
      '同じ言葉はヘッダー、検索結果、検索方法の案内で同じ語数として扱う。合成した濁点と別に入力した濁点は同じ語。',
    authority: 'GET /search の searchText、searchTerms と #351 P20',
    limits:
      '1語、8語、9語、重複、連続一致からの再検索、タイトルだけを検索したときの案内を比較する。',
  },
  histories: [
    { q: '設計', allowed: true, split: false },
    { q: 'a b c d e f g h', allowed: true, split: true },
    { q: 'a b c d e f g が か\u3099', allowed: true, split: true },
    { q: 'a b c d e f g　h H', allowed: true, split: true },
    { q: 'a b c d e f g h i', allowed: false, split: false },
  ],
  label: ({ q }) => q,
  model: ({ allowed, split }) => ({
    refused: allowed ? null : 'tooManyTerms',
    suggestion: allowed ? 'partial' : 'literal',
    notice: allowed,
    ordinary: false,
    hybrid: false,
    split,
  }),
  driver: ({ q }, observe) => {
    const query = { q, match: 'all', sort: 'relevance', target: 'title' } as const;
    try {
      observe('案内', {
        refused: refusedText(q, 'all'),
        suggestion: suggestionMatch(q),
        notice: !!fullTextOnlyNotice(query, words),
        ordinary: !!fullTextOnlyNotice({ ...query, target: 'any' }, words),
        hybrid: !!fullTextOnlyNotice({ ...query, match: 'hybrid' }, words),
        split: searchRetries(
          { ...query, match: 'literal', target: 'withAttachments' },
          words,
          false,
        ).some((r) => r.label.includes('すべての語')),
      });
    } catch (error) {
      observe('案内', String(error));
    }
  },
  check: (_, trace, expected) => differs('案内', '語数', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '合成前に語数を数えて案内を落とす',
      history: { enumerated: 'a b c d e f g が か\u3099' },
      law: '語数',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), notice: false } })),
    },
  ],
});
