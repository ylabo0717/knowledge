// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../../i18n/testing';
import { registerPendingSave } from '../../../../../lib/pending-saves';

const push = vi.hoisted(() => vi.fn());
const refresh = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));
const restore = vi.hoisted(() => vi.fn());
vi.mock('../../../../../lib/api', () => ({ browserApi: { revisions: { restore } } }));

import { RestoreButton } from './restore-button';

let root: Root;
let unregister = () => {};
const press = (area: string) =>
  act(async () => {
    const found = [...document.querySelectorAll<HTMLElement>(`${area} button`)].find(
      (button) => button.textContent === 'このバージョンに戻す',
    );
    if (found === undefined) throw new Error('「このバージョンに戻す」がない');
    found.click();
  });
const confirmRestore = async () => {
  await press('main');
  await press('[role=alertdialog]');
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  push.mockReset();
  refresh.mockReset();
  window.history.replaceState(null, '', '/notes/n-1/revisions/3');
  restore.mockReset().mockResolvedValue({});
  const main = document.createElement('main');
  document.body.append(main);
  root = createRoot(main);
  await act(async () =>
    root.render(
      <WithMessages>
        <RestoreButton id="n-1" number={3} version={0} state="published" />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  unregister();
  unregister = () => {};
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('いまの下書きが変更履歴に残るよう、書く画面の保存が済むのを待ってから戻し、書く画面へ移る', async () => {
  let finish: (saved: boolean) => void = () => {};
  unregister = registerPendingSave(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
    () => 'n-1',
  );
  await confirmRestore();
  expect(restore).not.toHaveBeenCalled();
  await act(async () => finish(true));
  expect(restore).toHaveBeenCalledWith({
    params: { id: 'n-1', number: 3 },
    headers: { 'if-match': '"0"' },
    body: {},
  });
  expect(push).toHaveBeenCalledWith('/notes/n-1/edit');
  // 「戻る」で開く変更履歴を、戻す前のまま出さない
  expect(refresh).toHaveBeenCalledOnce();
});

it('下書きが変わったら、古い版を再送せずに確認を促す', async () => {
  restore.mockRejectedValue(new ORPCError('CONFLICT', { defined: true, status: 409 }));
  await confirmRestore();
  expect(restore).toHaveBeenCalledOnce();
  expect(push).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('下書き');
});

it('戻し終える前にほかのページへ移っていたら、あとから書く画面へ飛ばさない', async () => {
  let finish = () => {};
  restore.mockReturnValue(new Promise<object>((resolve) => (finish = () => resolve({}))));
  await confirmRestore();
  window.history.pushState(null, '', '/notes/n-2/edit');
  await act(async () => finish());
  expect(push).not.toHaveBeenCalled();
  expect(refresh).toHaveBeenCalledOnce();
});

it('保存できなければ、戻さずにわけを出す', async () => {
  unregister = registerPendingSave(
    async () => false,
    () => 'n-1',
  );
  await confirmRestore();
  expect(restore).not.toHaveBeenCalled();
  expect(push).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toBe(
    '保存できていない変更や添付があるため、バージョンを戻しませんでした',
  );
});

it('ほかのノートの保存には巻き込まれない', async () => {
  unregister = registerPendingSave(
    async () => false,
    () => 'n-2',
  );
  await confirmRestore();
  expect(push).toHaveBeenCalledWith('/notes/n-1/edit');
});

it('確認時に下書きで変わる項目と公開版への影響が分かる', async () => {
  await press('main');
  const text = document.querySelector('[role=alertdialog]')?.textContent;
  for (const field of [
    'タイトル',
    '本文',
    'タグ',
    '絵文字',
    'AI 生成',
    '公開中の内容は変わりません',
  ]) {
    expect(text).toContain(field);
  }
  expect(restore).not.toHaveBeenCalled();
});

it.each([
  ['draft', '未公開のまま'],
  ['closed', '確定済みの内容は変わりません'],
] as const)('公開中の版がないときは状態に合わせて説明する（%s）', async (state, message) => {
  await act(async () =>
    root.render(
      <WithMessages>
        <RestoreButton id="n-1" number={3} version={0} state={state} />
      </WithMessages>,
    ),
  );
  await press('main');
  const dialog = document.querySelector('[role=alertdialog]')?.textContent;
  expect(dialog).toContain(message);
  expect(dialog).not.toContain('公開中');
});
