// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../i18n/testing';
import type { ManagedLoginSettings } from '../../../../lib/api';

const update = vi.hoisted(() => vi.fn());
vi.mock('../../../../lib/api', () => ({
  browserApi: { admin: { loginSettings: { update } } },
}));

import { LoginSettingsForm } from './login-settings-form';

let root: Root;
beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  update.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
});
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const opened: ManagedLoginSettings = {
  emailDomains: ['example.com'],
  requireApproval: true,
  emailGuide: '',
  managedByEnv: [],
};
const show = (initial: ManagedLoginSettings) =>
  act(async () =>
    root.render(
      <WithMessages>
        <LoginSettingsForm initial={initial} />
      </WithMessages>,
    ),
  );
type FieldName = 'emailDomains' | 'emailGuide';
const field = (name: FieldName) =>
  document.querySelector<HTMLTextAreaElement>(`textarea[name=${name}]`);
const domains = () => field('emailDomains');
const type = (value: string, name: FieldName = 'emailDomains') =>
  act(async () => {
    const element = field(name);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      element,
      value,
    );
    element?.dispatchEvent(new Event('input', { bubbles: true }));
  });
const save = () => act(async () => document.querySelector('form')?.requestSubmit());
const alertText = () => document.querySelector('[role=alert]')?.textContent;

describe('LoginSettingsForm', () => {
  it('ドメインをそろえて重なりを除き、開いたときの設定と一緒に送る', async () => {
    const next = {
      emailDomains: ['example.com', 'b.example'],
      requireApproval: true,
      emailGuide: '',
    };
    update.mockResolvedValueOnce({ ...next, managedByEnv: [] });
    await show(opened);
    await type(' Example.com\n\n@b.example、example.com ');
    await save();
    expect(update).toHaveBeenCalledWith({ ...next, base: opened });
    expect(document.body.textContent).toContain('保存しました');
  });

  it('ドメインの形でないものがあれば、どれかを知らせて送らない', async () => {
    await show(opened);
    await type('example.com\nlocalhost');
    await save();
    expect(update).not.toHaveBeenCalled();
    expect(alertText()).toContain('「localhost」');
  });

  it('自分がログインできなくなる変更は、断られたわけを出して書いたものを残す', async () => {
    update.mockRejectedValueOnce(
      new ORPCError('OWN_LOGIN_BLOCKED', { defined: true, status: 422 }),
    );
    await show(opened);
    await type('b.example');
    await save();
    expect(alertText()).toContain('ログインできなくなります');
    expect(domains()?.value).toBe('b.example');
  });

  it('ほかの管理者が先に変えていたら、保存せずに最新の設定を見せる', async () => {
    const current = {
      emailDomains: [],
      requireApproval: false,
      emailGuide: '@example.com を使う',
      managedByEnv: [],
    };
    update.mockRejectedValueOnce(
      new ORPCError('CONFLICT', { defined: true, status: 409, data: { current } }),
    );
    await show(opened);
    await type('b.example');
    await save();
    expect(alertText()).toContain('保存していません');
    expect([...document.querySelectorAll('dd')].map((dd) => dd.textContent)).toEqual([
      'なし',
      'すぐに利用できる',
      '@example.com を使う',
    ]);
  });

  it('環境変数で決めた項目は、値と変数の名前を見せて変えさせず、残りの項目と一緒にそのまま送る', async () => {
    const initial: ManagedLoginSettings = { ...opened, managedByEnv: ['emailDomains'] };
    update.mockResolvedValueOnce(initial);
    await show(initial);
    expect(domains()).toBeNull();
    expect(document.body.textContent).toContain('example.com');
    expect(document.body.textContent).toContain('LOGIN_EMAIL_DOMAINS');
    await save();
    expect(update).toHaveBeenCalledWith({
      emailDomains: ['example.com'],
      requireApproval: true,
      emailGuide: '',
      base: initial,
    });
  });

  it('ほかをすべて環境変数で決めていても、断るときの案内は変えられる', async () => {
    const initial: ManagedLoginSettings = {
      ...opened,
      managedByEnv: ['emailDomains', 'requireApproval'],
    };
    update.mockResolvedValueOnce({ ...initial, emailGuide: '@example.com を使う' });
    await show(initial);
    expect(document.body.textContent).toContain('LOGIN_REQUIRE_APPROVAL');
    await type(' @example.com を使う ', 'emailGuide');
    await save();
    expect(update).toHaveBeenCalledWith({
      emailDomains: ['example.com'],
      requireApproval: true,
      emailGuide: '@example.com を使う',
      base: initial,
    });
  });

  it('長すぎる案内は、送らずに知らせ、書いたものを残す', async () => {
    await show(opened);
    await type('あ'.repeat(501), 'emailGuide');
    await save();
    expect(update).not.toHaveBeenCalled();
    expect(alertText()).toContain('500 文字まで');
    expect(field('emailGuide')?.value).toHaveLength(501);
  });
});
