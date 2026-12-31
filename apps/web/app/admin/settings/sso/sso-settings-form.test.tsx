// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';
import type { ManagedSsoSettings } from '../../../../lib/api';

const api = vi.hoisted(() => ({ update: vi.fn(), check: vi.fn() }));
vi.mock('../../../../lib/api', () => ({ browserApi: { admin: { ssoSettings: api } } }));

import { SsoSettingsForm } from './sso-settings-form';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  api.update.mockReset();
  api.check.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const values = { issuer: 'https://idp.example.com', clientId: 'knowledge', trustEmail: false };
const redirectUri = 'https://knowledge.example.com/api/v1/auth/oidc/callback';
const opened: ManagedSsoSettings = {
  ...values,
  hasSecret: true,
  redirectUri,
  managedByEnv: false,
};

const show = (initial: ManagedSsoSettings) =>
  act(async () =>
    root.render(
      <WithMessages>
        <SsoSettingsForm initial={initial} />
      </WithMessages>,
    ),
  );
const type = (name: string, value: string) =>
  act(async () => {
    const field = document.querySelector<HTMLInputElement>(`[name=${name}]`);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(field, value);
    field?.dispatchEvent(new Event('input', { bubbles: true }));
  });
const save = () => act(async () => document.querySelector('form')?.requestSubmit());
const check = () =>
  act(async () =>
    [...document.querySelectorAll('button')]
      .find((button) => button.textContent === '接続を確認')
      ?.click(),
  );
const alertText = () =>
  [...document.querySelectorAll('[role=alert]')].map((alert) => alert.textContent).join('\n');
const statusText = () => document.querySelector('[role=status]')?.textContent;

