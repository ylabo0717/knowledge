import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { mailboxOf } from '../domain/session.js';
import type { Mail, SignInOptions, SsoIdentity, User } from '../ports/index.js';
import { SsoLinkUnconfirmedError } from '../ports/index.js';
import { login, loginWithLink, loginWithSso, requestLoginCode } from './auth.js';
import { memorySsoServer } from './memory-sso-server.js';

const now = new Date('2026-12-30T00:00:00Z');
const states = ['いない', '有効', '承認待ち', '無効'] as const;
type State = (typeof states)[number];
const addresses = ['alice@example.com', 'alice+a@example.com', 'alice+b@example.com'] as const;

const histories: {
  base: State;
  tagged: State;
  /** 名前が似ているが受信箱の違う、無効な人がいるか */
  others: boolean;
  address: (typeof addresses)[number];
  /** リンクは、サーバーのコマンドで発行する 1 回限りのもの */
  route: 'コード' | 'SSO' | 'リンク';
  approval: boolean;
  /** アドレスが ADMIN_EMAILS にあるか */
  listed: boolean;
  /** 手段を確かめたあと、セッションを作る前に、管理者がログインを一括で失効させたか */
  revoked: boolean;
}[] = [];
for (const base of states) {
  for (const tagged of states) {
    for (const others of [false, true]) {
      for (const address of addresses) {
        for (const route of ['コード', 'SSO', 'リンク'] as const) {
          for (const approval of [false, true]) {
            for (const listed of [false, true]) {
              for (const revoked of [false, true]) {
                histories.push({ base, tagged, others, address, route, approval, listed, revoked });
              }
            }
          }
        }
      }
    }
  }
}

function setup({
  base,
  tagged,
  others,
  address,
  approval,
  listed,
  revoked,
}: (typeof histories)[number]) {
  const users = new Map<string, User>();
  const add = (email: string, change: Partial<User>) => {
    const user = {
      id: `u-${users.size + 1}`,
      email,
      role: 'member',
      disabled: false,
      pending: false,
      locale: null,
      ...change,
    } as User;
    users.set(email, user);
    return user;
  };
  const seed = (email: string, state: State) => {
    if (state !== 'いない')
      add(email, { disabled: state === '無効', pending: state === '承認待ち' });
  };
  seed(addresses[0], base);
  seed(addresses[1], tagged);
  if (others) {
    for (const email of ['alice@sub.example.com', 'alicea@example.com', 'a+alice@example.com']) {
      seed(email, '無効');
    }
  }
  const sent: Mail[] = [];
  let issued: { email: string; sso: SsoIdentity | null } | null = null;
  const deps = {
    auditLogs: { add: async () => {} },
    users: {
      signIn: async (email: string, _at: Date, options: SignInOptions = {}) => {
        const user = users.get(email);
        if (user && options.sso && options.linkConfirmedAt === undefined)
          throw new SsoLinkUnconfirmedError();
        return (
          user ??
          add(email, {
            pending: options.pending ?? false,
            role: options.admin ? 'admin' : 'member',
          })
        );
      },
      accessGeneration: async () => 3,
      findByEmail: async (email: string) => users.get(email) ?? null,
      hasDisabledIn: async (mailbox: string) =>
        [...users].some(([email, u]) => u.disabled && mailboxOf(email) === mailbox),
      findBySsoIdentity: async () => null,
      approve: async (id: string) => {
        const user = [...users.values()].find((u) => u.id === id);
        return user ? { ...user, pending: false } : null;
      },
      activeAdminContacts: async () => [{ email: 'boss@example.com', locale: null }],
    },
    loginCodes: {
      issue: async (email: string, _expiresAt: Date, sso?: SsoIdentity) => {
        issued = { email, sso: sso ?? null };
        return { challenge: 'challenge', code: '123456' };
      },
      find: async () => issued,
      consume: async () => issued?.email ?? null,
      findLink: async () => address,
      consumeLink: async () => address,
    },
    loginAttempts: {
      hit: async (_key: string, _at: Date, expiresAt: Date) => ({ count: 1, expiresAt }),
      undo: async () => {},
      clear: async () => {},
    },
    sessions: {
      create: async ({ accessGeneration }: { accessGeneration: number }) =>
        accessGeneration === (revoked ? 4 : 3) ? 'secret' : null,
      findBySecret: async () => null,
    },
    mailer: { send: async (mail: Mail) => void sent.push(mail) },
    clock: { now: () => now },
    settingGroups: { get: async () => null, update: async () => false },
    loginEnv: { emailDomains: ['example.com'], requireApproval: approval },
    ssoServer: memorySsoServer(),
    adminEmails: new Set<string>(listed ? [address] : []),
    trustSsoEmail: false,
  } as unknown as Parameters<typeof loginWithSso>[0] &
    Parameters<typeof login>[0] &
    Parameters<typeof loginWithLink>[0] &
    Parameters<typeof requestLoginCode>[0];
  return { deps, users, sent };
}

