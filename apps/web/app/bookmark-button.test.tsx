// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../i18n/testing';

const at = vi.hoisted(() => ({ path: '/' }));
vi.mock('next/navigation', () => ({ usePathname: () => at.path }));
vi.mock('../lib/api', () => ({
  browserApi: {
    notes: {
      bookmark: async () => ({ bookmarked: true }),
      unbookmark: async () => ({ bookmarked: false }),
    },
  },
}));

import { BookmarkButton, BookmarkTotal } from './bookmark-button';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it.each([
  { path: '/search', link: '/bookmarks' },
  { path: '/bookmarks', link: undefined },
])('$path のカードで残すと、一覧への入口は $link', async ({ path, link }) => {
  at.path = path;
  await act(async () =>
    root.render(
      <WithMessages>
        <BookmarkButton
          id={path}
          target={{ title: '手順', number: 42 }}
          initial={false}
          place="card"
        />
      </WithMessages>,
    ),
  );
  expect(document.querySelector('button')?.getAttribute('aria-label')).toBe(
    'ブックマーク 手順 #42',
  );
  await act(async () => document.querySelector('button')?.click());
  expect(document.querySelector('[role=status]')?.textContent).toContain('ブックマークしました');
  expect(document.querySelector('a')?.getAttribute('href')).toBe(link);
});

it('最後のブックマークを外したら0件になり、同じボタンで戻せる', async () => {
  at.path = '/search';
  await act(async () =>
    root.render(
      <WithMessages>
        <h2>
          <BookmarkTotal ids={['last']} />
        </h2>
        <BookmarkButton id="last" target={{ title: '手順', number: 42 }} initial place="card" />
      </WithMessages>,
    ),
  );
  const heading = document.querySelector('h2');
  expect(heading?.textContent).toBe('（ノート 1 件）');
  await act(async () => document.querySelector('button')?.click());
  expect(heading?.textContent).toBe('（残り 0 件）');
  expect(document.querySelector('[role=status]')?.textContent).toContain('外しました');
  await act(async () => document.querySelector('button')?.click());
  expect(heading?.textContent).toBe('（ノート 1 件）');
});
