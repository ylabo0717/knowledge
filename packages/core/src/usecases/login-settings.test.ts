import { describe, expect, it } from 'vitest';
import type { Viewer } from '../domain/note.js';
import type { LoginSettings, UserRepository } from '../ports/index.js';
import {
  admitsCodeLogin,
  anyoneCanLogin,
  getLoginSettings,
  type LoginEnv,
  loginSettings,
  updateLoginSettings,
  usesCodeLogin,
} from './login-settings.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { memorySsoServer } from './memory-sso-server.js';

const now = new Date('2026-12-25T10:00:00+09:00');
const admin: Viewer = { kind: 'session', userId: 'u-1', role: 'admin' };

const sso = {
  connection: { issuer: 'https://idp.example.com', clientId: 'id', clientSecret: 'secret' },
  trustEmail: false,
};

/** 保存した設定を 1 つ持つ。管理者のアドレスは boss@example.com */
function setup(
  initial: LoginSettings | null = null,
  options: { loginEnv?: LoginEnv; adminEmails?: string[]; sso?: boolean } = {},
) {
  const { settingGroups, state, audits } = memorySettingGroup('login', initial);
  const deps = {
    settingGroups,
    loginEnv: options.loginEnv ?? {},
    adminEmails: new Set(options.adminEmails),
    ssoServer: memorySsoServer(options.sso ? sso : null),
    users: { findById: async () => ({ email: 'boss@example.com' }) } as unknown as UserRepository,
    clock: { now: () => now },
  };
  return { deps, state, audits };
}

const settings = (
  emailDomains: string[],
  requireApproval = false,
  emailGuide = '',
): LoginSettings => ({
  emailDomains,
  requireApproval,
  emailGuide,
});

describe('loginSettings', () => {
  it('環境変数、管理画面、初期値の順に優先する', async () => {
    expect(await loginSettings(setup().deps)).toEqual(settings([]));
    const stored = settings(['a.example'], true);
    expect(await loginSettings(setup(stored).deps)).toEqual(stored);
    const { deps } = setup(stored, { loginEnv: { emailDomains: ['env.example'] } });
    expect(await loginSettings(deps)).toEqual(settings(['env.example'], true));
  });
});

it('ドメイン・SSO・ADMIN_EMAILS のどれかがあれば、ログインできる人がいる', () => {
  const nobody = { adminEmails: new Set<string>() };
  expect(anyoneCanLogin(settings([]), nobody, false)).toBe(false);
  expect(anyoneCanLogin(settings(['example.com']), nobody, false)).toBe(true);
  expect(anyoneCanLogin(settings([]), nobody, true)).toBe(true);
  expect(anyoneCanLogin(settings([]), { adminEmails: new Set(['a@b.example']) }, false)).toBe(true);
});

describe('admitsCodeLogin', () => {
  const adminEmails = new Set(['boss@other.example']);

  it('許したドメインの人と、ADMIN_EMAILS の人だけを受け付ける。下位のドメインは受け付けない', () => {
    const admits = (email: string) =>
      admitsCodeLogin(settings(['example.com']), { adminEmails }, email, false);
    expect(admits('alice@example.com')).toBe(true);
    expect(admits('boss@other.example')).toBe(true);
    expect(admits('staff@other.example')).toBe(false);
    expect(admits('alice@sub.example.com')).toBe(false);
    expect(admits('a@evil.example,x@example.com')).toBe(false);
  });

  it('ドメインを決めていないとき、SSO がなければ ADMIN_EMAILS の人だけを受け付け、SSO があればだれも受け付けない', () => {
    const none = settings([]);
    expect(usesCodeLogin(none, false)).toBe(true);
    expect(admitsCodeLogin(none, { adminEmails }, 'boss@other.example', false)).toBe(true);
    expect(admitsCodeLogin(none, { adminEmails }, 'alice@example.com', false)).toBe(false);
    expect(usesCodeLogin(none, true)).toBe(false);
    expect(admitsCodeLogin(none, { adminEmails }, 'boss@other.example', true)).toBe(false);
  });
});

