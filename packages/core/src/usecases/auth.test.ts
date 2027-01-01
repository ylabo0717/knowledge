import { describe, expect, it } from 'vitest';
import type { AuditEntry } from '../domain/audit.js';
import { MailNotConfiguredError } from '../domain/mail-server.js';
import type { MailTemplates } from '../domain/mail-template.js';
import {
  LOGIN_CODE_CHECK_LIMIT,
  LOGIN_CODE_CHECK_WINDOW_MS,
  LOGIN_CODE_LIFETIME_MS,
  LOGIN_CODE_SEND_LIMIT,
  LOGIN_CODE_SEND_WINDOW_MS,
  type LoginSession,
} from '../domain/session.js';
import {
  type LoginAttemptRepository,
  type LoginCodeRepository,
  type Mail,
  type SessionRepository,
  type SettingGroupRepository,
  type SignInOptions,
  type SsoAccount,
  type SsoIdentity,
  SsoLinkUnconfirmedError,
  type User,
} from '../ports/index.js';
import {
  authenticateSession,
  hasRecentLogin,
  issueLoginLink,
  login,
  loginWithLink,
  loginWithSso,
  requestLoginCode,
} from './auth.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { memorySsoServer } from './memory-sso-server.js';

const now = new Date('2026-12-15T10:00:00+09:00');
const DAY_MS = 24 * 60 * 60 * 1000;

/** 試行の回数をメモリーに数える。窓が終わっていれば now から新しい窓を始める */
function memoryLoginAttempts() {
  const windows = new Map<string, { count: number; expiresAt: Date }>();
  const repository: LoginAttemptRepository = {
    hit: async (key, at, expiresAt) => {
      const current = windows.get(key);
      const next =
        current === undefined || current.expiresAt <= at
          ? { count: 1, expiresAt }
          : { count: current.count + 1, expiresAt: current.expiresAt };
      windows.set(key, next);
      return next;
    },
    undo: async (key, expiresAt) => {
      const current = windows.get(key);
      if (current?.expiresAt.getTime() === expiresAt.getTime()) {
        windows.set(key, { ...current, count: current.count - 1 });
      }
    },
    clear: async (key) => {
      windows.delete(key);
    },
    deleteExpired: async () => 0,
  };
  return { repository, windows };
}

/** アドレスごとに最新のコードだけを持つ。コードは 100001 から順に、秘密の値は c-1 から順に作る */
function memoryLoginCodes() {
  const codes = new Map<
    string,
    { email: string; code: string; expiresAt: Date; sso: SsoIdentity | null }
  >();
  const links = new Map<string, { email: string; expiresAt: Date }>();
  let issued = 0;
  const repository: LoginCodeRepository = {
    issue: async (email, expiresAt, sso) => {
      issued += 1;
      for (const [challenge, c] of codes) if (c.email === email) codes.delete(challenge);
      const challenge = `c-${issued}`;
      const code = String(100000 + issued);
      codes.set(challenge, { email, code, expiresAt, sso: sso ?? null });
      return { challenge, code };
    },
    find: async (challenge, at) => {
      const c = codes.get(challenge);
      return c !== undefined && at < c.expiresAt ? { email: c.email, sso: c.sso } : null;
    },
    consume: async (challenge, code, at) => {
      const c = codes.get(challenge);
      if (c === undefined || at >= c.expiresAt || c.code !== code) return null;
      codes.delete(challenge);
      return c.email;
    },
    issueLink: async (email, expiresAt) => {
      links.set(`link-${email}`, { email, expiresAt });
      return `link-${email}`;
    },
    findLink: async (token, at) => {
      const link = links.get(token);
      return link !== undefined && at < link.expiresAt ? link.email : null;
    },
    consumeLink: async (token, at) => {
      const link = links.get(token);
      if (link === undefined || at >= link.expiresAt) return null;
      links.delete(token);
      return link.email;
    },
    deleteExpired: async () => 0,
  };
  return { repository, codes };
}

/** 許可するドメインを example.com にした、メモリーのユーザー・コード・セッション・試行の回数・メール */
function setup(
  account: Partial<User> = {},
  adminEmails: ReadonlySet<string> = new Set(),
  requireApproval = false,
  /** 管理画面で変えたメールの文面 */
  mailTemplates: MailTemplates | null = null,
) {
  const audits: AuditEntry[] = [];
  const signedIn: { email: string; at: Date }[] = [];
  const created: Parameters<SessionRepository['create']>[0][] = [];
  const sessions = new Map<string, LoginSession>();
  const sent: Mail[] = [];
  const attempts = memoryLoginAttempts();
  const loginCodes = memoryLoginCodes();
  let clockNow = now;
  /** 一度でもログインしたか。account を渡したら、もういるユーザーとして始める */
  let exists = Object.keys(account).length > 0;
  /** user に紐付いた SSO の ID */
  let linked: SsoIdentity | null = null;
  let user: User = {
    id: 'u-1',
    handle: 'alice',
    displayName: 'alice',
    email: 'alice@example.com',
    role: 'member',
    disabled: false,
    pending: false,
    editorMode: null,
    locale: null,
    notificationMails: {
      published: 'all',
      shared: true,
      invited: true,
      comment: true,
      reply: true,
      mention: true,
      like: true,
      link: true,
      weekly: true,
    },
    avatarId: null,
    profileConfirmed: true,
    siteGuideSeen: true,
    introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
    pickedNoteIds: [],
    ...account,
  };
  const deps = {
    auditLogs: { add: async (entry: AuditEntry) => void audits.push(entry) },
    users: {
      signIn: async (email: string, at: Date, options?: SignInOptions) => {
        const { sso, linkConfirmedAt } = options ?? {};
        if (exists && sso && sso.subject !== linked?.subject && linkConfirmedAt === undefined) {
          throw new SsoLinkUnconfirmedError();
        }
        signedIn.push({ email, at });
        if (!exists) {
          user = {
            ...user,
            email,
            displayName: options?.displayName ?? user.displayName,
            pending: options?.pending ?? false,
            role: options?.admin ? 'admin' : 'member',
          };
        }
        exists = true;
        if (options?.sso) linked = options.sso;
        return user;
      },
      accessGeneration: async () => 0,
      findBySsoIdentity: async ({ issuer, subject }: SsoIdentity) =>
        linked?.issuer === issuer && linked.subject === subject ? user : null,
      findByEmail: async (email: string) => (exists && email === user.email ? user : null),
      hasDisabledIn: async (mailbox: string) => exists && user.disabled && user.email === mailbox,
      startedAt: async () => new Date(0),
      findById: async () => user,
      findByHandle: async () => user,
      findActiveByHandles: async () => [],
      findByHandles: async () => [],
      searchActive: async () => [],
      updateProfile: async () => user,
      setAvatar: async () => false,
      usesStorageKey: async () => false,
      setRole: async (_id: string, role: User['role'], audit: AuditEntry) => {
        audits.push(audit);
        user = { ...user, role };
        return user;
      },
      approve: async (_id: string, audit: AuditEntry) => {
        if (!user.pending) return user;
        audits.push(audit);
        user = { ...user, pending: false };
        return user;
      },
      reject: async () => user,
      setDisabled: async () => user,
      revokeAccess: async () => user,
      listActiveMailChoices: async () => [],
      activeAdminContacts: async () => [
        { email: 'boss@example.com', locale: null },
        { email: 'chief@example.com', locale: 'en' as const },
      ],
      list: async () => [],
    },
    loginCodes: loginCodes.repository,
    sessions: {
      create: async (s: Parameters<SessionRepository['create']>[0]): Promise<string | null> => {
        created.push(s);
        const secret = `secret-${created.length}`;
        sessions.set(secret, {
          id: `s-${created.length}`,
          user: { id: s.userId, role: user.role, disabled: user.disabled },
          expiresAt: s.expiresAt,
          confirmedAt: s.confirmedAt,
        });
        return secret;
      },
      findBySecret: async (secret: string) => sessions.get(secret) ?? null,
      deleteBySecret: async (secret: string) => {
        sessions.delete(secret);
      },
      deleteExpired: async () => 0,
    },
    loginAttempts: attempts.repository,
    mailer: {
      send: async (mail: Mail) => {
        sent.push(mail);
      },
    },
    clock: { now: () => clockNow },
    settingGroups: {
      get: async (name: string) => (name === 'mailTemplates' ? mailTemplates : null),
      update: async () => false,
    } as SettingGroupRepository,
    loginEnv: { emailDomains: ['example.com'], requireApproval },
    ssoServer: memorySsoServer(),
    adminEmails,
  };
  const setNow = (at: Date) => {
    clockNow = at;
  };
  /** コードを頼み、ログインに渡す秘密の値と、メールに書かれたコードを返す */
  const codeFor = async (email: string): Promise<[string, string]> => {
    const result = await requestLoginCode(deps, email);
    if (result.kind !== 'sent') throw new Error(`コードを送れなかった: ${result.kind}`);
    const code = /コードは (\d{6}) です/.exec(sent.at(-1)?.text ?? '')?.[1];
    return [result.challenge, code ?? 'メールなし'];
  };
  return {
    deps,
    signedIn,
    created,
    sessions,
    sent,
    attempts: attempts.windows,
    codes: loginCodes.codes,
    setNow,
    audits,
    codeFor,
  };
}

