// @vitest-environment jsdom
import { Activity, act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const router = vi.hoisted(() => ({ replace: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
const sendUsage = vi.hoisted(() => vi.fn());
vi.mock('../lib/usage-recorder', async (original) => ({
  ...(await original<object>()),
  sendUsage,
}));

import { rememberLeftTrash, rememberTrashed } from '../lib/trashed-notes';
import { RereadIfTrashed, UnlessTrashed } from './trashed-note';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.replace.mockReset();
  router.refresh.mockReset();
  sendUsage.mockReset();
  rememberTrashed('n-1');
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});
/** 見つからないページを path で開く */
const open = async (path: string) => {
  window.history.replaceState(null, '', path);
  await act(async () => root.render(<UnlessTrashed>ページが見つかりません</UnlessTrashed>));
};

it.each(['/notes/n-1', '/notes/n-1/edit', '/notes/n-1/revisions'])(
  'このタブでゴミ箱へ移したノートの画面（%s）に「戻る」で来たら、見つからないとは出さずに、ゴミ箱の画面へ移る',
  async (path) => {
    await open(path);
    expect(router.replace).toHaveBeenCalledExactlyOnceWith('/trash');
    expect(document.body.textContent).toBe('');
    // 見せていないので、つまずきに数えない
    expect(sendUsage).not.toHaveBeenCalled();
  },
);

it.each(['/notes/n-2', '/users/n-1'])(
  'ほかの見つからないページ（%s）では移らない',
  async (path) => {
    await open(path);
    expect(router.replace).not.toHaveBeenCalled();
    expect(document.body.textContent).toBe('ページが見つかりません');
    expect(sendUsage).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ kind: 'stumble', code: 'PAGE_NOT_FOUND' }),
    );
  },
);

it('元に戻すか完全に削除したノートの、見つからないページでは移らない', async () => {
  rememberLeftTrash('n-1');
  await open('/notes/n-1/revisions/999');
  expect(router.replace).not.toHaveBeenCalled();
  expect(document.body.textContent).toBe('ページが見つかりません');
});

it('残っていた読む画面や履歴に「戻る」で来るたびに、このタブでゴミ箱へ移したノートなら読み直す', async () => {
  const show = (id: string, mode: 'visible' | 'hidden') =>
    act(async () =>
      root.render(
        <Activity mode={mode}>
          <RereadIfTrashed id={id} />
        </Activity>,
      ),
    );
  await show('n-3', 'visible');
  await show('n-3', 'hidden');
  expect(router.refresh).not.toHaveBeenCalled();
  rememberTrashed('n-3');
  await show('n-3', 'visible');
  expect(router.refresh).toHaveBeenCalledTimes(1);
  // 元に戻したあとも、残っていた画面はいまのノートに読み直す
  rememberLeftTrash('n-3');
  await show('n-3', 'hidden');
  await show('n-3', 'visible');
  expect(router.refresh).toHaveBeenCalledTimes(2);
});
