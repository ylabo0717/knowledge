import { type Locale, mailLocale } from '../domain/locale.js';
import {
  type MailConnection,
  MailDeliveryError,
  type MailFailureReason,
  MailNotConfiguredError,
  type MailSettings,
  mailConnectionOf,
} from '../domain/mail-server.js';
import { SUBJECT_TAG } from '../domain/mail-template.js';
import type { Viewer } from '../domain/note.js';
import type {
  Clock,
  Mail,
  Mailer,
  MailSender,
  SecretCipher,
  SettingGroupRepository,
  SettingGroups,
  UserRepository,
} from '../ports/index.js';
import { isAdmin } from './admin.js';
import { type SsoSettingsDeps, usesSso } from './current-sso.js';
import { openSecret, openSecretOrThrow, type SecretNeed } from './sealed-secret.js';

/** メールの設定を読み、メールを渡すのに要るもの */
export interface MailSettingsDeps {
  settingGroups: SettingGroupRepository;
  mailServer: {
    /** 環境変数で決めた接続先と、画面に見せる設定。あれば管理画面の設定より優先し、画面では変えられない */
    env: { connection: MailConnection; settings: MailSettings } | null;
    sender: MailSender;
    /** 保存するパスワードの暗号化 */
    cipher: SecretCipher;
  };
}

type StoredMailSettings = SettingGroups['mail'];

/** メールの設定の初期値（環境変数でも画面でも決めていないとき）。host が空なので送らない */
const INITIAL_MAIL_SETTINGS: MailSettings = {
  host: '',
  port: 587,
  security: 'starttls',
  username: '',
  fromAddress: '',
  fromName: '',
};

const visible = ({ sealedPassword: _, ...settings }: StoredMailSettings): MailSettings => settings;

const storedPassword = (stored: StoredMailSettings | null, { mailServer }: MailSettingsDeps) =>
  openSecret(mailServer.cipher, stored?.sealedPassword);

/** メールを送る設定があるか。パスワードを読めるかと、サーバーにつながるかは見ない */
export async function usesMail(deps: MailSettingsDeps): Promise<boolean> {
  return deps.mailServer.env !== null || Boolean((await deps.settingGroups.get('mail'))?.host);
}

/** いま効いている接続先。環境変数でも管理画面でも決めていなければ null */
async function mailConnection(deps: MailSettingsDeps): Promise<MailConnection | null> {
  if (deps.mailServer.env !== null) return deps.mailServer.env.connection;
  const stored = await deps.settingGroups.get('mail');
  if (stored === null || stored.host === '') return null;
  const { cipher } = deps.mailServer;
  const password = openSecretOrThrow(cipher, stored.sealedPassword, ' SMTP のパスワード');
  return mailConnectionOf(visible(stored), password);
}

/** いまの設定で送るメールの口。設定していなければ null。続けて送るジョブが、1 通ごとに設定を読まずに済む */
export async function currentMailer(deps: MailSettingsDeps): Promise<Mailer | null> {
  const connection = await mailConnection(deps);
  if (connection === null) return null;
  return { send: (mail) => deps.mailServer.sender.send(connection, mail) };
}

/** 送るたびにいまの設定を読むメールの口。設定を変えても、API を起動し直さずに効く */
export function configuredMailer(deps: MailSettingsDeps): Mailer {
  return {
    send: async (mail) => {
      const mailer = await currentMailer(deps);
      if (mailer === null) throw new MailNotConfiguredError();
      await mailer.send(mail);
    },
  };
}

/** 管理画面で見るメールの設定 */
export interface MailSettingsView {
  settings: MailSettings;
  /** 認証のパスワードを決めてあるか。パスワードそのものは見せない */
  hasPassword: boolean;
  /** 環境変数（SMTP_URL・MAIL_FROM）で決めていて、画面では変えられない */
  managedByEnv: boolean;
}

const viewOf = (stored: StoredMailSettings | null, deps: MailSettingsDeps): MailSettingsView => {
  const { env } = deps.mailServer;
  if (env !== null) {
    const { settings } = env;
    return { settings, hasPassword: settings.username !== '', managedByEnv: true };
  }
  return {
    settings: stored === null ? INITIAL_MAIL_SETTINGS : visible(stored),
    hasPassword: Boolean(storedPassword(stored, deps)),
    managedByEnv: false,
  };
};

export async function getMailSettings(
  deps: MailSettingsDeps,
  viewer: Viewer,
): Promise<MailSettingsView | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return viewOf(await deps.settingGroups.get('mail'), deps);
}

const sameServer = (a: MailSettings, b: MailSettings) =>
  a.host === b.host && a.port === b.port && a.security === b.security && a.username === b.username;
const sameSettings = (a: MailSettings, b: MailSettings) =>
  sameServer(a, b) && a.fromAddress === b.fromAddress && a.fromName === b.fromName;

/**
 * next で使うパスワード。written は打ったパスワードで、打っていなければ保存したものを使う。
 * サーバーかユーザー名を変えたのに打っていなければ null。保存したパスワードを、別のサーバーへ送らせて読み取るのを防ぐ
 */