describe('updateLoginSettings', () => {
  it('管理者だけが変えられ、変えたあとの設定を監査ログに残す', async () => {
    const { deps, state, audits } = setup();
    const next = settings(['example.com'], true);
    const member: Viewer = { ...admin, role: 'member' };
    expect(await updateLoginSettings(deps, member, next, settings([]))).toEqual({
      kind: 'forbidden',
    });
    expect(await getLoginSettings(deps, member)).toBe('forbidden');
    expect(await updateLoginSettings(deps, admin, next, settings([]))).toEqual({
      kind: 'saved',
      view: { settings: next, managedByEnv: [] },
    });
    expect(state.stored).toEqual(next);
    expect(audits).toEqual([
      {
        actorId: 'u-1',
        action: 'settings.login_changed',
        targetId: null,
        detail: JSON.stringify(next),
        at: now,
      },
    ]);
  });

  it('見ていた設定と違えば何も変えない。もう送った内容になっていれば、監査ログに残さず保存済みにする', async () => {
    const current = settings(['example.com']);
    const { deps, state, audits } = setup(current);
    const next = settings(['example.com', 'b.example']);
    const view = { settings: current, managedByEnv: [] };
    expect(await updateLoginSettings(deps, admin, next, settings([]))).toEqual({
      kind: 'changed',
      current: view,
    });
    expect(await updateLoginSettings(deps, admin, current, settings([]))).toEqual({
      kind: 'saved',
      view,
    });
    expect(state.stored).toEqual(current);
    expect(audits).toEqual([]);
  });

  it('断るときの案内は、環境変数でほかを決めていても変えられ、先に変えられていれば断る', async () => {
    const loginEnv = { emailDomains: ['example.com'], requireApproval: false };
    const { deps, state } = setup(null, { loginEnv });
    const before = settings(['example.com']);
    const next = { ...before, emailGuide: '使えるアドレスは @example.com です' };
    expect(await updateLoginSettings(deps, admin, next, before)).toEqual({
      kind: 'saved',
      view: { settings: next, managedByEnv: ['emailDomains', 'requireApproval'] },
    });
    expect(state.stored).toEqual({ ...settings([]), emailGuide: next.emailGuide });
    const late = { ...before, emailGuide: '別の案内' };
    expect(await updateLoginSettings(deps, admin, late, before)).toMatchObject({
      kind: 'changed',
      current: { settings: next },
    });
  });

  it('読んでから書くまでの間にほかの管理者が変えたら、その設定を返す', async () => {
    const { deps, state } = setup(settings(['example.com']));
    const others = settings(['example.com', 'others.example']);
    const update = deps.settingGroups.update;
    deps.settingGroups.update = async (...args) => {
      state.stored = others;
      return update(...args);
    };
    const next = settings(['example.com'], true);
    expect(await updateLoginSettings(deps, admin, next, settings(['example.com']))).toEqual({
      kind: 'changed',
      current: { settings: others, managedByEnv: [] },
    });
  });

  it('読んでから書くまでの間に同じ内容が保存されたら、監査ログに重ねて残さず保存済みにする', async () => {
    const { deps, state, audits } = setup(settings(['example.com']));
    const next = settings(['example.com'], true);
    const update = deps.settingGroups.update;
    deps.settingGroups.update = async (...args) => {
      state.stored = next;
      return update(...args);
    };
    expect(await updateLoginSettings(deps, admin, next, settings(['example.com']))).toEqual({
      kind: 'saved',
      view: { settings: next, managedByEnv: [] },
    });
    expect(audits).toEqual([]);
  });

  it('環境変数で決めた項目は変えられない。ほかの項目を変えても、前に画面で決めた値を残す', async () => {
    const { deps, state } = setup(settings(['old.example']), {
      loginEnv: { emailDomains: ['env.example'] },
    });
    const base = settings(['env.example']);
    expect(await updateLoginSettings(deps, admin, settings(['b.example']), base)).toEqual({
      kind: 'managed_by_env',
    });
    const next = settings(['env.example'], true);
    expect(await updateLoginSettings(deps, admin, next, base)).toEqual({
      kind: 'saved',
      view: { settings: next, managedByEnv: ['emailDomains'] },
    });
    expect(state.stored).toEqual(settings(['old.example'], true));
  });

  it('変える本人が次からログインできなくなるドメインの変更は断る。ADMIN_EMAILS か SSO で入れるなら断らない', async () => {
    const base = settings(['example.com']);
    for (const next of [settings([]), settings(['b.example'])]) {
      expect(await updateLoginSettings(setup(base).deps, admin, next, base)).toEqual({
        kind: 'own_login_blocked',
      });
      for (const options of [{ adminEmails: ['boss@example.com'] }, { sso: true }]) {
        const result = await updateLoginSettings(setup(base, options).deps, admin, next, base);
        expect(result.kind).toBe('saved');
      }
    }
  });
});
