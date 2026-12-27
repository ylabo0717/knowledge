// @vitest-environment jsdom

import { ORPCError } from '@orpc/client';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { WithMessages } from '../../../../../i18n/testing';
import type { MailTemplate } from '../../../../../lib/api';

const api = vi.hoisted(() => ({ update: vi.fn(), preview: vi.fn() }));
vi.mock('../../../../../lib/api', () => ({ browserApi: { admin: { mailTemplates: api } } }));

const router = vi.hoisted(() => ({ bfcacheId: 'first' }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));

import { SettingsDraft } from '../../settings-draft';
import { MailTemplateForm } from './mail-template-form';

let root: Root;
beforeEach(async () => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  router.bfcacheId = 'first';
  api.update.mockReset();
  api.preview.mockReset();
  root = createRoot(document.body.appendChild(document.createElement('div')));
  await open();
});
const open = () =>
  act(async () =>
    root.render(
      <WithMessages>
        <SettingsDraft>
          <MailTemplateForm initial={opened} />
        </SettingsDraft>
      </WithMessages>,
    ),
  );
afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const defaults = {
  ja: { subject: 'ログインコード', text: '{{code}} です' },
  en: { subject: 'Login code', text: 'It is {{code}}' },
};
const written = { ja: { subject: '変えた件名', text: '変えた {{code}}' }, en: defaults.en };
const opened: MailTemplate = {
  kind: 'login_code',
  ...written,
  customized: true,
  defaults,
  subjectVariables: ['minutes'],
  textVariables: ['code', 'minutes'],
  requiredVariables: ['code'],
};

const field = (name: string) =>
  document.querySelector<HTMLInputElement | HTMLTextAreaElement>(`[name="${name}"]`);
const type = (name: string, value: string) =>
  act(async () => {
    const target = field(name);
    if (!target) throw new Error(`${name} がない`);
    const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value') ?? {};
    set?.call(target, value);
    target.dispatchEvent(new Event('input', { bubbles: true }));
  });
const press = (name: string) =>
  act(async () =>
    [...document.querySelectorAll('button')].find((b) => b.textContent === name)?.click(),
  );
const save = () => act(async () => document.querySelector('form')?.requestSubmit());
const alertText = () => document.querySelector('[role=alert]')?.textContent;

describe('MailTemplateForm', () => {
  it('リンクで開き直したときにも書きかけの件名と本文を残す', async () => {
    await type('ja.subject', '新しい件名');
    await type('en.text', 'Body {{code}}');
    router.bfcacheId = 'second';
    await open();
    expect(field('ja.subject')?.value).toBe('新しい件名');
    expect(field('en.text')?.value).toBe('Body {{code}}');
    expect(api.update).not.toHaveBeenCalled();
  });

  it('未保存の文面を残したままほかのページへの移動を取り消せる', async () => {
    await type('ja.text', '続き');
    const ask = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const link = document.body.appendChild(document.createElement('a'));
    link.href = '/admin/settings';
    try {
      expect(link.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))).toBe(
        false,
      );
    } finally {
      link.remove();
      ask.mockRestore();
    }
  });

  it('使える項目を、件名で使えるか、必ず要るかと一緒に並べる', () => {
    const [code, minutes] = document.querySelectorAll('dd');
    expect(document.querySelector('dt')?.textContent).toBe('{{code}}');
    expect(code?.textContent).toContain('本文だけで使えます。本文に必ず入れてください。');
    expect(minutes?.textContent).toBe('コードの有効期間（分）です。');
  });

  it('初期の文面に戻すと欄だけを入れ替え、保存すると送る', async () => {
    api.update.mockResolvedValue({ ...opened, ...defaults, customized: false });
    await press('初期の文面に戻す');
    expect(api.update).not.toHaveBeenCalled();
    expect(field('ja.subject')?.value).toBe('ログインコード');
    expect(field('ja.text')?.value).toBe('{{code}} です');
    await save();
    expect(api.update.mock.lastCall?.[0]).toMatchObject({ kind: 'login_code', ...defaults });
    expect(document.body.textContent).toContain('保存しました');
  });

  it('保存したあとに初期の文面へ戻したら、「保存しました」を消す', async () => {
    api.update.mockResolvedValue(opened);
    await save();
    expect(document.body.textContent).toContain('保存しました');
    await press('初期の文面に戻す');
    expect(document.body.textContent).not.toContain('保存しました');
  });

  it('空の欄は送らずに、どの欄かを知らせる', async () => {
    await type('en.text', ' ');
    await save();
    expect(alertText()).toBe('本文（英語）を入力してください。');
    await type('en.text', 'a'.repeat(10_001));
    await press('プレビュー');
    expect(document.body.textContent).toContain('本文（英語）が長すぎます。');
    expect(api.update).not.toHaveBeenCalled();
    expect(api.preview).not.toHaveBeenCalled();
  });

  it('項目の使い方を断られたら、どの欄のどの項目かを知らせる。書いたものは残す', async () => {
    const invalid = new ORPCError('MAIL_TEMPLATE_INVALID', {
      defined: true,
      status: 422,
      data: { locale: 'ja', reason: 'missing_variable', name: 'code' },
    });
    api.update.mockRejectedValue(invalid);
    await type('ja.text', 'コードなし');
    await save();
    expect(alertText()).toBe('本文（日本語）に {{code}} を入れてください。');
    expect(field('ja.text')?.value).toBe('コードなし');
  });

  it('プレビューは保存せずに、見本の値を入れた件名と本文を両方の言語で見せる', async () => {
    api.preview.mockResolvedValue({
      ja: { subject: '変えた件名', text: '変えた 123456\n' },
      en: { subject: 'Login code', text: 'It is 123456\n' },
    });
    await press('プレビュー');
    expect(api.preview.mock.lastCall?.[0]).toEqual({ kind: 'login_code', ...written });
    expect(document.body.textContent).toContain('変えた 123456');
    expect(document.body.textContent).toContain('It is 123456');
    expect(api.update).not.toHaveBeenCalled();
  });

  it('ほかの画面が先に変えていたら、最新の文面を見せる', async () => {
    const current = { ...opened, ja: { subject: '別の件名', text: '別 {{code}}' } };
    api.update.mockRejectedValue(
      new ORPCError('CONFLICT', { defined: true, status: 409, data: { current } }),
    );
    await save();
    expect(alertText()).toContain('ほかの画面で設定が変更されていた');
    expect(document.body.textContent).toContain('別の件名');
    expect(field('ja.subject')?.value).toBe('変えた件名');
  });

  it('応答を待つ間にもう一度押しても、プレビューも保存も 1 回だけ送る', async () => {
    api.preview.mockReturnValue(new Promise(() => {}));
    api.update.mockReturnValue(new Promise(() => {}));
    const [previewButton, saveButton] = [...document.querySelectorAll('button')].slice(-2);
    for (const button of [previewButton, previewButton, saveButton, saveButton]) {
      await act(async () => button?.click());
    }
    expect(api.preview).toHaveBeenCalledTimes(1);
    expect(api.update).toHaveBeenCalledTimes(1);
  });
});
