import {
  authenticateSession,
  login,
  loginWithLink,
  loginWithSso,
  MailNotConfiguredError,
  revokeUserAccess,
  type SsoAccount,
} from '@knowledge/core';
import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { MemoryLoginCodeRepository } from '../login-codes/memory.js';
import { MemorySessionRepository } from '../sessions/memory.js';
import { MemoryUserRepository } from './memory.js';

const now = new Date('2026-12-31T10:00:00+09:00');
const EMAIL = 'alice@example.com';
const ISSUER = 'https://idp.example.com';

/** 他人が手に入れていた、ログインの手段。どれも管理者が失効させる前のもの */
const ROUTES = [
  'コード',
  'つなぐコード',
  'リンク',
  'あとからつないだ SSO',
  'セッションでつなぐ SSO',
];
/** どのログインの接続口の呼び出しよりも多い回数。ログインが終わってから失効させる場面になる */
const STEPS = 16;

const account = (subject: string): SsoAccount => ({
  issuer: ISSUER,
  subject,
  email: EMAIL,
  emailVerified: true,
  name: null,
  authenticatedAt: now,
});

/** 接続口のどの操作の前にも before を呼ぶ */
function interrupted<T extends object>(target: T, before: () => Promise<void>): T {
  return new Proxy(target, {
    get(real, name) {
      const value = Reflect.get(real, name, real);
      if (typeof value !== 'function') return value;
      return async (...args: unknown[]) => {
        await before();
        return value.apply(real, args);
      };
    },
  });
}

oracleProperty({
  id: 'revoke-access-during-login',
  owns: [
    '../core/src/usecases/auth.ts#login',
    '../core/src/usecases/auth.ts#loginWithLink',
    '../core/src/usecases/auth.ts#loginWithSso',
    '../core/src/usecases/auth.ts#startSession',
    'src/users/memory.ts#MemoryUserRepository.revokeAccess',
    'src/users/memory.ts#MemoryUserRepository.signIn',
    'src/sessions/memory.ts#MemorySessionRepository.create',
  ],
  law: {
    statement:
      '「ログインとトークンを失効」を押すと、それまでに得た手段では、ログインの途中のどこで押しても入れず、あとから SSO で入り直すこともできない。ユーザーを作った SSO の本人は、メールの設定がなくても入り直せる。',
    authority: '2026-12-31 の依頼「5 種類だけ直す」、revokeUserAccess のコメント',
    limits:
      '割り込むのは接続口の呼び出しの間だけ。DB の 1 つの操作の中での重なりは users/postgres.test.ts で確かめる。失効のあとに ID プロバイダーかメールで本人だと確かめ直したログインは含めない。',
  },
  histories: ROUTES.flatMap((route) =>
    Array.from({ length: STEPS + 1 }, (_, step) => ({ route, step })),
  ),
  label: ({ route, step }) => `${route}・${step} 回目の前に失効`,
  model: () => ({ usable: false, again: 'link_without_mail', owner: 'ok' }),
  driver: async ({ route, step }, observe) => {
    const users = new MemoryUserRepository();
    const sessions = new MemorySessionRepository(users);
    const loginCodes = new MemoryLoginCodeRepository(users);
    const admin = users.insert({ handle: 'boss', role: 'admin' });
    const user = await users.signIn(EMAIL, now, { sso: account('owner'), admin: true });
    const intruder = account('intruder');
    const until = new Date(now.getTime() + 60_000);
    const code = await loginCodes.issue(EMAIL, until, route === 'コード' ? undefined : intruder);
    const link = await loginCodes.issueLink(EMAIL, until);
    const session = await sessions.create({ userId: user.id, expiresAt: until, confirmedAt: now });
    if (route === 'あとからつないだ SSO') {
      await users.signIn(EMAIL, now, { sso: intruder, linkConfirmedAt: 0 });
    }

    const clock = { now: () => now };
    const revoke = () =>
      revokeUserAccess(
        { users, clock },
        { kind: 'session', userId: admin, role: 'admin' },
        user.id,
      );
    let calls = 0;
    const before = async () => {
      if (calls++ === step) await revoke();
    };
    const rest = {
      auditLogs: { add: async () => undefined },
      loginAttempts: {
        hit: async (_key: string, _at: Date, expiresAt: Date) => ({ count: 1, expiresAt }),
        undo: async () => undefined,
        clear: async () => undefined,
      },
      settingGroups: { get: async () => null, update: async () => false },
      // メールの設定がない構成。確認コードを送れないので、紐付けのない SSO では入れない
      mailer: {
        send: async () => {
          throw new MailNotConfiguredError();
        },
      },
      clock,
      loginEnv: { emailDomains: ['example.com'], requireApproval: false },
      ssoServer: { env: { connection: { issuer: ISSUER } } },
      adminEmails: new Set<string>(),
      trustSsoEmail: false,
    };
    const depsWith = (ports: object) =>
      ({ ...rest, ...ports }) as unknown as Parameters<typeof login>[0] &
        Parameters<typeof loginWithLink>[0] &
        Parameters<typeof loginWithSso>[0];
    const deps = depsWith({
      users: interrupted(users, before),
      sessions: interrupted(sessions, before),
      loginCodes: interrupted(loginCodes, before),
    });
    const attempt = async () => {
      if (route === 'リンク') return loginWithLink(deps, link);
      if (route === 'コード' || route === 'つなぐコード') {
        return login(deps, code.challenge, code.code);
      }
      return loginWithSso(
        deps,
        intruder,
        route === 'セッションでつなぐ SSO' ? { session: session ?? '' } : {},
      );
    };
    const result = await attempt();
    if (calls <= step) await revoke();
    const secret = result !== null && 'secret' in result ? result.secret : null;
    const plain = depsWith({ users, sessions, loginCodes });
    observe('失効のあと', {
      usable: secret !== null && (await authenticateSession({ sessions, clock }, secret)) !== null,
      again: (await loginWithSso(plain, intruder)).kind,
      owner: (await loginWithSso(plain, account('owner'))).kind,
    });
  },
  check: (_, trace, expected) =>
    differs('失効のあと', '失効させた手段では入れない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'セッションを作る直前の失効を見逃す',
      history: { enumerated: 'コード・5 回目の前に失効' },
      law: '失効させた手段では入れない',
      corrupt: () => [
        {
          checkpoint: '失効のあと',
          value: { usable: true, again: 'link_without_mail', owner: 'ok' },
        },
      ],
    },
  ],
});
