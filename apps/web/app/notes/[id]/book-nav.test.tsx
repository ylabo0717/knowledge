// @vitest-environment jsdom

import { act, type ComponentProps, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { OpenBook } from '../../../lib/books';
import { BookContents, BookPager } from './book-nav';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
const get = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('../../../lib/api', () => ({ browserApi: { books: { get } } }));
// ルーターなしでも、クリックで Next.js の onNavigate を呼ぶ。
vi.mock('next/link', () => ({
  default: ({
    onNavigate,
    prefetch: _,
    ...props
  }: ComponentProps<'a'> & { onNavigate?: ComponentProps<'a'>['onClick']; prefetch?: boolean }) =>
    createElement('a', { ...props, onClick: onNavigate }),
}));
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

describe('前後のリンクを押したときの照合', () => {
  let root: Root;
  beforeEach(async () => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
    vi.clearAllMocks();
    root = createRoot(document.body);
    await act(async () =>
      root.render(
        <WithMessages>
          <BookPager book={book(1)} />
        </WithMessages>,
      ),
    );
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  });
  const click = (rel: 'next' | 'prev') =>
    act(async () => {
      const link = document.querySelector<HTMLAnchorElement>(`a[rel="${rel}"]`);
      if (!link) throw new Error(rel);
      const event = new MouseEvent('click', { bubbles: true, cancelable: true });
      link.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    });
  it('同じ順なら表示していた次のノートへ移る', async () => {
    get.mockResolvedValueOnce(book(1));
    await click('next');
    expect(get).toHaveBeenCalledWith({ id: 'b-1' });
    expect(router.push).toHaveBeenCalledWith('/notes/n-2?book=b-1');
    expect(router.refresh).not.toHaveBeenCalled();
  });
  it('逆順になっていたら移らず、現在の目次を取り直す', async () => {
    get.mockResolvedValueOnce({ notes: book(1).notes.reverse() });
    await click('next');
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(document.querySelector('[role=status]')?.textContent).toContain(
      '本の並びが変わりました',
    );
  });
  it('取得に失敗したら案内を出し、その場に残る', async () => {
    get.mockRejectedValueOnce(new TypeError());
    await click('prev');
    expect(router.push).not.toHaveBeenCalled();
    expect(router.refresh).not.toHaveBeenCalled();
    expect(document.querySelector('[role=status]')?.textContent).toContain(
      '本の並びを確認できませんでした',
    );
  });
  it('次を押した直後に前を押したら、前への移動だけを行う', async () => {
    let finish = () => {};
    get
      .mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve(book(1));
        }),
      )
      .mockResolvedValueOnce(book(1));
    await click('next');
    await click('prev');
    await act(async () => finish());
    expect(router.push).toHaveBeenCalledOnce();
    expect(router.push).toHaveBeenCalledWith('/notes/n-0?book=b-1');
  });
});
