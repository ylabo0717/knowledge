import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { User } from '../ports/index.js';
import { requestLoginCode } from './auth.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { memorySsoServer } from './memory-sso-server.js';

const GUIDE = '@example.com で終わるアドレスを使ってください。';
const accounts = ['いない', '有効', '承認待ち', '無効'] as const;
const addresses = {
  許したドメイン: 'alice@example.com',
  ほかのドメイン: 'alice@other.example',
  アドレスでない: 'alice',
} as const;

const histories = (Object.keys(addresses) as (keyof typeof addresses)[]).flatMap((address) =>
  accounts.flatMap((account) =>
    [false, true].flatMap((listed) =>
      [false, true].flatMap((sso) =>
        // null は、まだ何も保存していない
        ([null, [], ['example.com']] as const).flatMap((domains) =>
          ['', GUIDE].map((guide) => ({ address, account, listed, sso, domains, guide })),
        ),
      ),
    ),
  ),
);
type History = (typeof histories)[number];

async function request({ address, account, listed, sso, domains, guide }: History) {
  const email = addresses[address];
  const user =
    account === 'いない'
      ? null
      : ({
          email,
          disabled: account === '無効',
          pending: account === '承認待ち',
          locale: null,
        } as User);
  const { settingGroups } = memorySettingGroup(
    'login',
    domains && { emailDomains: [...domains], requireApproval: false, emailGuide: guide },
  );
  const deps = {
    settingGroups,
    loginEnv: {},
    adminEmails: new Set<string>(listed ? [email] : []),
    ssoServer: memorySsoServer(
      sso
        ? {
            connection: { issuer: 'https://idp.example', clientId: 'id', clientSecret: 's' },
            trustEmail: false,
          }
        : null,
    ),
    users: { findByEmail: async () => user, hasDisabledIn: async () => account === '無効' },
    loginCodes: { issue: async () => ({ challenge: 'c', code: '123456' }) },
    loginAttempts: {
      hit: async (_key: string, _at: Date, expiresAt: Date) => ({ count: 1, expiresAt }),
      undo: async () => {},
    },
    mailer: { send: async () => {} },
    clock: { now: () => new Date(0) },
  } as unknown as Parameters<typeof requestLoginCode>[0];
  const result = await requestLoginCode(deps, email);
  return result.kind === 'domain_not_allowed' ? { refused: result.guide } : result.kind;
}

oracleProperty({
  id: 'login-refusal',
  owns: [
    'src/usecases/auth.ts#requestLoginCode',
    'src/usecases/login-settings.ts#admitsCodeLoginNow',
  ],
  law: {
    statement:
      '使えないアドレスを断るときは、管理者が決めた案内をそのまま添え、決めるまでは何も添えない。答えは、そのアドレスのアカウントがあるか、無効か、承認待ちかでは変わらない。',
    authority: 'issue #546 の完了条件',
    limits: 'アドレス 3 種類。案内の長さは契約の、画面の見せ方は web のテストで確かめる。',
  },
  histories,
  label: ({ address, account, listed, sso, domains, guide }) =>
    `${address}・${account}・設定の管理者${listed}・SSO${sso}・ドメイン${JSON.stringify(domains)}・案内${guide === '' ? 'なし' : 'あり'}`,
  // アカウントの状態（account）は、答えに使わない
  model: ({ address, listed, sso, domains, guide }) => {
    const open = (domains?.length ?? 0) > 0;
    const allowed = address === '許したドメイン' && open;
    const admin = listed && address !== 'アドレスでない' && (open || !sso);
    return allowed || admin ? 'sent' : { refused: domains === null ? '' : guide };
  },
  driver: async (history, observe) => {
    try {
      observe('答え', await request(history));
    } catch (error) {
      observe('答え', String(error));
    }
  },
  check: (_, trace, expected) =>
    differs('答え', '断るときだけ、決めた案内を添える', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'アカウントのある人にだけ、コードを送ったと答える',
      history: {
        enumerated:
          'ほかのドメイン・有効・設定の管理者false・SSOfalse・ドメイン["example.com"]・案内あり',
      },
      law: '断るときだけ、決めた案内を添える',
      corrupt: () => [{ checkpoint: '答え', value: 'sent' }],
    },
  ],
});
