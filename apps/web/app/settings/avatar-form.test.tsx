// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

/** 画像を消す API の応答。テストが respond を呼ぶまで返らない */
let respond: () => void;
const remove = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({
  browserApi: {
    me: { avatar: { delete: remove } },
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { until } from '../../lib/testing/until';
import { AvatarForm } from './avatar-form';

let root: Root;
const deletion = () =>
  [...document.querySelectorAll('button')].find((button) => button.textContent === '画像を削除');

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('fetch', async () => new Response('png', { headers: { etag: '"original"' } }));
  vi.stubGlobal('URL', { createObjectURL: () => 'blob:original', revokeObjectURL: vi.fn() });
  remove.mockReset().mockReturnValue(new Promise<void>((resolve) => (respond = resolve)));
  root = createRoot(document.body);
  await act(async () =>
    root.render(
      <WithMessages>
        <AvatarForm me={{ id: 'u1', displayName: '山田', disabled: false }} />
        <a href="/">ほかの所</a>
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('「画像を削除」は画像を上げているときだけ出す。押すと消え、フォーカスは画像を選ぶ欄に移る', async () => {
  expect(deletion()).toBeUndefined();

  await act(async () => document.querySelector('img')?.dispatchEvent(new Event('load')));
  expect(deletion()).toBeDefined();

  // 応答を待つ間は、画像を選ぶ欄も押せない
  await act(async () => deletion()?.click());
  expect(document.querySelector('input')?.disabled).toBe(true);
  expect(remove).toHaveBeenCalledExactlyOnceWith(
    { headers: { 'if-match': '"original"' } },
    { context: { writer: 'u1' } },
  );
  // act は積んだ更新を先に反映してしまうので、応答のあとはブラウザーと同じ順で進ませる
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
  respond();
  await until(() => expect(deletion()).toBeUndefined());
  expect(document.activeElement).toBe(document.querySelector('input[type=file]'));
});

it('削除を待つ間にほかの所へ移ったら、フォーカスを奪わない', async () => {
  await act(async () => document.querySelector('img')?.dispatchEvent(new Event('load')));
  deletion()?.focus();
  await act(async () => deletion()?.click());
  document.querySelector('a')?.focus();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', false);
  respond();
  await until(() => expect(deletion()).toBeUndefined());
  expect(document.activeElement).toBe(document.querySelector('a'));
});

it('別画面で画像が変わったら、削除済みにせず再確認を案内する', async () => {
  await act(async () => document.querySelector('img')?.dispatchEvent(new Event('load')));
  remove.mockRejectedValueOnce(new ORPCError('CONFLICT'));
  await act(async () => deletion()?.click());
  expect(document.querySelector('[role=alert]')?.textContent).toContain('ページを再読み込み');
  expect(deletion()).toBeDefined();
  expect(document.querySelector('img')?.src).toBe('blob:original');
});

it('画像が壊れていても、取得した画像だけは削除できる', async () => {
  await act(async () => document.querySelector('img')?.dispatchEvent(new Event('error')));
  expect(document.querySelector('[role=alert]')?.textContent).toContain('表示できません');
  await act(async () => deletion()?.click());
  expect(remove).toHaveBeenCalledExactlyOnceWith(
    { headers: { 'if-match': '"original"' } },
    { context: { writer: 'u1' } },
  );
});
