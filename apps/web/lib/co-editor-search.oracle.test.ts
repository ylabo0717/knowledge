import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { coEditorSearch, type OwnNotesQuery } from './own-notes';

const cases: OwnNotesQuery[] = [
  { state: 'co_editing', q: '議事録' },
  { state: 'all', q: '議事録', cursor: '次' },
  { state: 'public', tag: '会議' },
  { state: 'all', q: '議事録' },
  { state: 'changed', q: 'A&B C++', tag: '会議', match: 'literal' },
];

oracleProperty({
  id: 'co-editor-search',
  owns: ['lib/own-notes.ts#coEditorSearch'],
  law: {
    statement:
      '自分のノートを言葉で検索して最初から該当なしなら、共同編集に同じ言葉と一致方法だけを引き継ぎ、右のノートは開いたままにする。',
    authority: 'Issue #349 P06',
    limits:
      '最初のページ、続き、タグだけの絞り込み、共同編集の検索。リンクの表示条件と押した後は画面で確認。',
  },
  histories: cases,
  label: ({ state, q, cursor }) => [state, q, cursor].join('/'),
  model: ({ q, state, cursor }) => {
    if (!q || state === 'co_editing' || cursor) return null;
    return q === '議事録'
      ? ['/me/notes', { state: 'co_editing', q: '議事録' }]
      : ['/me/notes/n-1', { state: 'co_editing', q: 'A&B C++', match: 'literal' }];
  },
  driver: (query, observe) => {
    try {
      const path = coEditorSearch(query, query.tag ? 'n-1' : undefined);
      const url = path === null ? null : new URL(path, 'https://example.com');
      observe('遷移', url === null ? null : [url.pathname, Object.fromEntries(url.searchParams)]);
    } catch (e) {
      observe('遷移', String(e));
    }
  },
  check: (_, trace, expected) => differs('遷移', '検索の続行', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '検索語が消える',
      history: { enumerated: 'all/議事録/' },
      law: '検索の続行',
      corrupt: () => [{ checkpoint: '遷移', value: ['/me/notes', { state: 'co_editing' }] }],
    },
  ],
});
