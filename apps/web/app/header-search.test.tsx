// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/' }));
const daily = vi.hoisted(() => vi.fn(async () => ({ notes: [] as unknown[] })));
const search = vi.hoisted(() => vi.fn());
const books = vi.hoisted(() =>
  vi.fn(async () => ({ books: [] as unknown[], nextCursor: null as string | null })),
);
vi.mock('../lib/api', () => ({
  browserApi: {
    search,
    recordUsage: async () => {},
    me: {
      notes: { list: daily },
      get: async () => ({ id: 'u-1' }),
      drafts: async () => ({ drafts: [] }),
    },
    books: { list: books },
    tags: { list: async () => ({ tags: [] }) },
    authors: { list: async () => ({ authors: [] }) },
  },
}));

import { HeaderSearch } from './header-search';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const author = { id: 'u-1', handle: 'sato', displayName: '佐藤', disabled: false };
const found = (id: string, status: 'normal' | 'outdated') => ({
  id,
  title: 'ERR_42 復旧手順',
  author,
  status,
  url: `/notes/${id}`,
  excerpt: '',
});

it('書いた人が古いとしたノートの候補は、名前に「古い情報」が入り、開く前に分かる', async () => {
  search.mockResolvedValue({
    results: [found('old', 'outdated'), found('new', 'normal')],
    hasIdentifierTerms: false,
    highlights: [],
    nextCursor: null,
  });
  await show('復旧');
  const names = [...document.querySelectorAll('a[href="/notes/old"], a[href="/notes/new"]')].map(
    (a) => [...a.querySelectorAll('span:not(:has(*))')].map((part) => part.textContent).join(' '),
  );
  expect(names).toEqual(['ERR_42 復旧手順 古い情報 佐藤', 'ERR_42 復旧手順 佐藤']);
});

it('一致した本も候補に出て、本のページを直接開ける', async () => {
  search.mockResolvedValue({
    results: [],
    hasIdentifierTerms: false,
    highlights: [],
    nextCursor: null,
  });
  books.mockResolvedValueOnce({
    books: [{ id: 'b-1', title: '復旧の手順集', emoji: null, author }],
    nextCursor: null,
  });
  await show('復旧');
  const book = document.querySelector('a[href="/books/b-1"]');
  expect(book?.textContent).toContain('復旧の手順集');
  expect(book?.closest('[role=group]')?.getAttribute('aria-labelledby')).toBeTruthy();
  expect(document.querySelector('[role=status]')?.textContent).toContain('本 1 件');
  expect(document.querySelector('a[href^="/books?"]')).toBeNull();
});

it.each([
  ['ERR_42', '/books?q=ERR_42'],
  // 語が多くて連続一致で探したときは、開いた一覧でも同じ探し方にする
  ['a b c d e f g h i', '/books?q=a+b+c+d+e+f+g+h+i&match=literal'],
])('候補に出しきれない本があれば、同じ探し方の本の一覧を開ける: %s', async (q, href) => {
  search.mockResolvedValue({
    results: [],
    hasIdentifierTerms: false,
    highlights: [],
    nextCursor: null,
  });
  books.mockResolvedValueOnce({
    books: [{ id: 'b-1', title: '復旧の手順集', emoji: null, author }],
    nextCursor: 'next',
  });
  await show(q);
  expect(document.querySelector('a[href^="/books?"]')?.getAttribute('href')).toBe(href);
});

it('本の候補だけを読み込めなければ、そのことを本の群の場所に出し、ほかの候補は出す', async () => {
  search.mockResolvedValue({
    results: [found('n-1', 'normal')],
    hasIdentifierTerms: false,
    highlights: [],
    nextCursor: null,
  });
  books.mockRejectedValueOnce(new Error('届かない'));
  await show('復旧');
  expect(document.querySelector('a[href="/notes/n-1"]')).not.toBeNull();
  expect(document.querySelector('[role=dialog]')?.textContent).toContain(
    '本の候補を読み込めませんでした。上の「すべてのノートから検索」は使えます。',
  );
  expect(document.querySelector('[role=status]')?.textContent).toContain(
    '本の候補は読み込めませんでした',
  );
});

it('検索を開いたまま日付をまたいでも、画面に戻ると日本時間の今日のメモを選べる', async () => {
  vi.setSystemTime('2026-12-21T14:59:59Z');
  await openSearch();
  const today = document.querySelector('a[href="/me/notes/today"]');
  expect(today?.textContent).toContain('今日のメモを開く（日本時間） 2026-12-21');
  vi.setSystemTime('2026-12-21T15:00:00Z');
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(today?.textContent).toContain('今日のメモを開く（日本時間） 2026-12-22');
});

