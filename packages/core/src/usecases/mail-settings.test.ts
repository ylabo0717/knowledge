import { describe, expect, it } from 'vitest';
import {
  type MailConnection,
  MailDeliveryError,
  MailNotConfiguredError,
  type MailSettings,
} from '../domain/mail-server.js';
import type { Viewer } from '../domain/note.js';
import type { Mail, SettingGroups, UserRepository } from '../ports/index.js';
import {
  configuredMailer,
  currentMailer,
  getMailSettings,
  type MailSettingsDeps,
  sendTestMail,
  updateMailSettings,
  usesMail,
} from './mail-settings.js';
import { memoryCipher } from './memory-cipher.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { memorySsoServer } from './memory-sso-server.js';
import { sendIfConfigured } from './send-if-configured.js';

const now = new Date('2026-12-25T10:00:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'u-1', role: 'admin' };
const member: Viewer = { ...admin, role: 'member' };
const mail: Mail = { to: 'alice@example.com', subject: '件名', text: '本文' };

const settings: MailSettings = {
  host: 'mail.example.com',
  port: 587,
  security: 'starttls',
  username: 'user@example.com',
  fromAddress: 'knowledge@example.com',
  fromName: 'Knowledge',
};
const connected = (password: string, host = 'mail.example.com') =>
  `smtp://user%40example.com:${password}@${host}:587?requireTLS=true`;

/** 操作する人のアドレスは boss@example.com */
function setup(
  initial: SettingGroups['mail'] | null = null,
  env: MailSettingsDeps['mailServer']['env'] = null,
  issuer = '',
) {
  const { settingGroups, state, audits } = memorySettingGroup('mail', initial, {
    sso: { issuer, clientId: 'knowledge', trustEmail: false, sealedSecret: 'sealed:s' },
  });
  const sent: { url: string; mail: Mail }[] = [];
  const sender = {
    send: async ({ url }: MailConnection, mail: Mail) => {
      sent.push({ url, mail });
    },
  };
  const deps = {
    settingGroups,
    mailServer: {
      env,
      sender,
      cipher: memoryCipher,
    },
    ssoServer: memorySsoServer(),
    users: {
      findById: async () => ({ email: 'boss@example.com', locale: null }),
    } as unknown as UserRepository,
    clock: { now: () => now },
  };
  return { deps, state, audits, sent, sender };
}

/** 何も決めていないときの設定を、管理者として読む */
const initialOf = async (deps: MailSettingsDeps) => {
  const view = await getMailSettings(deps, admin);
  if (view === 'forbidden') throw new Error('読めなかった');
  return view.settings;
};

describe('configuredMailer', () => {
  it('送るたびに、いまの設定で送る。環境変数で決めていれば画面の設定より優先する', async () => {
    const { deps, state, sent } = setup({ ...settings, sealedPassword: 'sealed:p%' });
    const mailer = configuredMailer(deps);
    await mailer.send(mail);
    state.stored = { ...settings, username: '', security: 'tls', port: 465, sealedPassword: null };
    await mailer.send(mail);
    const url = 'smtp://env:25';
    const env = { connection: { url, from: { address: 'e@example.com', name: '' } }, settings };
    await configuredMailer({ ...deps, mailServer: { ...deps.mailServer, env } }).send(mail);
    expect(sent.map((s) => s.url)).toEqual([
      connected('p%25'),
      'smtps://mail.example.com:465',
      url,
    ]);
  });

  it('設定していないか、サーバーの名前が空なら送れない。止めなくてよい知らせは送らずに進める', async () => {
    for (const stored of [null, { ...settings, host: '', sealedPassword: null }]) {
      const mailer = configuredMailer(setup(stored).deps);
      await expect(mailer.send(mail)).rejects.toThrow(MailNotConfiguredError);
      await sendIfConfigured(mailer, mail);
    }
  });

  it('続けて送るための口は、設定していなければ作らない。作ったあとは同じ設定で送る', async () => {
    const { deps, state, sent } = setup();
    expect(await currentMailer(deps)).toBeNull();
    expect(await usesMail(deps)).toBe(false);
    state.stored = { ...settings, sealedPassword: 'sealed:p' };
    expect(await usesMail(deps)).toBe(true);
    const mailer = await currentMailer(deps);
    state.stored = null;
    await mailer?.send(mail);
    expect(sent.map((s) => s.url)).toEqual([connected('p')]);
  });

  it('設定があって送れなければ、止めなくてよい知らせでも投げる', async () => {
    const broken = { send: () => Promise.reject(new Error('止まっている')) };
    await expect(sendIfConfigured(broken, mail)).rejects.toThrow('止まっている');
  });

  it('暗号化の鍵が変わってパスワードを読めなければ、直し方を書いて投げる', async () => {
    const { deps } = setup({ ...settings, sealedPassword: '別の鍵' });
    await expect(configuredMailer(deps).send(mail)).rejects.toThrow('SETTINGS_SECRET');
    expect(await getMailSettings(deps, admin)).toMatchObject({ hasPassword: false });
    // 打ち直さずに保存しても直らないので、保存したことにしない
    expect(await updateMailSettings(deps, admin, settings, undefined, settings)).toEqual({
      kind: 'password_required',
    });
  });
});

describe('updateMailSettings', () => {
  it('パスワードは暗号化して保存し、応答にも監査ログにも出さない', async () => {
    const { deps, state, audits } = setup();
    const base = await initialOf(deps);
    const result = await updateMailSettings(deps, admin, settings, 'himitsu', base);
    expect(result).toEqual({
      kind: 'saved',
      view: { settings, hasPassword: true, managedByEnv: false },
    });
    expect(state.stored).toEqual({ ...settings, sealedPassword: 'sealed:himitsu' });
    expect(audits).toEqual([
      {
        actorId: 'u-1',
        action: 'settings.mail_changed',
        targetId: null,
        detail: JSON.stringify(settings),
        at: now,
      },
    ]);
  });

  it('差出人だけを変えるなら、保存したパスワードを使い続ける。サーバーの項目を変えるなら、打ち直しが要る', async () => {
    const { deps, state } = setup({ ...settings, sealedPassword: 'sealed:p' });
    const renamed = { ...settings, fromName: '社内ナレッジ' };
    expect(await updateMailSettings(deps, admin, renamed, undefined, settings)).toMatchObject({
      kind: 'saved',
    });
    expect(state.stored?.sealedPassword).toBe('sealed:p');
    for (const change of [
      { host: 'evil.example' },
      { port: 25 },
      { security: 'opportunistic' as const },
      { username: 'other' },
    ]) {
      const next = { ...renamed, ...change };
      expect(await updateMailSettings(deps, admin, next, undefined, renamed)).toEqual({
        kind: 'password_required',
      });
      expect(await sendTestMail(deps, admin, { settings: next, password: undefined })).toEqual({
        kind: 'password_required',
      });
    }
    // 認証をやめるなら、パスワードは要らず、保存したものも消す
    const open = { ...renamed, host: 'relay.example', username: '' };
    expect(await updateMailSettings(deps, admin, open, undefined, renamed)).toMatchObject({
      kind: 'saved',
      view: { hasPassword: false },
    });
    expect(state.stored?.sealedPassword).toBeNull();
  });

  it('見ていた設定と違えば何も変えない。送り直しは保存済みにし、パスワードだけの変更は保存する', async () => {
    const { deps, state, audits } = setup({ ...settings, sealedPassword: 'sealed:p' });
    const old = { ...settings, host: 'old.example' };
    const next = { ...settings, host: 'new.example' };
    expect(await updateMailSettings(deps, admin, next, 'p', old)).toMatchObject({
      kind: 'changed',
      current: { settings },
    });
    expect(await updateMailSettings(deps, admin, settings, 'other', old)).toMatchObject({
      kind: 'changed',
      current: { settings },
    });
    expect(await updateMailSettings(deps, admin, settings, 'p', old)).toMatchObject({
      kind: 'saved',
    });
    expect(audits).toEqual([]);
    expect(await updateMailSettings(deps, admin, settings, 'p2', settings)).toMatchObject({
      kind: 'saved',
    });
    expect(state.stored?.sealedPassword).toBe('sealed:p2');
    expect(audits).toHaveLength(1);
  });

  it('読んでから書くまでの間に同じ内容が保存されたら、保存済みにする', async () => {
    const { deps, state, audits } = setup();
    const { update } = deps.settingGroups;
    deps.settingGroups.update = async (...args) => {
      state.stored = { ...settings, sealedPassword: 'sealed:p' };
      return update(...args);
    };
    expect(
      await updateMailSettings(deps, admin, settings, 'p', await initialOf(deps)),
    ).toMatchObject({ kind: 'saved' });
    expect(audits).toEqual([]);
  });

  it('SSO を使っていなければ、メールをやめさせない。だれもログインできなくなるため', async () => {
    const stored = { ...settings, sealedPassword: 'sealed:p' };
    const none = { ...settings, host: '', username: '' };
    const alone = setup(stored);
    expect(await updateMailSettings(alone.deps, admin, none, undefined, settings)).toEqual({
      kind: 'sso_required',
    });
    expect(alone.state.stored).toEqual(stored);
    const { deps } = setup(stored, null, 'https://idp.example.com');
    expect((await updateMailSettings(deps, admin, none, undefined, settings)).kind).toBe('saved');
    // もともと設定していなければ、ほかの項目は変えられる
    const unset = setup({ ...none, sealedPassword: null });
    const renamed = { ...none, fromName: 'ナレッジ' };
    expect((await updateMailSettings(unset.deps, admin, renamed, undefined, none)).kind).toBe(
      'saved',
    );
  });

  it('一般の人は読めず変えられず試せない。環境変数で決めていれば変えられない', async () => {
    const { deps } = setup();
    const base = await initialOf(deps);
    expect(await getMailSettings(deps, member)).toBe('forbidden');
    expect(await updateMailSettings(deps, member, settings, 'p', base)).toEqual({
      kind: 'forbidden',
    });
    expect(await sendTestMail(deps, member, null)).toEqual({ kind: 'forbidden' });
    const connection = { url: 'smtp://env', from: { address: 'e@example.com', name: '' } };
    const managed = setup(null, { connection, settings }).deps;
    expect(await getMailSettings(managed, admin)).toEqual({
      settings,
      hasPassword: true,
      managedByEnv: true,
    });
    expect(await updateMailSettings(managed, admin, settings, 'p', settings)).toEqual({
      kind: 'managed_by_env',
    });
  });
});

describe('sendTestMail', () => {
  it('打った設定で、保存せずに自分へ送る。打っていなければ、いまの設定で送る', async () => {
    const { deps, state, sent } = setup({ ...settings, sealedPassword: 'sealed:p' });
    const draft = { settings: { ...settings, host: 'new.example' }, password: 'q' };
    expect(await sendTestMail(deps, admin, draft)).toEqual({
      kind: 'done',
      to: 'boss@example.com',
      failure: null,
    });
    await sendTestMail(deps, admin, null);
    expect(sent.map((s) => [s.url, s.mail.to])).toEqual([
      [connected('q', 'new.example'), 'boss@example.com'],
      [connected('p'), 'boss@example.com'],
    ]);
    expect(sent[0]?.mail.subject).toBe('[Knowledge] メールの設定の確認');
    expect(state.stored?.host).toBe('mail.example.com');
  });

  it('サーバーに渡せなければ、わけとサーバーの返事を返す。設定していなければ not_configured', async () => {
    const { deps, sender } = setup();
    expect(await sendTestMail(deps, admin, null)).toEqual({ kind: 'not_configured' });
    sender.send = async () => {
      throw new MailDeliveryError('auth', '535 だめ', null);
    };
    expect(await sendTestMail(deps, admin, { settings, password: 'p' })).toEqual({
      kind: 'done',
      to: 'boss@example.com',
      failure: { reason: 'auth', response: '535 だめ' },
    });
  });

  it('暗号化の鍵が変わって保存したパスワードを読めなければ、内容を打っても打たなくても password_required', async () => {
    const { deps, sent } = setup({ ...settings, sealedPassword: '別の鍵の暗号文' });
    for (const draft of [null, { settings, password: undefined }]) {
      expect(await sendTestMail(deps, admin, draft)).toEqual({ kind: 'password_required' });
    }
    expect(sent).toEqual([]);
  });
});
