import { expect, it } from 'vitest';
import type { Book, NoteSummary } from './api';
import { bookRows, bookSections, booksPath, booksQuery, moved, openBook } from './books';

it('本に入れたノートと見出しを、読めないノートも抜かずに読む順に並べる。同じ名前の見出しも見分ける', () => {
  const [a, c] = [{ id: 'a' }, { id: 'c' }] as NoteSummary[] as [NoteSummary, NoteSummary];
  const rows = bookRows({
    notes: [a, c],
    outline: [
      { kind: 'heading', title: '準備' },
      { kind: 'note', id: 'a' },
      { kind: 'note', id: 'b' },
      { kind: 'heading', title: '準備' },
      { kind: 'note', id: 'c' },
    ],
  });
  expect(rows).toMatchObject([
    { kind: 'heading', title: '準備' },
    { kind: 'note', id: 'a', note: a },
    { kind: 'note', id: 'b', note: null },
    { kind: 'heading', title: '準備' },
    { kind: 'note', id: 'c', note: c },
  ]);
  expect(new Set(rows.map(({ id }) => id)).size).toBe(rows.length);
});

it('目次を見出しで節に分け、番号は通しにする。最初の見出しより前のノートは、見出しのない節にする', () => {
  const [a, b, c] = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
  const notes = [a, b, c];
  const headings = [
    { title: '準備', noteId: 'b' },
    { title: '準備', noteId: 'c' },
  ];
  expect(bookSections({ notes, headings })).toEqual([
    { heading: null, first: 1, notes: [a] },
    { heading: '準備', first: 2, notes: [b] },
    { heading: '準備', first: 3, notes: [c] },
  ]);
  expect(bookSections({ notes, headings: [] })).toEqual([{ heading: null, first: 1, notes }]);
  expect(bookSections({ notes, headings: [{ title: '先頭', noteId: 'a' }] })).toEqual([
    { heading: '先頭', first: 1, notes },
  ]);
});

it.each([
  [0, 2, ['b', 'c', 'a']],
  [2, 0, ['c', 'a', 'b']],
  [1, 1, ['a', 'b', 'c']],
])('%i 番目を %i 番目へ動かす', (from, to, expected) => {
  expect(moved(['a', 'b', 'c'], from, to)).toEqual(expected);
});

it('本から開いたノートの位置が分かる。本に入っていないノートなら、本を開いていないことにする', () => {
  const notes = [
    { id: 'a', number: 33, title: '一', status: 'normal' as const },
    { id: 'b', number: 15, title: '二', status: 'outdated' as const },
  ];
  const headings = [{ title: '準備', noteId: 'b' }];
  const opened = { id: 'x', title: '本', emoji: null, notes, headings };
  const book = { ...opened, outline: null } as Book;
  expect(openBook(book, 'b')).toEqual({ ...opened, index: 1 });
  expect(openBook(book, 'c')).toBeNull();
});

it('本の一覧の URL は、言葉・既定（番号の途中にも一致）でない一致のしかた・続きの位置を持ち、読むと同じ条件に戻る', () => {
  expect(booksPath()).toBe('/books');
  expect(booksPath({ q: '当番', match: 'partial' })).toBe('/books?q=%E5%BD%93%E7%95%AA');
  expect(booksPath({ q: 'ERR_42', match: 'all' })).toBe('/books?q=ERR_42&match=all');
  const query = { q: 'C++ 入門', match: 'literal', cursor: 'a=b' } as const;
  const { searchParams } = new URL(booksPath(query), 'http://localhost');
  expect(booksQuery(Object.fromEntries(searchParams))).toEqual(query);
  expect(booksQuery({ q: ' ', match: 'literal', cursor: ['a', 'b'] })).toEqual({});
});
