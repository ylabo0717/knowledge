// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => {
  const router = { refresh };
  return { useRouter: () => router };
});

import { bookmarkStates } from '../../lib/bookmark-states';
import { RefreshChanged } from './refresh-changed';

let root: Root;
const show = (ids: string[], first = true) =>
  act(async () => root.render(<RefreshChanged ids={ids} first={first} />));
const mark = (id: string, bookmarked: boolean) =>
  bookmarkStates.send(id, bookmarked, async (want) => want);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  refresh.mockClear();
  root = createRoot(document.body);
});
afterEach(async () => {
  await act(async () => root.unmount());
  // 覚えた状態をテストの間で混ぜない
  for (const id of bookmarkStates.turnedOn()) await mark(id, false);
  vi.unstubAllGlobals();
});

it('並べているノートのブックマークを外していたら、一覧を読み直す', async () => {
  await mark('removed', false);
  await show(['kept', 'removed']);
  expect(refresh).toHaveBeenCalledOnce();
});

it('ほかの画面で付けたノートが先頭のページになければ、一覧を読み直す。続きのページでは確かめない', async () => {
  await mark('added', true);
  await show(['kept'], false);
  expect(refresh).not.toHaveBeenCalled();
  await show(['kept']);
  expect(refresh).toHaveBeenCalledOnce();
  // 読み直した一覧に並べば、もう読み直さない
  await show(['added', 'kept']);
  expect(refresh).toHaveBeenCalledOnce();
});

it('外していなければ読み直さない。ほかのノートを外していても関係ない', async () => {
  await mark('saved', true);
  await mark('elsewhere', false);
  await show(['kept', 'saved']);
  await show([], false);
  expect(refresh).not.toHaveBeenCalled();
});

it('読み直しても同じ並びなら、読み直しを繰り返さない', async () => {
  await mark('again', false);
  await show(['again']);
  await show(['again']);
  expect(refresh).toHaveBeenCalledOnce();
});

it('見ている一覧の中で外したときは、読み直さずに残す', async () => {
  await show(['shown']);
  await act(async () => mark('shown', false));
  expect(refresh).not.toHaveBeenCalled();
});
