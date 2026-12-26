// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';

vi.mock('next/navigation', () => ({ useRouter: () => ({}), usePathname: () => '/' }));
const search = vi.hoisted(() => vi.fn());
vi.mock('../lib/api', () => ({
  browserApi: {
    search,
    recordUsage: async () => {},
    me: { get: async () => ({ id: 'u-1' }), drafts: async () => ({ drafts: [] }) },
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
    identifiersOnly: false,
    highlights: [],
    nextCursor: null,
  });
  await act(async () =>
    root.render(
      <WithMessages>
        <HeaderSearch />
      </WithMessages>,
    ),
  );
  await act(async () => document.querySelector('button')?.click());
  const input = document.querySelector<HTMLInputElement>('#header-search-input');
  if (input === null) throw new Error('検索の欄がない');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '復旧');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => vi.runAllTimersAsync());
  const names = [...document.querySelectorAll('a[href="/notes/old"], a[href="/notes/new"]')].map(
    (a) => [...a.querySelectorAll('span:not(:has(*))')].map((part) => part.textContent).join(' '),
  );
  expect(names).toEqual(['ERR_42 復旧手順 古い情報 佐藤', 'ERR_42 復旧手順 佐藤']);
});
