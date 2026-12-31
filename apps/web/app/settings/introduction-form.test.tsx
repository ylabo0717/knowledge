// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { asksBeforeUnload } from '../../lib/testing/asks-before-unload';
import { ConfirmLeavingProfile } from './profile-drafts';

const api = vi.hoisted(() => ({ sent: [] as unknown[], conflict: false, fail: false, stored: {} }));
vi.mock('../../lib/api', () => ({
  browserApi: {
    me: {
      update: async (input: { introduction: object }, { context }: { context: object }) => {
        api.sent.push({ ...input, ...context });
        if (api.conflict) throw new ORPCError('CONFLICT', { defined: true, status: 409 });
        if (api.fail) throw new Error('届かない');
        return { introduction: { ...input.introduction, ...api.stored, interestsUpdatedAt: null } };
      },
    },
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { IntroductionForm } from './introduction-form';

let root: Root;
const alert = () => document.querySelector('[role=alert]')?.textContent;
const status = () => document.querySelector('[aria-live=polite]')?.textContent;
const save = () =>
  act(async () => document.querySelector<HTMLButtonElement>('button[type=submit]')?.click());
const write = (name: string, value: string) => {
  const input = document.querySelector<HTMLInputElement>(`input[name=${name}]`);
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value);
    input?.dispatchEvent(new Event('input', { bubbles: true }));
  });
};

beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.conflict = false;
  Object.assign(api, { sent: [], fail: false, stored: {} });
  root = createRoot(document.body);
  await act(async () =>
    root.render(
      <WithMessages>
        <ConfirmLeavingProfile />
        <IntroductionForm
          userId="u"
          initial={{
            affiliation: '開発部',
            bio: '',
            interests: ['ベクトル検索', '菓子'],
            interestsUpdatedAt: '2026-12-01T00:00:00.000Z',
          }}
        />
      </WithMessages>,
    ),
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
});

it('書いた自己紹介をまとめて、書いた人を添えて送り、保存したと知らせる', async () => {
  write('bio', 'DB の係');
  write('interests', 'ベクトル検索、PDF');
  await save();
  expect(api.sent).toEqual([
    {
      baseIntroduction: {
        affiliation: '開発部',
        bio: '',
        interests: ['ベクトル検索', '菓子'],
        interestsUpdatedAt: '2026-12-01T00:00:00.000Z',
      },
      introduction: { affiliation: '開発部', bio: 'DB の係', interests: ['ベクトル検索', 'PDF'] },
      writer: 'u',
    },
  ]);
  expect(status()).toBe('自己紹介を保存しました');
});

it('続けて保存すると直前に確定した内容を照合し、競合したら入力を残す', async () => {
  write('bio', '担当');
  await save();
  api.conflict = true;
  write('bio', '担当の続き');
  await save();
  expect(api.sent[1]).toMatchObject({ baseIntroduction: { bio: '担当' } });
  expect(alert()).toContain('再読み込み');
  expect(status()).toBe('');
  expect(document.querySelector<HTMLInputElement>('input[name=bio]')?.value).toBe('担当の続き');
  expect(asksBeforeUnload()).toBe(true);
});

it('決まりに合わなければ送らず、わけを出す', async () => {
  write('interests', 'a、b、c、d、e、f');
  await save();
  expect(api.sent).toEqual([]);
  expect(alert()).toBe('最近の興味は 5 つまでにしてください');
});

it('保存できなければ知らせる', async () => {
  api.fail = true;
  await save();
  expect(alert()).toBe('保存できませんでした。もう一度試してください。');
  expect(status()).toBe('');
});

it('送ったものと違う内容が返ったら、保存したとは出さず、書いた文字を残す', async () => {
  api.stored = { bio: 'ほかの画面で書いた' };
  write('bio', 'DB の係');
  await save();
  expect(alert()).toBe('ほかの画面で変更されました。ページを再読み込みしてください。');
  expect(status()).toBe('');
  expect(document.querySelector<HTMLInputElement>('input[name=bio]')?.value).toBe('DB の係');
});

it('未保存の自己紹介を残して移動をやめ、元に戻すと離れられる', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const link = document.body.appendChild(document.createElement('a'));
  link.href = '/tags';
  write('bio', 'DB の係');
  expect(asksBeforeUnload()).toBe(true);
  expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(
    false,
  );
  expect(confirm).toHaveBeenCalledWith('自己紹介の変更は未保存です。 保存せずに移動しますか？');
  const discard = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === '自己紹介を元に戻す',
  );
  await act(async () => discard?.click());
  expect(document.querySelector<HTMLInputElement>('input[name=bio]')?.value).toBe('');
  expect(asksBeforeUnload()).toBe(false);
  link.remove();
});
