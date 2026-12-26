import { describe, expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import { SsoConnectionError, type SsoSettings } from '../domain/sso-server.js';
import type { SettingGroups, UserRepository } from '../ports/index.js';
import { currentSso, type SsoSettingsDeps, usesSso } from './current-sso.js';
import type { MailSettingsDeps } from './mail-settings.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { memorySsoServer } from './memory-sso-server.js';
import { checkSso, getSsoSettings, updateSsoSettings } from './sso-settings.js';

const now = new Date('2026-12-25T10:00:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'u-1', role: 'admin' };
const member: Viewer = { ...admin, role: 'member' };

const none: SsoSettings = { issuer: '', clientId: '', trustEmail: false };
const settings: SsoSettings = {
  issuer: 'https://idp.example.com',
  clientId: 'knowledge',
  trustEmail: true,
};
const stored = { ...settings, sealedSecret: 'sealed:himitsu' };
const connection = {
  issuer: settings.issuer,
  clientId: settings.clientId,
  clientSecret: 'himitsu',
};

const mail = {
  port: 587,
  security: 'starttls',
  username: '',
  fromAddress: 'knowledge@example.com',
  fromName: '',
  sealedPassword: null,
} as const;

/** メールのサーバーは host（既定では設定してある）。操作する人のアドレスは boss@example.com */
function setup(
  initial: SettingGroups['sso'] | null = null,
  options: {
    env?: SsoSettingsDeps['ssoServer']['env'];
    emailDomains?: string[];
    host?: string;
  } = {},
) {
  const { settingGroups, state, audits } = memorySettingGroup('sso', initial, {
    mail: { ...mail, host: options.host ?? 'mail.example.com' },
  });
  const deps = {
    settingGroups,
    ssoServer: memorySsoServer(options.env),
    mailServer: { env: null } as unknown as MailSettingsDeps['mailServer'],
    loginEnv: { emailDomains: options.emailDomains ?? [] },
    adminEmails: new Set<string>(),
    users: { findById: async () => ({ email: 'boss@example.com' }) } as unknown as UserRepository,
    clock: { now: () => now },
  };
  return { deps, state, audits };
}

describe('currentSso', () => {
  it('環境変数で決めた ID プロバイダーを、管理画面の設定より優先する。どちらもなければ使わない', async () => {
    expect(await currentSso(setup().deps)).toBeNull();
    expect(await usesSso(setup().deps)).toBe(false);
    const { deps } = setup(stored);
    expect(await currentSso(deps)).toEqual({ provider: { connection }, trustEmail: true });
    expect(await usesSso(deps)).toBe(true);
    const env = {
      connection: { ...connection, issuer: 'https://env.example.com' },
      trustEmail: false,
    };
    expect(await currentSso(setup(stored, { env }).deps)).toEqual({
      provider: { connection: env.connection },
      trustEmail: false,
    });
    expect(await usesSso(setup(null, { env }).deps)).toBe(true);
  });

  it('暗号化の鍵が変わってシークレットを読めなければ、直し方を書いて投げる。画面には、シークレットがないと見せる', async () => {
    const { deps } = setup({ ...stored, sealedSecret: 'ほかの鍵' });
    await expect(currentSso(deps)).rejects.toThrow('SETTINGS_SECRET');
    expect(await getSsoSettings(deps, admin)).toMatchObject({ hasSecret: false });
  });
});

describe('updateSsoSettings', () => {
  it('保存したシークレットを読めなければ、同じ設定のままでも打ち直しを求め、保存済みにしない', async () => {
    const { deps, state } = setup({ ...stored, sealedSecret: 'ほかの鍵' });
    expect(await updateSsoSettings(deps, admin, settings, undefined, settings)).toEqual({
      kind: 'secret_required',
    });
    expect((await updateSsoSettings(deps, admin, settings, 'new', settings)).kind).toBe('saved');
    expect(state.stored).toEqual({ ...stored, sealedSecret: 'sealed:new' });
  });

  it('管理者だけが変えられる。シークレットは暗号化して持ち、監査ログにも応答にも残さない', async () => {
    const { deps, state, audits } = setup();
    expect(await updateSsoSettings(deps, member, settings, 'himitsu', none)).toEqual({
      kind: 'forbidden',
    });
    expect(await getSsoSettings(deps, member)).toBe('forbidden');
    expect(await updateSsoSettings(deps, admin, settings, 'himitsu', none)).toEqual({
      kind: 'saved',
      view: { settings, hasSecret: true, managedByEnv: false },
    });
    expect(state.stored).toEqual(stored);
    expect(audits).toEqual([
      {
        actorId: 'u-1',
        action: 'settings.sso_changed',
        targetId: null,
        detail: JSON.stringify(settings),
        at: now,
      },
    ]);
  });

  it('読んでから書くまでの間に同じ内容が保存されたら、保存済みにする', async () => {
    const { deps, state, audits } = setup();
    const { update } = deps.settingGroups;
    deps.settingGroups.update = async (...args) => {
      state.stored = stored;
      return update(...args);
    };
    expect(await updateSsoSettings(deps, admin, settings, 'himitsu', none)).toMatchObject({
      kind: 'saved',
    });
    expect(audits).toEqual([]);
  });

  it('シークレットを省けば保存したものを使う。初めてか、ID プロバイダーかクライアント ID を変えるときは省けない', async () => {
    expect(await updateSsoSettings(setup().deps, admin, settings, undefined, none)).toEqual({
      kind: 'secret_required',
    });
    for (const changes of [{ issuer: 'https://evil.example.com' }, { clientId: 'other' }]) {
      const { deps, state } = setup(stored);
      const next = { ...settings, ...changes };
      expect(await updateSsoSettings(deps, admin, next, undefined, settings)).toEqual({
        kind: 'secret_required',
      });
      expect(await checkSso(deps, admin, { settings: next, clientSecret: undefined })).toEqual({
        kind: 'secret_required',
      });
      expect(state.stored).toEqual(stored);
    }
    const { deps, state } = setup(stored);
    const next = { ...settings, trustEmail: false };
    expect((await updateSsoSettings(deps, admin, next, undefined, settings)).kind).toBe('saved');
    expect(state.stored).toEqual({ ...stored, trustEmail: false });
  });

  it('見ていた設定と違えば何も変えない。もう送った内容になっていれば、監査ログに残さず保存済みにする', async () => {
    const { deps, state, audits } = setup(stored);
    const view = { settings, hasSecret: true, managedByEnv: false };
    const next = { ...settings, issuer: 'https://b.example.com' };
    expect(await updateSsoSettings(deps, admin, next, 'x', none)).toEqual({
      kind: 'changed',
      current: view,
    });
    expect(await updateSsoSettings(deps, admin, settings, 'himitsu', none)).toEqual({
      kind: 'saved',
      view,
    });
    expect(state.stored).toEqual(stored);
    expect(audits).toEqual([]);
  });

  it('同じ設定でもシークレットが違えば、見ていた設定が古いときは変えない', async () => {
    const { deps, state } = setup(stored);
    expect((await updateSsoSettings(deps, admin, settings, 'old', none)).kind).toBe('changed');
    expect(state.stored).toEqual(stored);
  });

  it('シークレットだけを変えられる', async () => {
    const { deps, state } = setup(stored);
    expect((await updateSsoSettings(deps, admin, settings, 'new', settings)).kind).toBe('saved');
    expect(state.stored).toEqual({ ...stored, sealedSecret: 'sealed:new' });
  });

  it('環境変数で決めていれば変えられない', async () => {
    const { deps } = setup(null, { env: { connection, trustEmail: true } });
    expect(await updateSsoSettings(deps, admin, none, undefined, settings)).toEqual({
      kind: 'managed_by_env',
    });
    expect(await getSsoSettings(deps, admin)).toEqual({
      settings,
      hasSecret: true,
      managedByEnv: true,
    });
  });

  it('SSO をやめるとシークレットも消す。メールを送れないか、変える本人がコードでログインできなければ断る', async () => {
    const blocked = setup(stored, { emailDomains: ['other.example'] });
    expect(await updateSsoSettings(blocked.deps, admin, none, undefined, settings)).toEqual({
      kind: 'own_login_blocked',
    });
    const unsent = setup(stored, { emailDomains: ['example.com'], host: '' });
    expect(await updateSsoSettings(unsent.deps, admin, none, undefined, settings)).toEqual({
      kind: 'mail_required',
    });
    expect(unsent.state.stored).toEqual(stored);
    const { deps, state } = setup(stored, { emailDomains: ['example.com'] });
    expect((await updateSsoSettings(deps, admin, none, undefined, settings)).kind).toBe('saved');
    expect(state.stored).toEqual({ ...none, sealedSecret: null });
    expect(await usesSso(deps)).toBe(false);
  });
});

describe('checkSso', () => {
  it('打った内容か、いま効いている設定でつないでみて、だめならわけを返す', async () => {
    const { deps } = setup(stored);
    const draft = { ...settings, issuer: 'https://b.example.com' };
    expect(await checkSso(deps, admin, { settings: draft, clientSecret: 'x' })).toEqual({
      kind: 'done',
      failure: null,
    });
    expect(await checkSso(deps, admin, null)).toEqual({ kind: 'done', failure: null });
    expect(deps.ssoServer.checked).toEqual([
      { issuer: draft.issuer, clientId: 'knowledge', clientSecret: 'x' },
      connection,
    ]);
    deps.ssoServer.connector.check = async () => {
      throw new SsoConnectionError('issuer_mismatch', '違う', 'https://actual.example.com');
    };
    expect(await checkSso(deps, admin, null)).toEqual({
      kind: 'done',
      failure: { reason: 'issuer_mismatch', actualIssuer: 'https://actual.example.com' },
    });
  });

  it('暗号化の鍵が変わって保存したシークレットを読めなければ、内容を打っても打たなくても secret_required', async () => {
    const { deps } = setup({ ...stored, sealedSecret: '別の鍵の暗号文' });
    for (const draft of [null, { settings, clientSecret: undefined }]) {
      expect(await checkSso(deps, admin, draft)).toEqual({ kind: 'secret_required' });
    }
    expect(deps.ssoServer.checked).toEqual([]);
  });

  it('管理者だけが使え、設定していなければ、していないと返す', async () => {
    expect(await checkSso(setup(stored).deps, member, null)).toEqual({ kind: 'forbidden' });
    expect(await checkSso(setup().deps, admin, null)).toEqual({ kind: 'not_configured' });
    expect(
      await checkSso(setup(stored).deps, admin, { settings: none, clientSecret: undefined }),
    ).toEqual({ kind: 'not_configured' });
  });
});