describe('requestLoginCode', () => {
  it('まとめたアドレスで 10 分のコードを作り、本文にコードを書いたメールを送る', async () => {
    const { deps, sent, codes } = setup();
    expect(await requestLoginCode(deps, ' Alice@Example.COM ')).toEqual({
      kind: 'sent',
      challenge: 'c-1',
      expiresAt: new Date(now.getTime() + LOGIN_CODE_LIFETIME_MS),
    });
    expect(codes.get('c-1')?.email).toBe('alice@example.com');
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('alice@example.com');
    expect(sent[0]?.subject).not.toContain('100001');
    expect(sent[0]?.text).toContain('ログインコードは 100001 です。');
    expect(sent[0]?.text).toContain(`${LOGIN_CODE_LIFETIME_MS / 60_000} 分間有効です`);
  });

  it('本人が選んだ言語で書き、選んでいなければコードを頼んだ画面の言語、それもなければ日本語で書く', async () => {
    const subjectOf = async (account: Partial<User>, locale?: 'ja' | 'en') => {
      const { deps, sent } = setup(account);
      await requestLoginCode(deps, 'alice@example.com', locale);
      return sent[0]?.subject;
    };
    expect(await subjectOf({}, 'en')).toBe('[Knowledge] Login code');
    expect(await subjectOf({ locale: 'ja' }, 'en')).toBe('[Knowledge] ログインコード');
    expect(await subjectOf({ locale: 'en' }, 'ja')).toBe('[Knowledge] Login code');
    expect(await subjectOf({ locale: null })).toBe('[Knowledge] ログインコード');
  });

  it('英語のメールにもコードと有効な時間を書き、無効な人にはコードを書かない', async () => {
    const { deps, sent } = setup();
    await requestLoginCode(deps, 'alice@example.com', 'en');
    expect(sent[0]?.text).toContain('Your login code is 100001.');
    expect(sent[0]?.text).toContain(`valid for ${LOGIN_CODE_LIFETIME_MS / 60_000} minutes`);
    const disabled = setup({ disabled: true, locale: 'en' });
    await requestLoginCode(disabled.deps, 'alice@example.com');
    expect(disabled.sent[0]?.subject).toBe('[Knowledge] Login code');
    expect(disabled.sent[0]?.text).toContain('disabled');
    expect(disabled.sent[0]?.text).not.toContain('100001');
  });

  it('管理画面で文面を変えていれば、コードのメールも無効な人へのメールもその文面で送る', async () => {
    const templates: MailTemplates = {
      login_code: { ja: { subject: '変えた件名', text: '番号は {{code}}' } },
      login_disabled: { ja: { subject: '使えません', text: '窓口に連絡してください' } },
    };
    const mailTo = async (account: Partial<User>) => {
      const { deps, sent } = setup(account, new Set(), false, templates);
      await requestLoginCode(deps, 'alice@example.com');
      return sent;
    };
    expect(await mailTo({})).toMatchObject([{ subject: '変えた件名', text: '番号は 100001\n' }]);
    expect(await mailTo({ disabled: true })).toMatchObject([
      { subject: '使えません', text: '窓口に連絡してください\n' },
    ]);
  });

  it('許可したドメインでなければ、コードを作らずに domain_not_allowed（下位のドメインも違うものとみなす）', async () => {
    const { deps, sent, codes } = setup();
    for (const email of [
      'alice@example.org',
      'alice@sub.example.com',
      'alice',
      'alice@',
      'attacker@evil.example,x@example.com',
      'attacker@evil.example;x@example.com',
    ]) {
      expect(await requestLoginCode(deps, email)).toEqual({
        kind: 'domain_not_allowed',
        guide: '',
      });
    }
    expect(codes.size).toBe(0);
    expect(sent).toEqual([]);
  });

  it('無効のユーザーのアドレスには、コードの代わりに無効だと知らせるメールを送り、同じ結果を返す', async () => {
    const { deps, sent } = setup({ disabled: true });
    expect(await requestLoginCode(deps, 'alice@example.com')).toMatchObject({ kind: 'sent' });
    expect(sent).toHaveLength(1);
    expect(sent[0]?.to).toBe('alice@example.com');
    expect(sent[0]?.subject).toBe('[Knowledge] ログインコード');
    expect(sent[0]?.text).toContain('無効');
    expect(sent[0]?.text).not.toContain('100001');
  });

  it('同じアドレスに送るのは窓の間に上限まで。超えたら送らずに、最初の送信から窓が終わる時刻を返す', async () => {
    const { deps, sent, setNow } = setup();
    for (let i = 0; i < LOGIN_CODE_SEND_LIMIT; i++) {
      expect(await requestLoginCode(deps, 'alice@example.com')).toMatchObject({ kind: 'sent' });
    }
    const end = new Date(now.getTime() + LOGIN_CODE_SEND_WINDOW_MS);
    expect(await requestLoginCode(deps, 'ALICE@example.com')).toEqual({
      kind: 'throttled',
      retryAt: end,
    });
    expect(sent).toHaveLength(LOGIN_CODE_SEND_LIMIT);
    expect(await requestLoginCode(deps, 'bob@example.com')).toMatchObject({ kind: 'sent' });
    setNow(end);
    expect(await requestLoginCode(deps, 'alice@example.com')).toMatchObject({ kind: 'sent' });
  });

  it('+ から後ろだけが違うアドレスは、同じ受信箱に届くので、送る回数をまとめて数える', async () => {
    const { deps, sent } = setup();
    for (let i = 0; i < LOGIN_CODE_SEND_LIMIT; i++) {
      expect(await requestLoginCode(deps, `alice+${i}@example.com`)).toMatchObject({
        kind: 'sent',
      });
    }
    expect(sent[1]?.to).toBe('alice+1@example.com');
    for (const email of ['alice+x+y@example.com', 'alice@example.com']) {
      expect(await requestLoginCode(deps, email)).toMatchObject({ kind: 'throttled' });
    }
    expect(await requestLoginCode(deps, 'bob+1@example.com')).toMatchObject({ kind: 'sent' });
  });

  it('メールを送れなかった分は数えない。送れるようになれば、続けて上限まで送れる', async () => {
    const { deps, sent } = setup();
    const send = deps.mailer.send;
    deps.mailer.send = async () => {
      throw new Error('メールサーバーが止まっている');
    };
    for (let i = 0; i <= LOGIN_CODE_SEND_LIMIT; i++) {
      await expect(requestLoginCode(deps, 'alice@example.com')).rejects.toThrow('止まっている');
    }
    deps.mailer.send = send;
    for (let i = 0; i < LOGIN_CODE_SEND_LIMIT; i++) {
      expect(await requestLoginCode(deps, 'alice@example.com')).toMatchObject({ kind: 'sent' });
    }
    expect(await requestLoginCode(deps, 'alice@example.com')).toMatchObject({ kind: 'throttled' });
    expect(sent).toHaveLength(LOGIN_CODE_SEND_LIMIT);
  });

  it('送っている間に頼まれて断った分も数えない。同時に送るのは上限まで', async () => {
    const { deps } = setup();
    const send = deps.mailer.send;
    const failures: (() => void)[] = [];
    const sendingAll = new Promise<void>((resolve) => {
      deps.mailer.send = () =>
        new Promise((_, reject) => {
          failures.push(() => reject(new Error('メールサーバーが止まっている')));
          if (failures.length === LOGIN_CODE_SEND_LIMIT) resolve();
        });
    });
    const requests = Array.from({ length: LOGIN_CODE_SEND_LIMIT * 2 }, () =>
      requestLoginCode(deps, 'alice@example.com').then(
        (result) => result.kind,
        () => 'failed',
      ),
    );
    await sendingAll;
    for (const fail of failures) fail();
    const kinds = await Promise.all(requests);
    expect(kinds.filter((kind) => kind === 'failed')).toHaveLength(LOGIN_CODE_SEND_LIMIT);
    expect(kinds.filter((kind) => kind === 'throttled')).toHaveLength(LOGIN_CODE_SEND_LIMIT);

    deps.mailer.send = send;
    for (let i = 0; i < LOGIN_CODE_SEND_LIMIT; i++) {
      expect(await requestLoginCode(deps, 'alice@example.com')).toMatchObject({ kind: 'sent' });
    }
  });
});