describe('SsoSettingsForm', () => {
  it('シークレットを打たなければ送らず、打てば送る。保存したら、保存済みと出す', async () => {
    const initial = { ...opened, hasSecret: false };
    api.update.mockResolvedValue(opened);
    await show(initial);
    expect(document.body.textContent).toContain(redirectUri);
    expect(document.body.textContent).not.toContain('保存済みです');
    await save();
    expect(api.update.mock.lastCall?.[0]).toEqual({
      ...values,
      clientSecret: undefined,
      base: initial,
    });
    expect(statusText()).toBe('保存しました');
    expect(document.body.textContent).toContain('保存済みです');
    await type('clientSecret', 'himitsu');
    await save();
    expect(api.update.mock.lastCall?.[0]).toEqual({
      ...values,
      clientSecret: 'himitsu',
      base: opened,
    });
  });

  it('形の合わない欄は、どう直すかを知らせて、保存も確認もしない', async () => {
    await show(opened);
    for (const [name, wrong, message] of [
      ['issuer', 'idp.example.com', '発行者の URL は'],
      ['clientId', '', 'クライアント ID を'],
    ] as const) {
      await type(name, wrong);
      await save();
      expect(alertText()).toContain(message);
      await check();
      expect(alertText()).toContain(message);
      await type(name, values[name]);
    }
    expect(api.update).not.toHaveBeenCalled();
    expect(api.check).not.toHaveBeenCalled();
  });

  it('保存せずに、打った内容で接続を確かめる。つながらなければ、わけと直し方を出す', async () => {
    api.check.mockResolvedValueOnce({ failure: null });
    await show(opened);
    await type('issuer', 'https://b.example.com');
    await type('clientSecret', 'himitsu');
    await check();
    expect(api.check).toHaveBeenCalledWith({
      settings: { ...values, issuer: 'https://b.example.com', clientSecret: 'himitsu' },
    });
    expect(api.update).not.toHaveBeenCalled();
    // 結果が出たあとに欄を書き換えても、何を確かめた結果か分かる
    await type('issuer', 'https://d.example.com');
    await type('clientId', 'typo');
    expect(statusText()).toContain(
      'https://b.example.com にクライアント ID「knowledge」で接続できました',
    );
    await type('issuer', 'https://b.example.com');
    for (const [failure, message] of [
      [
        { reason: 'client', actualIssuer: null },
        'https://b.example.com がこのアプリ（クライアント ID「typo」）',
      ],
      [{ reason: 'unreachable', actualIssuer: null }, 'https://b.example.com に接続できません'],
      [{ reason: 'issuer_mismatch', actualIssuer: 'https://c.example.com' }, 'c.example.com'],
      [{ reason: 'issuer_mismatch', actualIssuer: null }, '一致しません'],
    ] as const) {
      api.check.mockResolvedValueOnce({ failure });
      await check();
      expect(alertText()).toContain(message);
      expect(statusText()).toBeUndefined();
    }
    api.check.mockRejectedValueOnce(
      new ORPCError('SSO_SECRET_REQUIRED', { defined: true, status: 422 }),
    );
    await check();
    expect(alertText()).toContain('クライアントシークレットを入力してください');
  });

  it('接続の確認に失敗したあとに、直して保存すると、前の失敗を消す', async () => {
    api.check.mockResolvedValue({ failure: { reason: 'unreachable', actualIssuer: null } });
    api.update.mockResolvedValue({ ...opened, issuer: 'https://sso.example.com' });
    await show(opened);
    await check();
    expect(alertText()).toContain('接続できません');
    await type('issuer', 'https://sso.example.com');
    await save();
    expect(statusText()).toBe('保存しました');
    expect(alertText()).toBe('');
  });

  it('接続できたあとに保存しても、保存のあとにすることの案内を残す', async () => {
    api.check.mockResolvedValue({ failure: null });
    api.update.mockResolvedValue(opened);
    await show(opened);
    await check();
    await save();
    expect(document.body.textContent).toContain('保存しました');
    expect(document.body.textContent).toContain('ログアウトする前に');
  });

  it('保存を待つ間は、接続を確かめられない。どの設定を試したのかが分からなくなるため', async () => {
    api.update.mockReturnValue(new Promise(() => {}));
    await show(opened);
    await save();
    api.check.mockClear();
    await check();
    expect(api.check).not.toHaveBeenCalled();
  });

  it('試した内容のまま保存したら、接続の確認の失敗を残す', async () => {
    api.check.mockResolvedValue({ failure: { reason: 'unreachable', actualIssuer: null } });
    api.update.mockResolvedValue(opened);
    await show(opened);
    await check();
    await save();
    expect(document.body.textContent).toContain('保存しました');
    expect(alertText()).toContain('接続できません');
  });

  it('保存を断られたら、接続の確認の結果を残す', async () => {
    api.check.mockResolvedValue({ failure: { reason: 'unreachable', actualIssuer: null } });
    api.update.mockRejectedValue(new TypeError('届かない'));
    await show(opened);
    await check();
    await save();
    expect(alertText()).toContain('接続できません');
  });

  it('接続の確認を待つ間に直して保存すると、あとから届いた結果を出さない', async () => {
    let respond = (_: unknown) => {};
    api.check.mockReturnValue(
      new Promise((resolve) => {
        respond = resolve;
      }),
    );
    api.update.mockResolvedValue({ ...opened, issuer: 'https://sso.example.com' });
    await show(opened);
    await check();
    await type('issuer', 'https://sso.example.com');
    await save();
    await act(async () => respond({ failure: { reason: 'unreachable', actualIssuer: null } }));
    expect(statusText()).toBe('保存しました');
    expect(alertText()).toBe('');
    // もう一度確かめられる
    api.check.mockResolvedValue({ failure: { reason: 'unreachable', actualIssuer: null } });
    await check();
    expect(alertText()).toContain('接続できません');
  });

  it('環境変数で決めていれば、値だけを見せ、いまの設定で接続を確かめられる', async () => {
    api.check.mockResolvedValue({ failure: null });
    await show({ ...opened, managedByEnv: true });
    expect(document.querySelector('form')).toBeNull();
    expect(document.body.textContent).toContain('https://idp.example.com');
    expect(document.body.textContent).toContain('OIDC_ISSUER');
    await check();
    expect(api.check).toHaveBeenCalledWith({});
    expect(statusText()).toContain('https://idp.example.com に');
  });

  it('応答を待つ間にもう一度押しても、接続の確認も保存も 1 回だけ送る', async () => {
    api.check.mockReturnValue(new Promise(() => {}));
    api.update.mockReturnValue(new Promise(() => {}));
    await show(opened);
    const [checkButton, saveButton] = [
      ...document.querySelectorAll('button[data-agent-confirm]'),
    ] as HTMLElement[];
    for (const button of [checkButton, checkButton, saveButton, saveButton]) {
      await act(async () => button?.click());
    }
    expect(api.check).toHaveBeenCalledTimes(1);
    expect(api.update).toHaveBeenCalledTimes(1);
  });
});
