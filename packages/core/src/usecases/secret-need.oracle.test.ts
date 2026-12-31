import { differs, oracleProperty, pass } from '@tanstack/oracles';
import type { MailConnection, MailSettings } from '../domain/mail-server.js';
import type { Viewer } from '../domain/note.js';
import type { SsoConnection, SsoSettings } from '../domain/sso-server.js';
import type { SecretCipher, UserRepository } from '../ports/index.js';
import type { SsoSettingsDeps } from './current-sso.js';
import {
  getMailSettings,
  type MailSettingsDeps,
  mailPasswordNeed,
  sendTestMail,
} from './mail-settings.js';
import { memorySettingGroup } from './memory-setting-group.js';
import { checkSso, getSsoSettings, ssoSecretNeed } from './sso-settings.js';

const admin: Viewer = { kind: 'session', userId: 'u-1', role: 'admin' };

const SAVED = ['ない', '秘密の値あり', '秘密の値なし', '復号できない', '環境変数'] as const;
/** いまの設定から変えるところ。サーバーは、秘密の値を送る先を決めるもの */
const CHANGES = {
  メール: [
    '変えない',
    'サーバー',
    'ポート',
    '暗号化',
    'ユーザー名',
    '差出人',
    '認証なし',
    '止める',
  ],
  SSO: ['変えない', 'サーバー', 'ユーザー名', 'アドレスの信用', '止める'],
} as const;

const histories = (['メール', 'SSO'] as const).flatMap((kind) =>
  SAVED.flatMap((saved) => CHANGES[kind].map((change) => ({ kind, saved, change }))),
);

const mail: MailSettings = {
  host: 'mail.example.com',
  port: 587,
  security: 'starttls',
  username: 'user',
  fromAddress: 'a@example.com',
  fromName: '',
};
const mailChanges: Record<(typeof CHANGES)['メール'][number], Partial<MailSettings>> = {
  変えない: {},
  サーバー: { host: 'other.example.com' },
  ポート: { port: 25 },
  暗号化: { security: 'opportunistic' },
  ユーザー名: { username: 'other' },
  差出人: { fromName: '名前' },
  認証なし: { username: '' },
  止める: { host: '' },
};
const sso: SsoSettings = {
  issuer: 'https://idp.example.com',
  clientId: 'knowledge',
  trustEmail: false,
};
const ssoChanges: Record<(typeof CHANGES)['SSO'][number], Partial<SsoSettings>> = {
  変えない: {},
  サーバー: { issuer: 'https://other.example.com' },
  ユーザー名: { clientId: 'other' },
  アドレスの信用: { trustEmail: true },
  止める: { issuer: '' },
};

/** 決まった値だけを復号できる */
const cipher: SecretCipher = {
  seal: (text) => text,
  open: (sealed) => (sealed === '読めない' ? null : sealed),
};
const sealed = { ない: null, 秘密の値あり: '保存', 秘密の値なし: null, 復号できない: '読めない' };

oracleProperty({
  id: 'secret-need',
  owns: [
    'src/usecases/mail-settings.ts#mailPasswordNeed',
    'src/usecases/sso-settings.ts#ssoSecretNeed',
  ],
  law: {
    statement:
      '秘密の値を打つ必要があると知らせるのは、打たないと断られるときだけ。打たなくてよいと知らせるのは、保存したものが使われるときだけ。要らないと知らせるのは、打っても使われないときだけ。',
    authority:
      'mail-settings.ts の passwordFor と sso-settings.ts の secretFor のコメント（保存した秘密の値を、別のサーバーへ送らせて読み取るのを防ぐ）',
    limits: '設定を試す操作で確かめる。保存する操作も、同じ passwordFor と secretFor を使う。',
  },
  histories,
  label: ({ kind, saved, change }) => `${kind}・いまの設定は${saved}・${change}`,
  model: ({ saved, change }) => {
    if (saved === '環境変数') return { need: 'none', blank: '環境変数', typed: '環境変数' };
    if (change === '止める') return { need: 'none', blank: 'つながない', typed: 'つながない' };
    if (change === '認証なし') return { need: 'none', blank: '', typed: '' };
    const keeps = ['変えない', '差出人', 'アドレスの信用'].includes(change);
    return saved === '秘密の値あり' && keeps
      ? { need: 'optional', blank: '保存', typed: '打った' }
      : { need: 'required', blank: '断る', typed: '打った' };
  },
  driver: async ({ kind, saved, change }, observe) => {
    /** 試したときに、サーバーへ送った秘密の値 */
    let used: string | undefined;
    const outcome = (result: { kind: string }) => {
      if (result.kind === 'not_configured') return 'つながない';
      return result.kind === 'done' ? used : '断る';
    };
    if (kind === 'メール') {
      const stored =
        saved === 'ない' || saved === '環境変数'
          ? null
          : { ...mail, sealedPassword: sealed[saved] };
      const env = { connection: { url: 'smtp://user:環境変数@mail.example.com' }, settings: mail };
      const deps = {
        settingGroups: memorySettingGroup('mail', stored).settingGroups,
        mailServer: {
          env: saved === '環境変数' ? env : null,
          sender: {
            send: async ({ url }: MailConnection) => {
              used = decodeURIComponent(/\/\/[^:]*:(.*)@/.exec(url)?.[1] ?? '');
            },
          },
          cipher,
        },
        users: { findById: async () => ({ email: 'a@example.com', locale: null }) },
      } as unknown as MailSettingsDeps & { users: UserRepository };
      const next = { ...mail, ...mailChanges[change as keyof typeof mailChanges] };
      const view = await getMailSettings(deps, admin);
      if (view === 'forbidden') throw new Error('読めなかった');
      const blank = await sendTestMail(deps, admin, { settings: next, password: undefined });
      const without = outcome(blank);
      const typed = await sendTestMail(deps, admin, { settings: next, password: '打った' });
      const need = mailPasswordNeed({ ...view, ...view.settings }, next);
      observe('試す', { need, blank: without, typed: outcome(typed) });
      return;
    }
    const stored =
      saved === 'ない' || saved === '環境変数' ? null : { ...sso, sealedSecret: sealed[saved] };
    const env = {
      connection: { ...sso, clientSecret: '環境変数' },
      trustEmail: false,
    };
    const deps = {
      settingGroups: memorySettingGroup('sso', stored).settingGroups,
      ssoServer: {
        env: saved === '環境変数' ? env : null,
        connector: {
          check: async ({ clientSecret }: SsoConnection) => {
            used = clientSecret;
          },
        },
        cipher,
      },
    } as unknown as SsoSettingsDeps;
    const next = { ...sso, ...ssoChanges[change as keyof typeof ssoChanges] };
    const view = await getSsoSettings(deps, admin);
    if (view === 'forbidden') throw new Error('読めなかった');
    const blank = outcome(await checkSso(deps, admin, { settings: next, clientSecret: undefined }));
    const typed = await checkSso(deps, admin, { settings: next, clientSecret: '打った' });
    const need = ssoSecretNeed({ ...view, ...view.settings }, next);
    observe('試す', { need, blank, typed: outcome(typed) });
  },
  check: (_, trace, expected) =>
    differs('試す', '打つ必要の知らせは、試した結果と合う', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: 'サーバーを変えても、保存したもので足りると知らせる',
      history: { enumerated: 'メール・いまの設定は秘密の値あり・サーバー' },
      law: '打つ必要の知らせは、試した結果と合う',
      corrupt: () => [
        { checkpoint: '試す', value: { need: 'optional', blank: '断る', typed: '打った' } },
      ],
    },
  ],
});