oracleProperty({
  id: 'disabled-mailbox',
  owns: [
    'src/usecases/auth.ts#isDisabledAccount',
    'src/usecases/auth.ts#startSession',
    'src/usecases/auth.ts#sendCode',
    'src/domain/session.ts#mailboxOf',
  ],
  law: {
    statement:
      '無効にした人は、同じ受信箱に届く別名のアドレスでも、新しいユーザーになれず、ログインのコードも受け取れない。承認待ちの人も同じ。ADMIN_EMAILS のアドレスは、その人が無効でなければ入れる。管理者がもう認めた人と、受信箱の違う人の入り方は変わらず、管理者に承認を頼むのは、新しい人が承認を待つときだけ。手段を確かめたあとに管理者がログインを失効させると、入れない。',
    authority:
      '管理者が無効にした人はログインできない、という決まり（使い方の「使う人を承認する・管理者にする・無効にする」）、auth.ts の startSession のコメント、+ から後ろを同じ受信箱とみなす session.ts の mailboxOf',
    limits:
      '+ のほかの別名、無効にする前に作ってあったユーザー、ほかの処理が同時に無効にする場合は含めない。',
  },
  histories,
  label: ({ base, tagged, others, address, route, approval, listed, revoked }) =>
    `${address} を${route}で・元${base}・別名${tagged}・似た人${others}・承認${approval}・設定の管理者${listed}・途中で失効${revoked}`,
  model: ({ base, tagged, address, route, approval, listed, revoked }) => {
    const state = {
      [addresses[0]]: base,
      [addresses[1]]: tagged,
      [addresses[2]]: 'いない' as const,
    }[address];
    const isNew = state === 'いない';
    const undecided = isNew || state === '承認待ち';
    const refused = state === '無効' || (undecided && !listed && [base, tagged].includes('無効'));
    // リンクで入れるのは、管理者だけ
    if (refused || (route === 'リンク' && !listed))
      return { result: 'refused', codeMailed: false, created: null, askedApproval: false };
    // もういる人に SSO をつなぐ前には、本人か確かめるコードを送る
    if (route === 'SSO' && !isNew)
      return { result: 'link_code', codeMailed: true, created: null, askedApproval: false };
    const waits = approval && !listed && state !== '有効';
    return {
      result: waits ? 'pending' : revoked ? 'refused' : 'ok',
      codeMailed: route === 'コード',
      created: isNew ? (listed ? 'admin' : 'member') : null,
      askedApproval: waits && isNew,
    };
  },
  driver: async (history, observe) => {
    const { deps, users, sent } = setup(history);
    const before = users.size;
    let result: { kind: string; secret?: string } | null;
    try {
      if (history.route === 'SSO') {
        const account = {
          issuer: 'https://idp.example.com',
          subject: 's-1',
          email: history.address,
          emailVerified: true,
          name: null,
          authenticatedAt: now,
        };
        result = await loginWithSso(deps, account);
      } else if (history.route === 'リンク') {
        const session = await loginWithLink(deps, 'link');
        result = session && { kind: 'ok', ...session };
      } else {
        await requestLoginCode(deps, history.address);
        result = await login(deps, 'challenge', '123456');
      }
    } catch (error) {
      result = { kind: `threw ${String(error)}` };
    }
    const kind = result?.kind ?? 'refused';
    const usable = kind !== 'ok' || result?.secret === 'secret';
    observe('ログイン', {
      result: ['failed', 'disabled', 'unconfirmed'].includes(kind)
        ? 'refused'
        : usable
          ? kind
          : '使えないセッション',
      codeMailed: sent.some((mail) => mail.text.includes('123456')),
      created: users.size > before ? ([...users.values()].at(-1)?.role ?? null) : null,
      askedApproval: sent.some((mail) => mail.to === 'boss@example.com'),
    });
  },
  check: (_, trace, expected) =>
    differs('ログイン', '無効な受信箱を断る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'アドレスが同じ無効な人だけを断る',
      history: {
        enumerated:
          'alice+a@example.com をコードで・元無効・別名いない・似た人false・承認false・設定の管理者false・途中で失効false',
      },
      law: '無効な受信箱を断る',
      corrupt: () => [
        {
          checkpoint: 'ログイン',
          value: { result: 'ok', codeMailed: true, created: 'member', askedApproval: false },
        },
      ],
    },
  ],
});
