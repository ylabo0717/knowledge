// @vitest-environment jsdom

import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { OpenBook } from '../../../lib/books';
import { BookContents, BookPager } from './book-nav';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
const book = (index: number, count = 3, headings: OpenBook['headings'] = []): OpenBook => ({
  id: 'b-1',
  title: '検索の本',
  emoji: null,
  notes: Array.from({ length: count }, (_, i) => ({
    id: `n-${i}`,
    number: 80 - i,
    title: `題 ${i}`,
    status: i === 2 ? 'outdated' : 'normal',
  })),
  headings,
  index,
});
const pager = (index: number, count?: number) =>
  renderToStaticMarkup(
    <WithMessages>
      <BookPager book={book(index, count)} />
    </WithMessages>,
  );
const hrefs = (html: string) => [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);

it('前後のノートへ、本を開いたまま移れる。端ではある側だけを出し、1 件だけの本では何も出さない', () => {
  expect(hrefs(pager(1))).toEqual(['/notes/n-0?book=b-1', '/notes/n-2?book=b-1']);
  expect(hrefs(pager(0))).toEqual(['/notes/n-1?book=b-1']);
  expect(hrefs(pager(2))).toEqual(['/notes/n-1?book=b-1']);
  expect(pager(0, 1)).toBe('');
});

it('書いた人が古いとしたノートへのリンクは、前後のリンクでも目次でも、名前に「古い情報」が入る', () => {
  const doc = new DOMParser().parseFromString(
    renderToStaticMarkup(
      <WithMessages>
        <BookPager book={book(1)} />
        <BookContents book={book(1)} />
      </WithMessages>,
    ),
    'text/html',
  );
  const marked = [...doc.querySelectorAll('a')].filter((a) => a.textContent.includes('古い情報'));
  expect(marked.map((a) => a.getAttribute('href'))).toEqual([
    '/notes/n-2?book=b-1',
    '/notes/n-2?book=b-1',
  ]);
});

it('本の目次は、いま読んでいるノートだけを強め、その下にノートの中の目次を置く', () => {
  const html = renderToStaticMarkup(
    <WithMessages>
      <BookContents book={book(1)}>
        <p>節の目次</p>
      </BookContents>
    </WithMessages>,
  );
  const items = html.split('<li>').slice(1);
  expect(items.map((item) => item.includes('aria-current="page"'))).toEqual([false, true, false]);
  expect(items.map((item) => item.includes('節の目次'))).toEqual([false, true, false]);
  expect(html).not.toContain('aria-labelledby');
});

it('本の目次に見出しを挟み、ノート番号を表示する。1 ページに 2 つ出しても、それぞれの見出しを名前にする', () => {
  const headings = [
    { title: '準備', noteId: 'n-1' },
    { title: '実行', noteId: 'n-2' },
  ];
  const html = renderToStaticMarkup(
    <WithMessages>
      <BookContents book={book(1, 3, headings)}>
        <p>節の目次</p>
      </BookContents>
      <BookContents book={book(1, 3, headings)} />
    </WithMessages>,
  );
  const texts = [...html.matchAll(/>([^<>]+)</g)].map(([, text]) => text?.trim());
  const once = [
    '#80',
    '題 0',
    '準備',
    '#79',
    '題 1',
    '節の目次',
    '実行',
    '#78',
    '題 2',
    '古い情報',
  ];
  expect(texts).toEqual([...once, ...once.filter((text) => text !== '節の目次')]);
  expect([...html.matchAll(/start="(\d+)"/g)].map(([, start]) => start)).toEqual([
    '1',
    '2',
    '3',
    '1',
    '2',
    '3',
  ]);
  const titleOf = new Map(
    [...html.matchAll(/<p id="([^"]+)"[^>]*>([^<]+)</g)].map((m) => [m[1], m[2]]),
  );
  expect(titleOf.size).toBe(4);
  const names = [...html.matchAll(/aria-labelledby="([^"]+)"/g)].map(([, id]) => titleOf.get(id));
  expect(names).toEqual(['準備', '実行', '準備', '実行']);
});