describe('login', () => {
  it('コードが合えば、アドレスのユーザーで 30 日のセッションを作る', async () => {
    const { deps, signedIn, created, codeFor } = setup();
    const result = await login(deps, ...(await codeFor('alice@example.com')));
    const expiresAt = new Date(now.getTime() + 30 * DAY_MS);
    expect(result).toEqual({
      kind: 'ok',
      secret: 'secret-1',
      expiresAt,
      user: expect.objectContaining({ id: 'u-1', handle: 'alice' }),
    });
    expect(signedIn).toEqual([{ email: 'alice@example.com', at: now }]);
    expect(created).toEqual([
      { userId: 'u-1', createdAt: now, expiresAt, confirmedAt: now, accessGeneration: 0 },
    ]);
  });

  it('コードは 1 回しか使えない', async () => {
    const { deps, codeFor } = setup();
    const [challenge, code] = await codeFor('alice@example.com');
    expect(await login(deps, challenge, code)).toMatchObject({ kind: 'ok' });
    expect(await login(deps, challenge, code)).toEqual({ kind: 'failed' });
  });

  it('許すドメインがなく、管理画面で SSO を使うことにしたら、コードを送らず、前に送ったコードでも入れない', async () => {
    const { deps, sent, created, codeFor } = setup({}, new Set(['alice@example.com']));
    const loginEnv = { ...deps.loginEnv, emailDomains: [] };
    const before = { ...deps, loginEnv };
    expect((await requestLoginCode(before, 'alice@example.com')).kind).toBe('sent');
    // 頼み直すと前のコードは消えるので、最後に頼んだコードで確かめる
    const [challenge, code] = await codeFor('alice@example.com');
    sent.length = 0;
    const after = {
      ...before,
      settingGroups: memorySettingGroup('sso', {
        issuer: 'https://idp.example.com',
        clientId: 'knowledge',
        trustEmail: false,
        sealedSecret: null,
      }).settingGroups,
    };
    expect(await requestLoginCode(after, 'alice@example.com')).toEqual({
      kind: 'domain_not_allowed',
      guide: '',
    });
    expect(sent).toEqual([]);
    expect(await login(after, challenge, code)).toEqual({ kind: 'failed' });
    expect(created).toEqual([]);
  });

  it('コードを頼んだあとにドメインを外されたら、ユーザーもセッションも作らずに failed', async () => {
    const { deps, codeFor, signedIn } = setup();
    const code = await codeFor('alice@example.com');
    const changed = { ...deps, loginEnv: { ...deps.loginEnv, emailDomains: ['other.example'] } };
    expect(await login(changed, ...code)).toEqual({ kind: 'failed' });
    expect(signedIn).toEqual([]);
  });

  it('違うコード、ほかのブラウザーの秘密の値、新しく頼み直す前のコードでは、ユーザーもセッションも作らずに failed', async () => {
    const { deps, signedIn, created, codeFor } = setup();
    const [challenge, code] = await codeFor('alice@example.com');
    expect(await login(deps, challenge, '000000')).toEqual({ kind: 'failed' });
    expect(await login(deps, 'c-other', code)).toEqual({ kind: 'failed' });
    await codeFor('alice@example.com');
    expect(await login(deps, challenge, code)).toEqual({ kind: 'failed' });
    expect(signedIn).toEqual([]);
    expect(created).toEqual([]);
  });

  it('コードは期限ちょうどから使えない', async () => {
    const { deps, setNow, codeFor } = setup();
    const [challenge, code] = await codeFor('alice@example.com');
    setNow(new Date(now.getTime() + LOGIN_CODE_LIFETIME_MS));
    expect(await login(deps, challenge, code)).toEqual({ kind: 'failed' });
  });

  it('アドレスが ADMIN_EMAILS にある人は、初めてのログインで管理者にしてからセッションを作る', async () => {
    const { deps, sessions, audits, codeFor } = setup({}, new Set(['alice@example.com']));
    const result = await login(deps, ...(await codeFor('Alice@example.com')));
    expect(result).toMatchObject({ kind: 'ok', user: { role: 'admin' } });
    expect(sessions.get('secret-1')?.user.role).toBe('admin');
    // 作るときの監査ログは signIn が書く。もう管理者なら書き直さない
    await login(deps, ...(await codeFor('alice@example.com')));
    expect(audits).toEqual([]);
  });

  it('管理画面で一般に変えた人は、ADMIN_EMAILS にあっても、ほかに有効な管理者がいれば管理者に戻さない', async () => {
    const { deps, audits, codeFor } = setup({ role: 'member' }, new Set(['alice@example.com']));
    const [challenge, code] = await codeFor('alice@example.com');
    expect(await login(deps, challenge, code)).toMatchObject({
      kind: 'ok',
      user: { role: 'member' },
    });
    expect(audits).toEqual([]);
  });

  it('有効な管理者が 1 人もいなければ、前からいる ADMIN_EMAILS の人を管理者にする', async () => {
    const { deps, audits, codeFor } = setup({ role: 'member' }, new Set(['alice@example.com']));
    deps.users.activeAdminContacts = async () => [];
    expect(await login(deps, ...(await codeFor('alice@example.com')))).toMatchObject({
      user: { role: 'admin' },
    });
    expect(audits).toMatchObject([{ actorId: null, action: 'user.role_changed', detail: 'admin' }]);
  });

  it('ADMIN_EMAILS にない人の役割は変えない', async () => {
    const { deps, audits, codeFor } = setup({}, new Set(['bob@example.com']));
    expect(await login(deps, ...(await codeFor('alice@example.com')))).toMatchObject({
      user: { role: 'member' },
    });
    expect(audits).toEqual([]);
  });

  it('無効になったアカウントは、コードが合ってもセッションを作らずに failed', async () => {
    const { deps, created, codes } = setup({ disabled: true });
    const result = await requestLoginCode(deps, 'alice@example.com');
    const challenge = result.kind === 'sent' ? result.challenge : '';
    const code = codes.get(challenge)?.code ?? '';
    expect(await login(deps, challenge, code)).toEqual({ kind: 'failed' });
    expect(created).toEqual([]);
  });

  it('無効にした人と同じ受信箱の別名では、コードの代わりに無効だと知らせ、新しいユーザーを作らない', async () => {
    const { deps, signedIn, sent, codes } = setup({ disabled: true });
    const result = await requestLoginCode(deps, 'alice+new@example.com');
    expect(sent).toMatchObject([
      { to: 'alice+new@example.com', text: expect.stringContaining('無効') },
    ]);
    expect(sent[0]?.text).not.toContain('100001');
    const challenge = result.kind === 'sent' ? result.challenge : '';
    const code = codes.get(challenge)?.code ?? '';
    expect(await login(deps, challenge, code)).toEqual({ kind: 'failed' });
    expect(signedIn).toEqual([]);
  });
});

