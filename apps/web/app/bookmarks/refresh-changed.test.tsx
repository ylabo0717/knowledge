// @vitest-environment jsdom

import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const lookup = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({ browserApi: { me: { bookmarked: lookup } } }));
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
  lookup.mockReset();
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

it('タブに戻ったとき、ほかのタブで外したブックマークをまとめて照合する', async () => {
  await show(['retained', 'removed-in-tab']);
  lookup.mockResolvedValue({ noteIds: ['retained'] });
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(lookup).toHaveBeenCalledWith({ noteIds: ['retained', 'removed-in-tab'] });
  expect(bookmarkStates.get('removed-in-tab')?.on).toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
});

it('新しい照合が済んだら、先に始めた照合の結果で元に戻さない', async () => {
  await show(['racing']);
  let finish = () => {};
  lookup
    .mockReturnValueOnce(
      new Promise((resolve) => {
        finish = () => resolve({ noteIds: [] });
      }),
    )
    .mockResolvedValueOnce({ noteIds: ['racing'] });
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await act(async () => finish());
  expect(bookmarkStates.get('racing')?.on).toBe(true);
  expect(refresh).not.toHaveBeenCalled();
});

it('この一覧で外したカードは、別のウィンドウから戻っても付け直せるよう残す', async () => {
  await show(['local']);
  await mark('local', false);
  lookup.mockResolvedValue({ noteIds: [] });
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  expect(lookup).toHaveBeenCalledOnce();
  expect(bookmarkStates.get('local')?.on).toBe(false);
  expect(refresh).not.toHaveBeenCalled();
  await mark('local', true);
  lookup.mockResolvedValue({ noteIds: [] });
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  expect(bookmarkStates.get('local')?.on).toBe(false);
  expect(refresh).toHaveBeenCalledOnce();
});

it('照合の応答を待つ間にこの一覧で外したカードも残す', async () => {
  await show(['during']);
  let finish = () => {};
  lookup.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = () => resolve({ noteIds: [] });
    }),
  );
  await act(async () => {
    window.dispatchEvent(new Event('focus'));
  });
  await mark('during', false);
  await act(async () => finish());
  expect(refresh).not.toHaveBeenCalled();
});
