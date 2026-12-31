// @vitest-environment jsdom
import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

/** 画像を消す API の応答。テストが respond を呼ぶまで返らない */
let respond: () => void;
const upload = vi.hoisted(() => vi.fn());
const remove = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({
  browserApi: {
    me: { avatar: { delete: remove, set: upload } },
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
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('png', { headers: { etag: '"original"' } })),
  );
  upload.mockReset();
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
  vi.restoreAllMocks();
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

it('同じ画面で言語が変われば、画像を取り直さずに表示できない案内を訳し直す', async () => {
  await act(async () => document.querySelector('img')?.dispatchEvent(new Event('error')));
  expect(document.querySelector('[role=alert]')?.textContent).toContain('表示できません');
  await act(async () =>
    root.render(
      <WithMessages locale="en">
        <AvatarForm me={{ id: 'u1', displayName: '山田', disabled: false }} />
      </WithMessages>,
    ),
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(URL.revokeObjectURL).not.toHaveBeenCalled();
  expect(document.querySelector('[role=alert]')?.textContent).toContain('cannot be displayed');
});

it.each([500, 200])('画像の取得に失敗したかタグがないときは変更できない（%s）', async (status) => {
  vi.mocked(fetch).mockResolvedValueOnce(new Response(null, { status }));
  await act(async () =>
    root.render(
      <WithMessages>
        <AvatarForm key="retry" me={{ id: 'u1', displayName: '山田', disabled: false }} />
      </WithMessages>,
    ),
  );
  expect(document.querySelector('[role=alert]')?.textContent).toContain('ページを再読み込み');
  expect(document.querySelector('input')?.disabled).toBe(true);
  expect(deletion()).toBeUndefined();
  await act(async () =>
    root.render(
      <WithMessages locale="en">
        <AvatarForm key="retry" me={{ id: 'u1', displayName: '山田', disabled: false }} />
      </WithMessages>,
    ),
  );
  expect(document.querySelector('[role=alert]')?.textContent).toContain('Could not load');
  expect(fetch).toHaveBeenCalledTimes(2);
});

async function choose() {
  vi.stubGlobal('createImageBitmap', async () => ({ width: 2, height: 2, close: () => {} }));
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
  vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation((callback) =>
    callback(new Blob(['pic'])),
  );
  const chooser = document.querySelector('input');
  Object.defineProperty(chooser, 'files', {
    configurable: true,
    value: [new File(['pic'], 'a.png')],
  });
  await act(async () => chooser?.dispatchEvent(new Event('change', { bubbles: true })));
}

it('置換の競合では表示中の画像を残し再確認を案内する', async () => {
  await act(async () => document.querySelector('img')?.dispatchEvent(new Event('load')));
  upload.mockRejectedValueOnce(new ORPCError('CONFLICT'));
  await choose();
  expect(upload).toHaveBeenCalledExactlyOnceWith(
    { headers: { 'if-match': '"original"' }, body: { file: expect.any(File) } },
    { context: { writer: 'u1' } },
  );
  expect(document.querySelector('[role=alert]')?.textContent).toContain('ページを再読み込み');
  expect(document.querySelector('img')?.src).toBe('blob:original');
  expect(fetch).toHaveBeenCalledTimes(1);
});

it('画像なしから追加したら取り直した画像のタグで削除する', async () => {
  vi.mocked(fetch)
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response('new', { headers: { etag: '"uploaded"' } }));
  await act(async () =>
    root.render(
      <WithMessages>
        <AvatarForm key="new" me={{ id: 'u1', displayName: '山田', disabled: false }} />
      </WithMessages>,
    ),
  );
  upload.mockResolvedValueOnce(undefined);
  await choose();
  expect(upload.mock.calls[0]?.[0].headers).toEqual({ 'if-match': '"none"' });
  expect(fetch).toHaveBeenCalledTimes(3);
  await act(async () => document.querySelector('img')?.dispatchEvent(new Event('load')));
  await act(async () => deletion()?.click());
  expect(remove.mock.calls[0]?.[0].headers).toEqual({ 'if-match': '"uploaded"' });
});