describe('初回の承認', () => {
  it('承認が要るとき、初めての人は承認待ちで作り、セッションを作らずに pending。有効な管理者それぞれにメールで知らせる', async () => {
    const { deps, created, sent, codeFor } = setup({}, new Set(), true);
    const [challenge, code] = await codeFor('alice@example.com');
    sent.length = 0;
    expect(await login(deps, challenge, code)).toEqual({ kind: 'pending' });
    expect(created).toEqual([]);
    expect(sent.map((m) => m.to)).toEqual(['boss@example.com', 'chief@example.com']);
    expect(sent[0]?.subject).toBe('[Knowledge] ログインの承認待ちの人がいます');
    expect(sent[0]?.text).toContain('alice@example.com');
    // 管理者ごとに、その人が選んだ言語で書く
    expect(sent[1]?.subject).toBe('[Knowledge] Someone is waiting for login approval');
    expect(sent[1]?.text).toContain('alice@example.com');
  });

  it('管理画面で文面を変えていれば、承認の依頼をその文面で送る', async () => {
    const { deps, sent, codeFor } = setup({}, new Set(), true, {
      approval_request: { ja: { subject: '承認してください', text: '{{email}} の確認' } },
    });
    const [challenge, code] = await codeFor('alice@example.com');
    sent.length = 0;
    await login(deps, challenge, code);
    expect(sent[0]).toMatchObject({
      subject: '承認してください',
      text: 'alice@example.com の確認\n',
    });
  });

  it('送れない管理者のアドレスがあっても、ほかの管理者に送れれば承認待ちで作る。だれにも送れなければ作らず、次の試行でまた知らせる', async () => {
    const { deps, sent, codeFor } = setup({}, new Set(), true);
    const send = deps.mailer.send;
    deps.mailer.send = async (mail: Mail) => {
      if (mail.to === 'boss@example.com') throw new Error('宛先を断られた');
      await send(mail);
    };
    const [challenge, code] = await codeFor('alice@example.com');
    sent.length = 0;
    expect(await login(deps, challenge, code)).toEqual({ kind: 'pending' });
    expect(sent.map((m) => m.to)).toEqual(['chief@example.com']);

    const other = setup({}, new Set(), true);
    const [c2, k2] = await other.codeFor('alice@example.com');
    other.deps.mailer.send = async () => {
      throw new Error('SMTP が落ちている');
    };
    await expect(login(other.deps, c2, k2)).rejects.toThrow('SMTP が落ちている');
    expect(other.signedIn).toEqual([]);
  });

  it('有効な管理者がいなければ、だれにも知らせずに承認待ちで作る（管理画面の一覧で承認できる）', async () => {
    const { deps, sent, codeFor } = setup({}, new Set(), true);
    deps.users.activeAdminContacts = async () => [];
    const [challenge, code] = await codeFor('alice@example.com');
    sent.length = 0;
    expect(await login(deps, challenge, code)).toEqual({ kind: 'pending' });
    expect(sent).toEqual([]);
  });

  it('メールのサーバーを設定していなければ、知らせずに承認待ちで作る', async () => {
    const { deps, signedIn, codeFor } = setup({}, new Set(), true);
    const [challenge, code] = await codeFor('alice@example.com');
    deps.mailer.send = async () => {
      throw new MailNotConfiguredError();
    };
    expect(await login(deps, challenge, code)).toEqual({ kind: 'pending' });
    expect(signedIn).toHaveLength(1);
  });

  it('承認待ちの人がもう一度ログインしても pending で、管理者には知らせ直さない', async () => {
    const { deps, sent, codeFor } = setup({}, new Set(), true);
    await login(deps, ...(await codeFor('alice@example.com')));
    const [challenge, code] = await codeFor('alice@example.com');
    sent.length = 0;
    expect(await login(deps, challenge, code)).toEqual({ kind: 'pending' });
    expect(sent).toEqual([]);
  });

  it('承認が要っても、ADMIN_EMAILS にある人は待たせない', async () => {
    const { deps, codeFor } = setup({}, new Set(['alice@example.com']), true);
    expect(await login(deps, ...(await codeFor('alice@example.com')))).toMatchObject({
      kind: 'ok',
      user: { role: 'admin', pending: false },
    });
  });

  it('承認が要らなければ、初めての人もそのままログインでき、管理者には知らせない', async () => {
    const { deps, sent, codeFor } = setup();
    const [challenge, code] = await codeFor('alice@example.com');
    sent.length = 0;
    expect(await login(deps, challenge, code)).toMatchObject({
      kind: 'ok',
      user: { pending: false },
    });
    expect(sent).toEqual([]);
  });

  it('承認が要らなくなったら、承認待ちの人は次のログインで承認し（操作した人は空）、セッションを作る', async () => {
    const { deps, audits, codeFor } = setup({ pending: true });
    expect(await login(deps, ...(await codeFor('alice@example.com')))).toMatchObject({
      kind: 'ok',
      user: { pending: false },
    });
    expect(audits).toEqual([
      { actorId: null, action: 'user.approved', targetId: 'u-1', detail: null, at: now },
    ]);
  });

  it('設定で承認する前に管理者が却下したら、failed で、セッションを作らない', async () => {
    const { deps, sessions, codeFor } = setup({ pending: true });
    const approve = deps.users.approve;
    deps.users.approve = async (id, audit) => ({ ...(await approve(id, audit)), disabled: true });
    expect(await login(deps, ...(await codeFor('alice@example.com')))).toEqual({
      kind: 'failed',
    });
    expect(sessions.size).toBe(0);
  });
});

