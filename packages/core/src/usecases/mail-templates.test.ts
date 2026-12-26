import { describe, expect, it } from 'vitest';
import { MAIL_TEMPLATES, type MailTemplates } from '../domain/mail-template.js';
import type { Viewer } from '../domain/note.js';
import type { SettingGroupRepository } from '../ports/index.js';
import {
  listMailTemplates,
  type MailTexts,
  previewMailTemplate,
  updateMailTemplate,
} from './mail-templates.js';
import { memorySettingGroup } from './memory-setting-group.js';

const admin: Viewer = { kind: 'session', userId: 'u-admin', role: 'admin' };
const member: Viewer = { kind: 'session', userId: 'u-1', role: 'member' };
const now = new Date('2026-12-25T00:00:00Z');
const defaults: MailTexts = MAIL_TEMPLATES.approved.defaults;
const written: MailTexts = { ...defaults, ja: { subject: 'ようこそ', text: '使えます。' } };

const setup = (stored: MailTemplates | null = null) => {
  const group = memorySettingGroup('mailTemplates', stored);
  return { ...group, deps: { settingGroups: group.settingGroups, clock: { now: () => now } } };
};

describe('メールの文面の変更', () => {
  it('すべての種類を、初期の文面と使える名前と一緒に返す', async () => {
    const { deps } = setup({ approved: { ja: written.ja } });
    const list = await listMailTemplates(deps, admin);
    if (list === 'forbidden') throw new Error('forbidden');
    expect(list.map((t) => t.kind)).toEqual(Object.keys(MAIL_TEMPLATES));
    expect(list.filter((t) => t.customized)).toEqual([
      {
        kind: 'approved',
        ...written,
        customized: true,
        defaults,
        subjectVariables: [],
        textVariables: [],
        requiredVariables: [],
      },
    ]);
    expect(list.find((t) => t.kind === 'login_code')).toMatchObject({
      subjectVariables: ['minutes'],
      textVariables: ['code', 'minutes'],
      requiredVariables: ['code'],
    });
  });

  it('変えた言語だけを保存して監査ログに残し、初期の文面に戻すと消す', async () => {
    const { deps, state, audits } = setup();
    const saved = await updateMailTemplate(deps, admin, 'approved', written, defaults);
    expect(saved).toMatchObject({ kind: 'saved', view: { ...written, customized: true } });
    expect(state.stored).toEqual({ approved: { ja: written.ja } });
    expect(audits).toEqual([
      {
        actorId: 'u-admin',
        action: 'settings.mail_template_changed',
        targetId: null,
        detail: JSON.stringify({ kind: 'approved', ja: written.ja, en: written.en }),
        at: now,
      },
    ]);
    const reset = await updateMailTemplate(deps, admin, 'approved', defaults, written);
    expect(reset).toMatchObject({ kind: 'saved', view: { ...defaults, customized: false } });
    expect(state.stored).toEqual({});
  });

  it('見ていたあとにほかの管理者が変えていれば、変えずにいまの文面を返す', async () => {
    const { deps, state, audits } = setup({ approved: { ja: written.ja } });
    const other = { ...defaults, ja: { subject: '別', text: '別' } };
    expect(await updateMailTemplate(deps, admin, 'approved', other, defaults)).toMatchObject({
      kind: 'changed',
      current: written,
    });
    expect(state.stored).toEqual({ approved: { ja: written.ja } });
    // 応答だけが届かなかった保存の送り直しは、成功にする
    expect(await updateMailTemplate(deps, admin, 'approved', written, defaults)).toMatchObject({
      kind: 'saved',
    });
    expect(audits).toEqual([]);
  });

  it('保存の直前にほかの種類が変わっても、両方を残す', async () => {
    const { settingGroups, state } = setup();
    let raced = false;
    const racing = {
      ...settingGroups,
      update: async (...args: Parameters<SettingGroupRepository['update']>) => {
        if (!raced) {
          raced = true;
          state.stored = { login_disabled: { ja: written.ja } };
        }
        return settingGroups.update(...args);
      },
    } as SettingGroupRepository;
    const deps = { settingGroups: racing, clock: { now: () => now } };
    await updateMailTemplate(deps, admin, 'approved', written, defaults);
    expect(state.stored).toEqual({
      login_disabled: { ja: written.ja },
      approved: { ja: written.ja },
    });
  });

  it('使えない文面は、どの言語かを添えて断る。プレビューも同じ', async () => {
    const { deps, state } = setup();
    const next = { ...defaults, en: { subject: '{{url}}', text: 'x' } };
    const invalid = {
      kind: 'invalid',
      problem: { locale: 'en', reason: 'unknown_variable', name: 'url' },
    };
    expect(await updateMailTemplate(deps, admin, 'approved', next, defaults)).toEqual(invalid);
    expect(state.stored).toBeNull();
    const webOrigin = 'https://knowledge.example.com';
    expect(previewMailTemplate({ webOrigin }, admin, 'approved', next)).toEqual(invalid);
    expect(previewMailTemplate({ webOrigin }, admin, 'approved', written)).toEqual({
      kind: 'done',
      mail: {
        ja: { subject: 'ようこそ', text: '使えます。\n' },
        en: { ...defaults.en, text: `${defaults.en.text}\n` },
      },
    });
  });

  it('管理者のほかには使えない', async () => {
    const { deps } = setup();
    const forbidden = { kind: 'forbidden' };
    expect(await listMailTemplates(deps, member)).toBe('forbidden');
    expect(await updateMailTemplate(deps, member, 'approved', written, defaults)).toEqual(
      forbidden,
    );
    expect(previewMailTemplate({ webOrigin: '' }, member, 'approved', written)).toEqual(forbidden);
  });
});
