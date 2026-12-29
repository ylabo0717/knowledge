// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const remove = vi.hoisted(() => vi.fn());
vi.mock('../../../lib/api', () => ({ browserApi: { books: { delete: remove } } }));

import { DeleteBookButton } from './delete-book-button';

let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.replace.mockReset();
  remove.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <DeleteBookButton version={3} id="b-1" title="検索を速くする" />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
/** 「削除する」を押し、確かめるダイアログの「本を削除」を押す */
async function confirm() {
  await act(async () => document.querySelector('button')?.click());
  expect(remove).not.toHaveBeenCalled();
  await act(async () =>
    document.querySelector<HTMLElement>('[role=alertdialog] button:last-of-type')?.click(),
  );
}

it('確かめてから消し、本の一覧へ移る。ほかの画面で先に消していても同じ', async () => {
  remove.mockRejectedValue(new ORPCError('BOOK_NOT_FOUND', { defined: true, status: 404 }));
  await confirm();
  expect(remove).toHaveBeenCalledWith({ params: { id: 'b-1' }, headers: { 'if-match': '"3"' } });
  expect(router.replace).toHaveBeenCalledWith('/books');
});

it('消せなければ、そう伝えて本のページに残る', async () => {
  remove.mockRejectedValue(new TypeError('Failed to fetch'));
  await confirm();
  expect(router.replace).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('本を削除できませんでした');
  expect(document.querySelector('button')?.disabled).toBe(false);
});

it('確認した版が古ければページを離れず再読み込みを促す', async () => {
  remove.mockRejectedValue(new ORPCError('CONFLICT', { defined: true, status: 409 }));
  await confirm();
  expect(router.replace).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('再読み込み');
});