describe('login の回数制限', () => {
  /** 同じアドレスで、回数の上限まで違うコードを試す。コードは途中で頼み直す */
  async function failUpToLimit(setupResult: ReturnType<typeof setup>, email = 'alice@example.com') {
    const { deps, codeFor } = setupResult;
    for (let i = 0; i < LOGIN_CODE_CHECK_LIMIT; i++) {
      if (i % 5 === 0) await codeFor(email);
      const challenge = [...setupResult.codes.entries()].find(([, c]) => c.email === email)?.[0];
      expect(await login(deps, challenge ?? '', '000000')).toEqual({ kind: 'failed' });
    }
  }

  it('上限を超えた照合は、コードを頼み直しても照合せずに断り、最初の照合から窓が終わる時刻を返す', async () => {
    const s = setup();
    await failUpToLimit(s);
    s.setNow(new Date(now.getTime() + LOGIN_CODE_SEND_WINDOW_MS));
    const [challenge, code] = await s.codeFor('alice@example.com');
    expect(await login(s.deps, challenge, code)).toEqual({
      kind: 'throttled',
      retryAt: new Date(now.getTime() + LOGIN_CODE_CHECK_WINDOW_MS),
    });
    // 断ったコードは消さないので、窓が終わればそのまま使える（コードの期限の中なら）
    expect(s.codes.has(challenge)).toBe(true);
    expect(s.created).toEqual([]);
  });

  it('いる人のログインを止めたときだけ、窓ごとに 1 回、監査ログに残す', async () => {
    const blocked = { action: 'user.login_blocked', actorId: null, targetId: 'u-1', detail: null };
    const s = setup({ role: 'member' });
    await failUpToLimit(s);
    expect(s.audits).toEqual([]);
    const later = new Date(now.getTime() + LOGIN_CODE_SEND_WINDOW_MS);
    s.setNow(later);
    const [challenge] = await s.codeFor('alice@example.com');
    for (let i = 0; i < 3; i++) await login(s.deps, challenge, '000000');
    expect(s.audits).toEqual([{ ...blocked, at: later }]);

    const unknown = setup();
    await failUpToLimit(unknown);
    unknown.setNow(later);
    await login(unknown.deps, (await unknown.codeFor('alice@example.com'))[0], '000000');
    expect(unknown.audits).toEqual([]);
  });

  it('ログインを止めたことを監査ログに書けなければ、回数に入れず、書けるようになった次の照合で残す', async () => {
    const s = setup({ role: 'member' });
    await failUpToLimit(s);
    s.setNow(new Date(now.getTime() + LOGIN_CODE_SEND_WINDOW_MS));
    const [challenge] = await s.codeFor('alice@example.com');
    const { auditLogs } = s.deps;
    s.deps.auditLogs = { add: () => Promise.reject(new Error('DB が止まっている')) };
    for (let i = 0; i < 2; i++) {
      await expect(login(s.deps, challenge, '000000')).rejects.toThrow('止まっている');
    }
    s.deps.auditLogs = auditLogs;
    for (let i = 0; i < 2; i++) {
      expect(await login(s.deps, challenge, '000000')).toMatchObject({ kind: 'throttled' });
    }
    expect(s.audits).toMatchObject([{ action: 'user.login_blocked', targetId: 'u-1' }]);
  });

  it('窓が終われば、また照合する', async () => {
    const s = setup();
    await failUpToLimit(s);
    s.setNow(new Date(now.getTime() + LOGIN_CODE_CHECK_WINDOW_MS));
    expect(await login(s.deps, ...(await s.codeFor('alice@example.com')))).toMatchObject({
      kind: 'ok',
    });
  });

  it('ログインできたら回数を消すので、打ち間違いのあとも上限まで試せる', async () => {
    const s = setup();
    const [challenge, code] = await s.codeFor('alice@example.com');
    for (let i = 0; i < LOGIN_CODE_CHECK_LIMIT - 1; i++) await login(s.deps, challenge, '000000');
    expect(await login(s.deps, challenge, code)).toMatchObject({ kind: 'ok' });
    expect(s.attempts.has('check:alice@example.com')).toBe(false);
    await failUpToLimit(s);
  });

  it('ほかの人の照合は数えない', async () => {
    const s = setup();
    await failUpToLimit(s, 'bob@example.com');
    expect(await login(s.deps, ...(await s.codeFor('alice@example.com')))).toMatchObject({
      kind: 'ok',
    });
  });

  it('秘密の値に合うコードがなければ、数えずに failed', async () => {
    const s = setup();
    for (let i = 0; i < LOGIN_CODE_CHECK_LIMIT + 1; i++) {
      expect(await login(s.deps, 'c-none', '000000')).toEqual({ kind: 'failed' });
    }
    expect(s.attempts.size).toBe(0);
  });
});

