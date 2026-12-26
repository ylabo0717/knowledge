// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

type Allow = (step: { confirm?: string }, options: { signal: AbortSignal }) => unknown;
const sdk = vi.hoisted(() => ({
  ask: undefined as Allow | undefined,
  unregister: vi.fn(),
  registerTools: vi.fn(),
}));
vi.mock('@ui-sdk/react/agent', () => ({
  createAgent: ({ allow }: { allow: Allow }) => {
    sdk.ask = allow;
    return {};
  },
  registerTools: sdk.registerTools,
}));
vi.mock('next/navigation', () => ({ usePathname: () => window.location.pathname }));

import { AgentTools } from './agent-tools';

let root: Root;
const open = (pathname: string) => {
  window.history.replaceState(null, '', pathname);
  return act(async () =>
    root.render(
      <WithMessages>
        <AgentTools />
      </WithMessages>,
    ),
  );
};
const button = (name: string) =>
  [...document.querySelectorAll('button')].find((el) => el.textContent === name);

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  sdk.unregister.mockReset();
  sdk.registerTools.mockReset().mockReturnValue(sdk.unregister);
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it.each([
  ['許可する', true],
  ['許可しない', false],
])(
  '確認の印がある操作は人に聞き、「%s」の答えに従う。聞くダイアログはエージェントから隠す',
  async (name, allowed) => {
    await open('/notes/n-1');
    let answer: unknown;
    await act(async () => {
      answer = sdk.ask?.({ confirm: 'ノートを公開する' }, { signal: new AbortController().signal });
    });
    const dialog = document.querySelector('[role=alertdialog]');
    expect(dialog?.textContent).toContain('ノートを公開する');
    // 隠さないと、エージェントが自分で「許可する」を押せる
    expect(button(name)?.closest('[data-agent-hidden]')).not.toBeNull();
    await act(async () => button(name)?.click());
    expect(await answer).toBe(allowed);
  },
);

it('トークンの画面では登録を解き、出たら登録し直す。動いている操作も、トークンの画面では断る', async () => {
  await open('/notes/n-1');
  expect(sdk.registerTools).toHaveBeenCalledTimes(1);
  const { allow } = sdk.registerTools.mock.calls[0]?.[1] ?? {};
  expect(allow()).toBe(true);
  await open('/settings/tokens');
  expect(sdk.unregister).toHaveBeenCalledTimes(1);
  expect(allow()).toBe(false);
  await open('/settings');
  expect(sdk.registerTools).toHaveBeenCalledTimes(2);
});