async function openSearch() {
  await act(async () =>
    root.render(
      <WithMessages>
        <HeaderSearch />
      </WithMessages>,
    ),
  );
  await act(async () => document.querySelector('button')?.click());
}

async function show(q: string) {
  await openSearch();
  const input = document.querySelector<HTMLInputElement>('#header-search-input');
  if (input === null) throw new Error('検索の欄がない');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, q);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => vi.runAllTimersAsync());
  return input;
}

it('ノートの候補がなくても、書く前に添付ファイルの中まで検索できる', async () => {
  search.mockResolvedValue({
    results: [],
    nextCursor: null,
    hasIdentifierTerms: false,
    highlights: [],
  });
  await show('WAREHOUSEJADE67890');
  const [all, write] = document.querySelectorAll('a');
  expect(all?.textContent).toContain('候補には添付ファイルの中身を含みません');
  expect(all?.textContent).toContain('Enter キーで添付ファイルの中も検索');
  expect(new URL(all?.href ?? '').searchParams.get('target')).toBe('withAttachments');
  expect(write?.textContent).toContain('を書く');
});

it.each(['当番', '未登録'])('「%s」の候補を表示順に矢印で選べる', async (q) => {
  Element.prototype.scrollIntoView = () => {};
  search.mockImplementation(async ({ limit }: { limit: number }) => {
    const notes = Array.from({ length: q === '当番' ? 7 : 0 }, (_, i) => ({
      ...found(String(i), 'normal'),
      title: `当番表${i}`,
    }));
    return {
      results: notes.slice(0, limit),
      nextCursor: notes.length > limit ? 'more' : null,
      hasIdentifierTerms: false,
      highlights: [],
    };
  });
  const input = await show(q);
  const links = [...document.querySelectorAll('a')];
  expect(links[0]?.textContent).toContain('すべてのノートから検索');
  expect(links[1]?.textContent).toContain(q === '当番' ? '当番表0' : 'を書く');
  expect(links.at(-1)?.textContent).toContain('を書く');
  if (q === '当番')
    expect(document.querySelector('[role=status]')?.textContent).toContain('上位 5 件');
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
  });
  expect(input.getAttribute('aria-activedescendant')).toBe(links[1]?.id);
});

it('今日のメモの入口は日付が変わったら前日の共有相手を残さない', async () => {
  vi.setSystemTime('2026-12-21T14:59:59Z');
  daily.mockResolvedValueOnce({ notes: [{ id: 'n', coEditors: [author] }] });
  await openSearch();
  const today = document.querySelector('a[href="/me/notes/today"]');
  expect(today?.textContent).toContain('佐藤さんと下書きを共有中');
  let finish = () => {};
  daily.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () =>
        resolve({ notes: [{ id: 'tomorrow', coEditors: [{ ...author, displayName: '田中' }] }] });
    }),
  );
  vi.setSystemTime('2026-12-21T15:00:00Z');
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(today?.textContent).toContain('2026-12-22');
  expect(today?.textContent).not.toContain('佐藤');
  await act(async () => finish());
  expect(today?.textContent).toContain('田中さんと下書きを共有中');
});

it('同じ日の別画面で共有を始めても、戻った後に届いた古い空の一覧で共有先を消さない', async () => {
  let finish = () => {};
  daily
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ notes: [] });
      }),
    )
    .mockResolvedValueOnce({ notes: [{ id: 'n', coEditors: [author] }] });
  await openSearch();
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await act(async () => finish());
  expect(document.querySelector('a[href="/me/notes/today"]')?.textContent).toContain(
    '佐藤さんと下書きを共有中',
  );
});

it('同じ日の再照会に失敗しても共有先を残し、共有の解除を確認できたら消す', async () => {
  daily
    .mockResolvedValueOnce({ notes: [{ id: 'n', coEditors: [author] }] })
    .mockRejectedValueOnce(new TypeError())
    .mockResolvedValueOnce({ notes: [{ id: 'n' }] });
  await openSearch();
  const today = document.querySelector('a[href="/me/notes/today"]');
  const focus = () =>
    act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
  await focus();
  expect(today?.textContent).toContain('佐藤さんと下書きを共有中');
  await focus();
  expect(today?.textContent).not.toContain('佐藤');
});