describe('loginWithSso', () => {
  const account: SsoAccount = {
    issuer: 'https://idp.example.com',
    subject: 's-1',
    email: 'Alice@Example.com',
    emailVerified: true,
    name: null,
    authenticatedAt: null,
  };
  const withTrust = (deps: ReturnType<typeof setup>['deps'], trustSsoEmail = false) => ({
    ...deps,
    trustSsoEmail,
  });

  it('途中で管理者が失効させていたら、アカウントが無効とは伝えず、ログインし直しを求める', async () => {
    const { deps } = setup();
    // 失効の回数が、ログインの前に読んだものから進んでいると、セッションは作られない
    const revoked = { ...deps, sessions: { ...deps.sessions, create: async () => null } };
    expect(await loginWithSso(withTrust(revoked), account)).toEqual({
      kind: 'unconfirmed',
    });
  });

  it('初めてなら、確かめてあるアドレスを小文字にした人で 7 日のセッションを作る', async () => {
    const { deps, created, signedIn } = setup();
    expect(await loginWithSso(withTrust(deps), account)).toMatchObject({
      kind: 'ok',
      expiresAt: new Date(now.getTime() + 7 * DAY_MS),
      user: { email: 'alice@example.com' },
    });
    expect(signedIn).toEqual([{ email: 'alice@example.com', at: now }]);
    expect(created).toHaveLength(1);
  });

  it.each([
    ['佐藤 美紀', '佐藤 美紀'],
    [null, 'alice'],
  ])('初めての人の氏名が %s なら、表示名は %s になる', async (name, displayName) => {
    const { deps } = setup();
    expect(await loginWithSso(withTrust(deps), { ...account, name })).toMatchObject({
      kind: 'ok',
      user: { displayName },
    });
  });

  it('コードのログインを許していないドメインの人も入れる（だれを入れるかは ID プロバイダーが決める）', async () => {
    const { deps } = setup();
    const result = await loginWithSso(withTrust(deps), { ...account, email: 'bob@other.example' });
    expect(result.kind).toBe('ok');
  });

  it('確かめてあるかを知らせないアドレスは、信用する設定のときだけ使う', async () => {
    const { deps, created } = setup();
    const unstated = { ...account, emailVerified: null };
    expect(await loginWithSso(withTrust(deps), unstated)).toEqual({ kind: 'email_unusable' });
    expect(created).toEqual([]);
    expect((await loginWithSso(withTrust(deps, true), unstated)).kind).toBe('ok');
  });

  it.each([
    ['ない', { email: null }],
    ['確かめていないと知らせた', { emailVerified: false }],
    ['宛先を分ける記号を含む', { email: 'a@evil.example,alice@example.com' }],
    ['まとめるとほかの人と同じになる全角を含む', { email: 'ａlice@example.com' }],
  ])('アドレスが%sなら、信用する設定でもユーザーを作らずに email_unusable', async (_, change) => {
    const { deps, signedIn } = setup();
    expect(await loginWithSso(withTrust(deps, true), { ...account, ...change })).toEqual({
      kind: 'email_unusable',
    });
    expect(signedIn).toEqual([]);
  });

  it('一度紐付いたら、アドレスが変わっても届かなくても同じ人でログインし、管理者かどうかも登録したアドレスで決める', async () => {
    const { deps } = setup({}, new Set(['boss@example.com']));
    await loginWithSso(withTrust(deps), account);
    for (const email of ['boss@example.com', null]) {
      expect(await loginWithSso(withTrust(deps), { ...account, email })).toMatchObject({
        kind: 'ok',
        user: { id: 'u-1', email: 'alice@example.com', role: 'member' },
      });
    }
  });

  it('無効のアカウントは disabled、承認が要る設定で初めての人は pending で、セッションを作らない', async () => {
    const disabled = setup({ disabled: true });
    expect(await loginWithSso(withTrust(disabled.deps), account)).toEqual({ kind: 'disabled' });
    const waiting = setup({}, new Set(), true);
    expect(await loginWithSso(withTrust(waiting.deps), account)).toEqual({ kind: 'pending' });
    expect(waiting.sent.map((mail) => mail.to)).toEqual(['boss@example.com', 'chief@example.com']);
    expect([...disabled.created, ...waiting.created]).toEqual([]);
  });
});

