// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { LoginLinkForm } from './login-link-form';

const auth = vi.hoisted(() => ({ loginWithLink: vi.fn() }));
vi.mock('../../../lib/api', () => ({ browserApi: { auth } }));
const replace = vi.fn();

let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('location', { protocol: 'http:', hash: '#s3cret', replace });
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <LoginLinkForm />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

const press = () => act(async () => document.querySelector('button')?.click());

it('開いただけでは使わず、押すとリンクの秘密の値でログインして初回の画面へ移る', async () => {
  expect(auth.loginWithLink).not.toHaveBeenCalled();
  await act(async () =>
    root.render(
      <WithMessages locale="en">
        <LoginLinkForm />
      </WithMessages>,
    ),
  );
  auth.loginWithLink.mockResolvedValue({ id: 'u-1', profileConfirmed: false, locale: null });
  await press();
  expect(auth.loginWithLink).toHaveBeenCalledWith({ token: 's3cret', locale: 'en' });
  expect(replace).toHaveBeenCalledWith('/welcome?next=%2F');
});

it('使えないリンクなら、発行し直すように伝える。届かなければ、もう一度押せる', async () => {
  auth.loginWithLink.mockRejectedValueOnce(
    new ORPCError('LOGIN_LINK_INVALID', { status: 401, defined: true }),
  );
  await press();
  const alert = () => document.querySelector('[role=alert]')?.textContent;
  expect(alert()).toContain('リンクを発行し直してください');
  auth.loginWithLink.mockRejectedValueOnce(new Error('HTTP 502'));
  await press();
  expect(alert()).toBe('ログインできませんでした。時間をおいて、もう一度試してください。');
  expect(document.querySelector('button')?.disabled).toBe(false);
  expect(replace).not.toHaveBeenCalled();
});

it('応答を待つ間にもう一度押しても、1 回しか使えないリンクを 2 回送らない', async () => {
  auth.loginWithLink.mockReturnValueOnce(new Promise(() => {}));
  await press();
  await press();
  expect(auth.loginWithLink).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role=alert]')).toBeNull();
});