function passwordFor(
  next: MailSettings,
  written: string | undefined,
  stored: StoredMailSettings | null,
  deps: MailSettingsDeps,
): string | null {
  if (next.host === '' || next.username === '') return '';
  if (written !== undefined) return written;
  if (stored === null || !sameServer(next, stored)) return null;
  return storedPassword(stored, deps) || null;
}

/** saved（いまの設定）から next に変えるか next を試すのに、パスワードを打つ必要があるか。決まりは passwordFor と同じ */
export function mailPasswordNeed(
  saved: MailSettings & Pick<MailSettingsView, 'hasPassword' | 'managedByEnv'>,
  next: MailSettings,
): SecretNeed {
  if (saved.managedByEnv || next.host === '' || next.username === '') return 'none';
  return saved.hasPassword && sameServer(next, saved) ? 'optional' : 'required';
}

/**
 * - changed: base を見たあとにほかの管理者が変えていて、何も変えなかった。current はいまの設定
 * - managed_by_env: 環境変数で決めている
 * - password_required: 認証するのにパスワードがないか、サーバーを変えたのにパスワードを打っていない
 * - sso_required: SSO を使っていないのにメールをやめると、コードを送れず、だれもログインできなくなる
 */
export type MailSettingsUpdateResult =
  | { kind: 'saved'; view: MailSettingsView }
  | { kind: 'changed'; current: MailSettingsView }
  | { kind: 'managed_by_env' }
  | { kind: 'password_required' }
  | { kind: 'sso_required' }
  | { kind: 'forbidden' };

/** メールの設定を next に変える。base は変える人が見ていた設定で、全体設定と同じく、いまの設定と照合する */
export async function updateMailSettings(
  deps: MailSettingsDeps & SsoSettingsDeps & { clock: Clock },
  viewer: Viewer,
  next: MailSettings,
  written: string | undefined,
  base: MailSettings,
): Promise<MailSettingsUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  if (deps.mailServer.env !== null) return { kind: 'managed_by_env' };
  const stored = await deps.settingGroups.get('mail');
  const password = passwordFor(next, written, stored, deps);
  const current = viewOf(stored, deps);
  const same = sameSettings(current.settings, next);
  // もう送った内容になっていれば、もとが違っても成功にする（応答だけが届かなかった保存の送り直し）
  if (same && password !== null && password === storedPassword(stored, deps)) {
    return { kind: 'saved', view: current };
  }
  if (!sameSettings(current.settings, base)) return { kind: 'changed', current };
  if (password === null) return { kind: 'password_required' };
  if (next.host === '' && current.settings.host !== '' && !(await usesSso(deps))) {
    return { kind: 'sso_required' };
  }
  const value = {
    ...next,
    sealedPassword: password === '' ? null : deps.mailServer.cipher.seal(password),
  };
  const updated = await deps.settingGroups.update('mail', value, stored, {
    actorId: viewer.userId,
    action: 'settings.mail_changed',
    targetId: null,
    detail: JSON.stringify(next),
    at: deps.clock.now(),
  });
  if (updated) return { kind: 'saved', view: viewOf(value, deps) };
  // 読んでから書くまでの間に、ほかの管理者が変えた。いまの設定ともう一度照合する
  return updateMailSettings(deps, viewer, next, written, base);
}

/** 設定を確かめるメール */
export function testMail(to: string, locale: Locale): Mail {
  return {
    to,
    ...{
      ja: {
        subject: `${SUBJECT_TAG} メールの設定の確認`,
        text: 'このメールが届いていれば、メールの設定は正しく動いています。',
      },
      en: {
        subject: `${SUBJECT_TAG} Checking your email settings`,
        text: 'If you received this email, your email settings are working.',
      },
    }[locale],
  };
}

/**
 * - done: to へ送ってみた。failure は渡せなかったわけで、渡せたら null
 * - not_configured: まだ設定していない
 */
export type TestMailResult =
  | {
      kind: 'done';
      to: string;
      failure: { reason: MailFailureReason; response: string | null } | null;
    }
  | { kind: 'not_configured' }
  | { kind: 'password_required' }
  | { kind: 'forbidden' };

/** 操作した管理者へ、確認のメールを送る。draft があればそれを保存せずに使い、なければいま効いている設定を使う */
export async function sendTestMail(
  deps: MailSettingsDeps & { users: UserRepository },
  viewer: Viewer,
  draft: { settings: MailSettings; password: string | undefined } | null,
): Promise<TestMailResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const user = await deps.users.findById(viewer.userId);
  if (user === null) return { kind: 'forbidden' };
  let connection: MailConnection;
  if (deps.mailServer.env !== null) {
    connection = deps.mailServer.env.connection;
  } else {
    const stored = await deps.settingGroups.get('mail');
    const settings = draft?.settings ?? viewOf(stored, deps).settings;
    if (settings.host === '') return { kind: 'not_configured' };
    const password = passwordFor(settings, draft?.password, stored, deps);
    if (password === null) return { kind: 'password_required' };
    connection = mailConnectionOf(settings, password);
  }
  try {
    await deps.mailServer.sender.send(connection, testMail(user.email, mailLocale(user)));
    return { kind: 'done', to: user.email, failure: null };
  } catch (error) {
    if (!(error instanceof MailDeliveryError)) throw error;
    const { reason, response } = error;
    return { kind: 'done', to: user.email, failure: { reason, response } };
  }
}
