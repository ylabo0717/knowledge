// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';
import type { ManagedMailSettings } from '../../../../lib/api';

const api = vi.hoisted(() => ({ update: vi.fn(), test: vi.fn() }));
vi.mock('../../../../lib/api', () => ({ browserApi: { admin: { mailSettings: api } } }));

import { MailSettingsForm } from './mail-settings-form';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.update.mockReset();
  api.test.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const values = {
  host: 'mail.example.com',
  port: 587,
  security: 'starttls',
  username: 'user',
  fromAddress: 'knowledge@example.com',
  fromName: 'Knowledge',
} as const;
const opened: ManagedMailSettings = { ...values, hasPassword: true, managedByEnv: false };

const show = (initial: ManagedMailSettings) =>
  act(async () =>
    root.render(
      <WithMessages>
        <MailSettingsForm initial={initial} />
      </WithMessages>,
    ),
  );
const input = (name: string) => document.querySelector<HTMLInputElement>(`[name=${name}]`);
const type = (name: string, value: string) =>
  act(async () => {
    const field = input(name);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
const save = () => act(async () => document.querySelector('form')?.requestSubmit());
const testButton = () =>
  [...document.querySelectorAll('button')].find(
    (button) => button.textContent === 'テストメールを送信',
  );
const sendTest = () => act(async () => testButton()?.click());
const alertText = () =>
  [...document.querySelectorAll('[role=alert]')].map((alert) => alert.textContent).join('\n');
const statusText = () => document.querySelector('[role=status]')?.textContent;

describe('MailSettingsForm', () => {
  it('保存しなくても、書いてあるサーバーにつなぎに行くので、AI エージェントが試すときも人に確かめる', async () => {
    await show(opened);
    expect(testButton()?.getAttribute('data-agent-confirm')).toContain('テストメールを送信する');
  });

  it('パスワードを打たなければ送らず、打てば送る。保存したら、保存済みと出す', async () => {
    const initial = { ...opened, hasPassword: false };
    api.update.mockResolvedValue(opened);
    await show(initial);
    expect(document.body.textContent).not.toContain('保存済みです');
    await save();
    expect(api.update.mock.lastCall?.[0]).toEqual({
      ...values,
      password: undefined,
      base: initial,
    });
    expect(statusText()).toBe('保存しました');
    expect(document.body.textContent).toContain('保存済みです');
    await type('password', 'himitsu');
    await save();
    expect(api.update.mock.lastCall?.[0]).toEqual({ ...values, password: 'himitsu', base: opened });
    // 続けてほかの欄だけを変えても、前に打ったパスワードは送り直さない
    expect(input('password')?.value).toBe('');
  });

  it('形の合わない欄は、どう直すかを知らせて、保存もテストもしない', async () => {
    await show(opened);
    for (const [name, wrong, message] of [
      ['host', 'https://mail.example.com', 'SMTP サーバーは'],
      ['port', '99999', 'ポートは'],
      ['fromAddress', '', '差出人のメールアドレスを'],
    ] as const) {
      await type(name, wrong);
      await save();
      expect(alertText()).toContain(message);
      await sendTest();
      expect(alertText()).toContain(message);
      await type(name, String(values[name]));
    }
    expect(api.update).not.toHaveBeenCalled();
    expect(api.test).not.toHaveBeenCalled();
  });

  it('保存せずに、打った内容で自分にテストメールを送り、どのサーバーから誰に送ったかを出す', async () => {
    api.test.mockResolvedValue({ to: 'admin@example.com', failure: null });
    await show(opened);
    await type('host', 'new.example.com');
    await type('password', 'himitsu');
    await sendTest();
    expect(api.test).toHaveBeenCalledWith({
      settings: { ...values, host: 'new.example.com', password: 'himitsu' },
    });
    expect(api.update).not.toHaveBeenCalled();
    expect(statusText()).toContain('new.example.com から admin@example.com に');
  });

  it('サーバーに渡せなければ、わけと直し方とサーバーの応答を出す。パスワードが要れば、要ると出す', async () => {
    api.test.mockResolvedValueOnce({
      to: 'admin@example.com',
      failure: { reason: 'auth', response: '535 Authentication failed' },
    });
    await show(opened);
    await sendTest();
    expect(alertText()).toContain('ユーザー名とパスワードを確認');
    expect(alertText()).toContain('535 Authentication failed');
    expect(statusText()).toBeUndefined();
    api.test.mockRejectedValueOnce(
      new ORPCError('MAIL_PASSWORD_REQUIRED', { defined: true, status: 422 }),
    );
    await sendTest();
    expect(alertText()).toContain('パスワードを入力してください');
  });

  it('環境変数で決めていれば、値だけを見せ、いまの設定でテストメールを送れる', async () => {
    api.test.mockResolvedValue({ to: 'admin@example.com', failure: null });
    await show({ ...opened, managedByEnv: true });
    expect(document.querySelector('form')).toBeNull();
    expect(document.body.textContent).toContain('mail.example.com');
    expect(document.body.textContent).toContain('SMTP_URL');
    await sendTest();
    expect(api.test).toHaveBeenCalledWith({});
    expect(statusText()).toContain('admin@example.com');
  });

  it('応答を待つ間にもう一度押しても、テストメールも保存も 1 回だけ送る', async () => {
    api.test.mockReturnValue(new Promise(() => {}));
    api.update.mockReturnValue(new Promise(() => {}));
    await show(opened);
    const [testButton, saveButton] = [
      ...document.querySelectorAll('button[data-agent-confirm]'),
    ] as HTMLElement[];
    for (const button of [testButton, testButton, saveButton, saveButton]) {
      await act(async () => button?.click());
    }
    expect(api.test).toHaveBeenCalledTimes(1);
    expect(api.update).toHaveBeenCalledTimes(1);
  });

  it('画面の JavaScript が動く前に送っても、パスワードを URL に残さない', async () => {
    await show(opened);
    expect(document.querySelector('form')?.method).toBe('post');
  });
});
