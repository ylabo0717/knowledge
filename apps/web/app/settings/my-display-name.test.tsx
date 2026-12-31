// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';

const api = vi.hoisted(() => ({ sent: [] as unknown[], conflict: false, fail: false }));
vi.mock('../../lib/api', () => ({
  browserApi: {
    me: {
      update: async (input: { displayName: string }) => {
        api.sent.push(input);
        if (api.conflict) throw new ORPCError('CONFLICT', { defined: true, status: 409 });
        if (api.fail) throw new Error('届かない');
        return input;
      },
    },
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { MyDisplayName } from './my-display-name';

let root: Root;
const alert = () => document.querySelector('[role=alert]')?.textContent;
const status = () => document.querySelector('[aria-live=polite]')?.textContent;
const save = () =>
  act(async () => document.querySelector<HTMLButtonElement>('button[type=submit]')?.click());

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.sent = [];
  api.conflict = false;
  api.fail = false;
  root = createRoot(document.body);
  await act(async () =>
    root.render(
      <WithMessages>
        <MyDisplayName me={{ id: 'u', displayName: '佐藤' }} />
      </WithMessages>,
    ),
  );
  await save();
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('見出しの「表示名」を欄の名前にも使い、欄の上にくり返さない', () => {
  const input = document.querySelector('input[name=displayName]');
  const name = document.getElementById(input?.getAttribute('aria-labelledby') ?? '');
  expect(name?.matches('h3')).toBe(true);
  expect(name?.textContent).toBe('表示名');
  expect(document.querySelector('label')).toBeNull();
});

it('保存したあとにもう一度保存して失敗したら、「保存しました」を消してエラーだけを出す', async () => {
  expect(status()).toBe('表示名を保存しました');
  api.fail = true;
  await save();
  expect(alert()).toBeTruthy();
  expect(status()).toBe('');
});

it('名前を続けて保存すると、前の応答で確定した名前を添える', async () => {
  const input = document.querySelector<HTMLInputElement>('input[name=displayName]');
  for (const name of [' 田中 ', '鈴木']) {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, name);
      input?.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await save();
  }
  expect(api.sent.slice(1)).toEqual([
    { displayName: '田中', baseDisplayName: '佐藤' },
    { displayName: '鈴木', baseDisplayName: '田中' },
  ]);
});

it('保存したあとに書き換え始めたら「保存しました」を消し、競合しても入力を保つ', async () => {
  expect(status()).toBe('表示名を保存しました');
  const input = document.querySelector<HTMLInputElement>('input[name=displayName]');
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, '田中');
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(status()).toBe('');
  api.conflict = true;
  await save();
  expect(input?.value).toBe('田中');
  expect(alert()).toContain('再読み込み');
  expect(status()).toBe('');
});
