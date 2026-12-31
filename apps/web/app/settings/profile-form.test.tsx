// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { WithMessages } from '../../i18n/testing';
import { asksBeforeUnload } from '../../lib/testing/asks-before-unload';

const api = vi.hoisted(() => ({ sent: [] as unknown[], fail: null as Error | null, stored: {} }));
vi.mock('../../lib/api', () => ({
  browserApi: {
    me: {
      update: async (input: { introduction?: object }, { context }: { context: object }) => {
        api.sent.push({ ...input, ...context });
        if (api.fail) throw api.fail;
        return {
          displayName: '佐藤',
          ...input,
          introduction: { ...input.introduction, ...api.stored, interestsUpdatedAt: null },
        };
      },
    },
  },
}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => {} }) }));

import { ProfileForm } from './profile-form';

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
  Object.assign(api, { sent: [], fail: null, stored: {} });
  root = createRoot(document.body);
  await act(async () =>
    root.render(
      <WithMessages>
        <ProfileForm
          me={{
            id: 'u',
            displayName: '佐藤',
            introduction: {
              affiliation: '開発部',
              bio: '',
              interests: ['ベクトル検索', '菓子'],
              interestsUpdatedAt: '2026-12-01T00:00:00.000Z',
            },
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

/** 画面を開いたときに保存されていた自己紹介 */
const baseIntroduction = {
  affiliation: '開発部',
  bio: '',
  interests: ['ベクトル検索', '菓子'],
  interestsUpdatedAt: '2026-12-01T00:00:00.000Z',
};

it('書いた自己紹介をまとめて、書いた人を添えて送り、保存したと知らせる', async () => {
  write('bio', 'DB の係');
  write('interests', 'ベクトル検索、PDF');
  await save();
  expect(api.sent).toEqual([
    {
      introduction: { affiliation: '開発部', bio: 'DB の係', interests: ['ベクトル検索', 'PDF'] },
      baseIntroduction,
      writer: 'u',
    },
  ]);
  expect(status()).toBe('プロフィールを保存しました');
});

it('表示名と自己紹介を、1 回の保存でまとめて送る', async () => {
  write('displayName', '田中');
  write('bio', 'DB の係');
  await save();
  expect(api.sent).toEqual([
    {
      displayName: '田中',
      baseDisplayName: '佐藤',
      introduction: {
        affiliation: '開発部',
        bio: 'DB の係',
        interests: ['ベクトル検索', '菓子'],
      },
      baseIntroduction,
      writer: 'u',
    },
  ]);
  expect(status()).toBe('プロフィールを保存しました');
});

it('書き換えるまでは保存できず、Enter でも送らない', async () => {
  const submit = document.querySelector('button[type=submit]');
  expect(submit?.getAttribute('aria-disabled')).toBe('true');
  await act(async () => document.querySelector('form')?.requestSubmit());
  expect(api.sent).toEqual([]);
  write('displayName', '田中');
  expect(submit?.getAttribute('aria-disabled')).not.toBe('true');
});

it('保存したあとに書き換えて保存に失敗したら、「保存しました」を消してエラーだけを出す', async () => {
  write('displayName', '田中');
  await save();
  api.fail = new Error('届かない');
  write('displayName', '高橋');
  await save();
  expect(alert()).toBe('保存できませんでした。もう一度試してください。');
  expect(status()).toBe('');
});

it('最近の興味は、重なりをまとめて並べ、1 つずつ外せる', () => {
  write('interests', 'PDF、ｐｄｆ、菓子');
  expect(document.body.textContent).toContain('重複した興味は最初の 1 件だけを残します。');
  act(() => document.querySelector<HTMLButtonElement>('[aria-label="「PDF」を外す"]')?.click());
  expect(document.querySelector<HTMLInputElement>('input[name=interests]')?.value).toBe('菓子');
});

it('決まりに合わなければ送らず、わけを出す', async () => {
  write('interests', 'a、b、c、d、e、f');
  await save();
  expect(api.sent).toEqual([]);
  expect(alert()).toBe('最近の興味は 5 つまでにしてください');
});

it('保存できなければ知らせる', async () => {
  api.fail = new Error('届かない');
  write('bio', 'DB の係');
  await save();
  expect(alert()).toBe('保存できませんでした。もう一度試してください。');
  expect(status()).toBe('');
});

it('保存できたか分からないときは、前の内容に戻しても、もう一度送れる', async () => {
  api.fail = new Error('届かない');
  write('displayName', '田中');
  await save();
  api.fail = null;
  write('displayName', '佐藤');
  await save();
  expect(api.sent).toEqual([
    { displayName: '田中', baseDisplayName: '佐藤', writer: 'u' },
    { displayName: '佐藤', baseDisplayName: '佐藤', writer: 'u' },
  ]);
  expect(status()).toBe('プロフィールを保存しました');
  expect(document.querySelector('button[type=submit]')?.getAttribute('aria-disabled')).toBe('true');
});

it('API に断られたときは保存されていないので、元に戻した自己紹介を、あとの表示名の保存で送り直さない', async () => {
  api.fail = new ORPCError('UNAUTHORIZED', { defined: true, status: 401 });
  write('bio', 'DB の係');
  await save();
  api.fail = null;
  write('bio', '');
  expect(document.querySelector('button[type=submit]')?.getAttribute('aria-disabled')).toBe('true');
  write('displayName', '田中');
  await save();
  expect(api.sent.at(-1)).toEqual({ displayName: '田中', baseDisplayName: '佐藤', writer: 'u' });
});

it('続けて保存すると、前の保存で確かめた内容を添える', async () => {
  for (const name of [' 田中 ', '鈴木']) {
    write('displayName', name);
    await save();
  }
  write('bio', '担当');
  await save();
  write('bio', '担当の続き');
  await save();
  expect(api.sent).toMatchObject([
    { displayName: '田中', baseDisplayName: '佐藤' },
    { displayName: '鈴木', baseDisplayName: '田中' },
    { baseIntroduction: { bio: '' } },
    { baseIntroduction: { bio: '担当' } },
  ]);
});

it('表示名だけを保存した応答に、ほかの画面で直した自己紹介が入っていても、次の保存で上書きしない', async () => {
  api.stored = { affiliation: 'ほかの画面で書いた', bio: '', interests: [] };
  write('displayName', '田中');
  await save();
  expect(status()).toBe('プロフィールを保存しました');
  api.fail = new ORPCError('CONFLICT', { defined: true, status: 409 });
  write('bio', 'DB の係');
  await save();
  expect(api.sent.at(-1)).toMatchObject({ baseIntroduction });
});

it('ほかの画面で先に変えていたら、読み直すよう知らせ、書いた文字を残す', async () => {
  api.fail = new ORPCError('CONFLICT', { defined: true, status: 409 });
  write('bio', 'DB の係');
  await save();
  expect(alert()).toBe('ほかの画面で変更されました。ページを再読み込みしてください。');
  expect(status()).toBe('');
  expect(document.querySelector<HTMLInputElement>('input[name=bio]')?.value).toBe('DB の係');
  expect(asksBeforeUnload()).toBe(true);
});

it('送ったものと違う内容が返ったら、保存したとは出さず、書いた文字を残す', async () => {
  api.stored = { bio: 'ほかの画面で書いた' };
  write('bio', 'DB の係');
  await save();
  expect(alert()).toBe('ほかの画面で変更されました。ページを再読み込みしてください。');
  expect(status()).toBe('');
  expect(document.querySelector<HTMLInputElement>('input[name=bio]')?.value).toBe('DB の係');
});

it('未保存のプロフィールを残して移動をやめ、元に戻すと離れられる', async () => {
  const confirm = vi.fn(() => false);
  vi.stubGlobal('confirm', confirm);
  const link = document.body.appendChild(document.createElement('a'));
  link.href = '/tags';
  write('bio', 'DB の係');
  expect(asksBeforeUnload()).toBe(true);
  expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(
    false,
  );
  expect(confirm).toHaveBeenCalledWith(
    'プロフィールに未保存の変更があります。保存せずに移動しますか？',
  );
  const discard = [...document.querySelectorAll('button')].find(
    (button) => button.textContent === '元に戻す',
  );
  await act(async () => discard?.click());
  expect(document.querySelector<HTMLInputElement>('input[name=bio]')?.value).toBe('');
  expect(asksBeforeUnload()).toBe(false);
  link.remove();
});