describe('いるユーザーに初めて SSO でつなぐ', () => {
  const account: SsoAccount = {
    issuer: 'https://idp.example.com',
    subject: 's-1',
    email: 'alice@example.com',
    emailVerified: true,
    name: null,
    authenticatedAt: null,
  };
  /** 前からいる alice の環境。SSO を使っている */
  const existing = (user: Partial<User> = { role: 'member' }, requireApproval = false) => {
    const s = setup(user, new Set(), requireApproval);
    const deps = {
      ...s.deps,
      trustSsoEmail: false,
      ssoServer: {
        ...s.deps.ssoServer,
        env: {
          connection: { issuer: account.issuer, clientId: 'c', clientSecret: 's' },
          trustEmail: false,
        },
      },
    };
    return { ...s, deps };
  };
  /** SSO でログインし、送られた確認コードを、login に渡す形で返す */
  const requestLink = async ({
    deps,
    sent,
  }: ReturnType<typeof existing>): Promise<[string, string]> => {
    const result = await loginWithSso(deps, account);
    if (result.kind !== 'link_code') throw new Error(`コードを送らなかった: ${result.kind}`);
    const code = /確認コードは (\d{6}) です/.exec(sent.at(-1)?.text ?? '')?.[1];
    return [result.challenge, code ?? 'メールなし'];
  };

  it('ログインさせずに本人のアドレスへコードを送り、合えばつないで SSO のセッションを作る。次からは聞かない', async () => {
    const s = existing();
    const { deps, sent, created } = s;
    const [challenge, code] = await requestLink(s);
    expect(created).toEqual([]);
    expect(sent.map((mail) => mail.to)).toEqual(['alice@example.com']);
    expect(await login(deps, challenge, '000000')).toEqual({ kind: 'failed' });
    expect(await login(deps, challenge, code)).toMatchObject({
      kind: 'ok',
      expiresAt: new Date(now.getTime() + 7 * DAY_MS),
      user: { id: 'u-1' },
    });
    expect((await loginWithSso(deps, account)).kind).toBe('ok');
    expect(sent).toHaveLength(1);
  });

  it('コードのログインを許さない設定でも、つなぐためのコードは使える。同じ人のログインのコードは使えない', async () => {
    const s = existing();
    const { deps, codeFor } = s;
    const loginCode = await codeFor('alice@example.com');
    deps.loginEnv = { emailDomains: [], requireApproval: false };
    expect(await login(deps, ...loginCode)).toEqual({ kind: 'failed' });
    expect((await login(deps, ...(await requestLink(s)))).kind).toBe('ok');
  });

  it('ほかの人がログインのコードの上限を使い切っていても、つなげる', async () => {
    const s = existing();
    const [challenge] = await s.codeFor('alice@example.com');
    for (let i = 0; i <= LOGIN_CODE_CHECK_LIMIT; i++) await login(s.deps, challenge, '000000');
    for (let i = 0; i < LOGIN_CODE_SEND_LIMIT; i++) {
      await requestLoginCode(s.deps, 'alice@example.com');
    }
    expect((await login(s.deps, ...(await requestLink(s)))).kind).toBe('ok');
  });

  it('SSO だけの構成では、確認コードを重要な操作の前の本人確認に数えない', async () => {
    const recentAfterLink = async (emailDomains: string[]) => {
      const s = existing();
      s.deps.loginEnv = { emailDomains, requireApproval: false };
      const result = await login(s.deps, ...(await requestLink(s)));
      return hasRecentLogin(s.deps, result.kind === 'ok' ? result.secret : '');
    };
    expect(await recentAfterLink(['example.com'])).toBe(true);
    expect(await recentAfterLink([])).toBe(false);
  });

  it('コードを送ったあとに ID プロバイダーを替えたら、そのコードではつながない', async () => {
    const s = existing();
    const link = await requestLink(s);
    const env = { ...s.deps.ssoServer.env, trustEmail: false };
    const connection = { ...env.connection, issuer: 'https://new.example.com' };
    const switched = {
      ...s.deps,
      ssoServer: { ...s.deps.ssoServer, env: { ...env, connection } },
    };
    expect(await login(switched, ...link)).toEqual({ kind: 'failed' });
  });

  it('コードを送ったあとに SSO をやめたら、そのコードではつながない', async () => {
    const s = existing();
    const link = await requestLink(s);
    const stopped = { ...s.deps, ssoServer: { ...s.deps.ssoServer, env: null } };
    expect(await login(stopped, ...link)).toEqual({ kind: 'failed' });
  });

  it('同じ人で最近ログインしたブラウザーなら、コードを求めずにつなぐ。15 分を過ぎたら求める', async () => {
    const recent = existing({ role: 'admin' });
    const by = await login(recent.deps, ...(await recent.codeFor('alice@example.com')));
    const session = by.kind === 'ok' ? by.secret : '';
    recent.setNow(new Date(now.getTime() + 15 * 60_000));
    expect((await loginWithSso(recent.deps, account, { session })).kind).toBe('link_code');
    recent.setNow(now);
    // 確かめた時刻を知らせない ID プロバイダーで、本人確認のログインから始めても
    expect((await loginWithSso(recent.deps, account, { session, confirm: true })).kind).toBe('ok');
    expect((await loginWithSso(recent.deps, account, { session, confirm: true })).kind).toBe(
      'unconfirmed',
    );
  });

  it('コードを求めずにつないだあとも、前に本人だと確かめた時刻を引き継ぐ。ID プロバイダーのほうが新しければそちらを使う', async () => {
    const confirmed = new Date(now.getTime() + 5 * 60_000);
    for (const [authenticatedAt, expected] of [
      [null, now],
      [new Date(now.getTime() - 60_000), now],
      [confirmed, confirmed],
    ] as const) {
      const s = existing({ role: 'admin' });
      const by = await login(s.deps, ...(await s.codeFor('alice@example.com')));
      s.setNow(new Date(now.getTime() + 10 * 60_000));
      await loginWithSso(
        s.deps,
        { ...account, authenticatedAt },
        { session: by.kind === 'ok' ? by.secret : '', confirm: true },
      );
      expect(s.created.at(-1)?.confirmedAt).toEqual(expected);
    }
  });

  it('ほかの人のセッションを持つブラウザーなら、コードを求める', async () => {
    const { deps, sessions } = existing();
    sessions.set('other', {
      id: 's',
      user: { id: 'u-2', role: 'admin', disabled: false },
      expiresAt: new Date(now.getTime() + DAY_MS),
      confirmedAt: now,
    });
    expect((await loginWithSso(deps, account, { session: 'other' })).kind).toBe('link_code');
  });

  it('無効の人には、コードを送らずに disabled', async () => {
    const { deps, sent } = existing({ disabled: true });
    expect(await loginWithSso(deps, account)).toEqual({ kind: 'disabled' });
    expect(sent).toEqual([]);
  });

  it('承認待ちの人は、コードが合っても承認を待つ', async () => {
    const s = existing({ pending: true }, true);
    expect(await login(s.deps, ...(await requestLink(s)))).toEqual({ kind: 'pending' });
    expect(s.created).toEqual([]);
  });

  it('コードを送りすぎたら送らない。メールの設定がなければ、そうと分かる結果を返す', async () => {
    const { deps, sent } = existing();
    for (let i = 0; i < LOGIN_CODE_SEND_LIMIT; i++) await loginWithSso(deps, account);
    expect(await loginWithSso(deps, account)).toEqual({ kind: 'link_throttled' });
    expect(sent).toHaveLength(LOGIN_CODE_SEND_LIMIT);

    const noMail = existing();
    noMail.deps.mailer.send = async () => {
      throw new MailNotConfiguredError();
    };
    expect(await loginWithSso(noMail.deps, account)).toEqual({ kind: 'link_without_mail' });
  });
});

