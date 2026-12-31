// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { CORNER_ALERTS } from '../corner-alert';

const logout = vi.hoisted(() => vi.fn());
vi.mock('../../lib/api', () => ({
  browserApi: { auth: { logout } },
}));

import { LogOutButton } from './log-out-button';

let root: Root;
const replace = vi.fn();
const button = () => document.querySelector<HTMLElement>('button');

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  vi.stubGlobal('location', { replace });
  replace.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await act(async () =>
    root.render(
      <WithMessages>
        <LogOutButton />
        <div id={CORNER_ALERTS} />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it('違うアカウントでログインした人が、表示名を決めずにログアウトできる', async () => {
  logout.mockResolvedValue(undefined);
  await act(async () => button()?.click());
  expect(replace).toHaveBeenCalledWith('/login');
  // 押すと人のセッションが切れるので、AI エージェントには出さない
  expect(button()?.closest('[data-agent-hidden]')).not.toBeNull();
});

it('ログアウトできなければ、わけを知らせて、その画面に残る', async () => {
  logout.mockRejectedValue(new Error('届かない'));
  await act(async () => button()?.click());
  expect(document.querySelector('[role=alert]')?.textContent).toContain(
    'ログアウトできませんでした',
  );
  expect(replace).not.toHaveBeenCalled();
});
