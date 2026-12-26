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

import { BookmarkButton } from './bookmark-button';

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
        <BookmarkButton id={path} initial={false} place="card" />
      </WithMessages>,
    ),
  );
  await act(async () => document.querySelector('button')?.click());
  expect(document.querySelector('[role=status]')?.textContent).toContain('ブックマークしました');
  expect(document.querySelector('a')?.getAttribute('href')).toBe(link);
});