describe('authenticateSession', () => {
  it('ログインしたセッションなら、トークンを通さない Viewer を返す', async () => {
    const { deps, codeFor } = setup({ role: 'admin' });
    const result = await login(deps, ...(await codeFor('alice@example.com')));
    expect(await authenticateSession(deps, result.kind === 'ok' ? result.secret : '')).toEqual({
      kind: 'session',
      userId: 'u-1',
      role: 'admin',
    });
  });

  it('見つからないセッションは null', async () => {
    const { deps } = setup();
    expect(await authenticateSession(deps, 'other')).toBeNull();
  });

  it('期限ちょうどから使えない。その直前までは使える', async () => {
    const { deps, sessions } = setup();
    const at = (ms: number) => {
      sessions.set('s', {
        id: 's',
        user: { id: 'u-1', role: 'member', disabled: false },
        expiresAt: new Date(now.getTime() + ms),
        confirmedAt: null,
      });
      return authenticateSession(deps, 's');
    };
    expect(await at(0)).toBeNull();
    expect(await at(-1)).toBeNull();
    expect(await at(1)).not.toBeNull();
  });

  it('持ち主のアカウントが無効なら null', async () => {
    const { deps, sessions } = setup();
    sessions.set('s', {
      id: 's',
      user: { id: 'u-1', role: 'member', disabled: true },
      expiresAt: new Date(now.getTime() + 1000),
      confirmedAt: null,
    });
    expect(await authenticateSession(deps, 's')).toBeNull();
  });
});

describe('hasRecentLogin', () => {
  const minutes = (n: number) => new Date(now.getTime() + n * 60_000);

  it('コードでログインしてから 15 分の間だけ true。見つからないセッションは false', async () => {
    const s = setup();
    const result = await login(s.deps, ...(await s.codeFor('alice@example.com')));
    const secret = result.kind === 'ok' ? result.secret : '';
    expect(await hasRecentLogin(s.deps, secret)).toBe(true);
    s.setNow(new Date(minutes(15).getTime() - 1));
    expect(await hasRecentLogin(s.deps, secret)).toBe(true);
    s.setNow(minutes(15));
    expect(await hasRecentLogin(s.deps, secret)).toBe(false);
    expect(await hasRecentLogin(s.deps, 'other')).toBe(false);
  });

  it('サーバーで発行したリンクで入ったときも true（メールも SSO も使えないときの復旧で、設定を直せる）', async () => {
    const { deps } = setup({ role: 'admin' });
    const session = await loginWithLink(
      deps,
      (await issueLoginLink(deps, 'alice@example.com')) ?? '',
    );
    expect(await hasRecentLogin(deps, session?.secret ?? '')).toBe(true);
  });

  it('ID プロバイダーの時計が進んでいても、ログインから 15 分で false', async () => {
    const s = setup();
    const result = await loginWithSso(
      { ...s.deps, trustSsoEmail: false },
      {
        issuer: 'https://idp.example.com',
        subject: 's-1',
        email: 'alice@example.com',
        emailVerified: true,
        name: null,
        authenticatedAt: minutes(10),
      },
    );
    const secret = result.kind === 'ok' ? result.secret : '';
    expect(await hasRecentLogin(s.deps, secret)).toBe(true);
    s.setNow(minutes(15));
    expect(await hasRecentLogin(s.deps, secret)).toBe(false);
  });

  it.each([
    ['いま確かめた', 0, true],
    ['前からログインしていた', -15, false],
    ['知らせない', null, false],
  ])('SSO では、ID プロバイダーが本人を確かめた時刻で決める：%s', async (_, at, expected) => {
    const { deps } = setup();
    const account = {
      issuer: 'https://idp.example.com',
      subject: 's-1',
      email: 'alice@example.com',
      emailVerified: true,
      name: null,
      authenticatedAt: at === null ? null : minutes(at),
    };
    const sso = { ...deps, trustSsoEmail: false };
    // 本人確認のためのログインなら、確かめられなかったときはログインさせない
    expect((await loginWithSso(sso, account, { confirm: true })).kind).toBe(
      expected ? 'ok' : 'unconfirmed',
    );
    const result = await loginWithSso(sso, account);
    expect(await hasRecentLogin(deps, result.kind === 'ok' ? result.secret : '')).toBe(expected);
  });
});

describe('サーバーで発行するログインのリンク', () => {
  const boss = new Set(['boss@example.net']);

  it('まだだれも使っていないアプリに、ADMIN_EMAILS の人がメールなしで管理者として入れる。1 回だけ使える', async () => {
    const { deps, sent, audits } = setup({}, boss, true);
    const link = await issueLoginLink(deps, ' Boss@Example.net ');
    expect(await loginWithLink(deps, link ?? '')).toMatchObject({
      expiresAt: new Date(now.getTime() + 30 * DAY_MS),
      user: { email: 'boss@example.net', role: 'admin', pending: false },
    });
    expect(await loginWithLink(deps, link ?? '')).toBeNull();
    expect(sent).toEqual([]);
    expect(audits.filter((entry) => entry.action === 'user.login_link_used')).toEqual([
      { action: 'user.login_link_used', actorId: 'u-1', targetId: 'u-1', detail: null, at: now },
    ]);
  });

  it('使ったことを監査ログに残せなければ、ログインさせない', async () => {
    const { deps } = setup({}, boss, true);
    const link = await issueLoginLink(deps, 'boss@example.net');
    deps.auditLogs = {
      add: async ({ action }) => {
        if (action === 'user.login_link_used') throw new Error('DB が止まっている');
      },
    };
    await expect(loginWithLink(deps, link ?? '')).rejects.toThrow('止まっている');
  });

  it('いまの管理者には発行し、一般の人・いない人・無効の人・承認待ちの人には発行しない', async () => {
    const issue = (account: Partial<User>, email = 'alice@example.com', admins?: Set<string>) =>
      issueLoginLink(setup(account, admins).deps, email);
    expect(await issue({ role: 'admin' })).not.toBeNull();
    expect(await issue({ role: 'member' })).toBeNull();
    expect(await issue({ role: 'admin' }, 'nobody@example.com')).toBeNull();
    expect(await issue({ role: 'admin', disabled: true })).toBeNull();
    expect(await issue({ role: 'admin', pending: true })).toBeNull();
    expect(
      await issue({ disabled: true }, 'alice@example.com', new Set(['alice@example.com'])),
    ).toBeNull();
  });

  it('メールアドレスの形でない文字は、ADMIN_EMAILS にそのまま書いてあっても発行しない', async () => {
    for (const written of ['boss', 'a@example.com;b@example.com']) {
      expect(await issueLoginLink(setup({}, new Set([written])).deps, written)).toBeNull();
    }
  });

  it('期限が切れたリンクと、発行したあとに無効になった人・管理者でなくなった人のリンクは使えない', async () => {
    const late = setup({ role: 'admin' });
    const link = await issueLoginLink(late.deps, 'alice@example.com');
    late.setNow(new Date(now.getTime() + LOGIN_CODE_LIFETIME_MS));
    expect(await loginWithLink(late.deps, link ?? '')).toBeNull();

    for (const account of [{ role: 'admin', disabled: true }, { role: 'member' }] as const) {
      const gone = setup(account);
      const token = await gone.deps.loginCodes.issueLink(
        'alice@example.com',
        new Date(now.getTime() + 1),
      );
      expect(await loginWithLink(gone.deps, token)).toBeNull();
      expect(gone.created).toEqual([]);
    }
  });
});
