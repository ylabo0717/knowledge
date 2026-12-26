// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { Backlink } from '../../../lib/api';

const router = vi.hoisted(() => ({ bfcacheId: 'a', refresh: () => {} }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const backlinks = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { notes: { backlinks } } }));

import { Backlinks } from './backlinks';

const linking: Backlink = {
  id: 'n-2',
  number: 2,
  published: true,
  title: '参照元',
  tags: [],
  emoji: null,
  aiGenerated: false,
  author: { id: 'u-1', handle: 'taro', displayName: '太郎', disabled: false },
  visibility: 'public',
  status: 'normal',
  createdByType: 'human',
  lastEditedByType: 'human',
  createdAt: '2026-12-01T00:00:00.000Z',
  updatedAt: '2026-12-01T00:00:00.000Z',
  likeCount: 0,
  commentCount: 0,
  revision: 1,
  context: null,
};

let root: Root;
const show = (initial: Backlink[] | null) =>
  act(async () =>
    root.render(
      <WithMessages>
        <main>
          <h1>手順書</h1>
          <Backlinks noteId="n-1" initial={initial} />
        </main>
      </WithMessages>,
    ),
  );
const alert = () => document.querySelector('[role=alert]');

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('開いたまま読み直して取れなければ、前の一覧を残して知らせ、「再読み込み」で取り直せる', async () => {
  await show([linking]);
  expect(alert()).toBeNull();
  await show(null);
  expect(document.body.textContent).toContain('参照元');
  expect(alert()?.textContent).toContain('読み込めませんでした');
  backlinks.mockResolvedValue({ notes: [{ ...linking, title: '新しい参照元' }] });
  await act(async () => alert()?.querySelector('button')?.click());
  expect(document.body.textContent).toContain('新しい参照元');
  expect(alert()).toBeNull();
});

it('リンクがなければ何も出さず、読み直して取れなければ、0 件だったときも知らせる', async () => {
  await show([]);
  expect(document.querySelector('section')).toBeNull();
  await show(null);
  // 取り直してもなければ欄ごと消えるので、フォーカスはページの見出しへ移す
  backlinks.mockResolvedValue({ notes: [] });
  const retry = alert()?.querySelector('button');
  retry?.focus();
  await act(async () => retry?.click());
  expect(document.querySelector('section')).toBeNull();
  expect(document.activeElement?.tagName).toBe('H1');
});
