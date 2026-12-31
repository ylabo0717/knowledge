import type { Viewer } from '../domain/note.js';
import {
  type SsoConnection,
  SsoConnectionError,
  type SsoFailureReason,
  type SsoSettings,
} from '../domain/sso-server.js';
import type { Clock, SettingGroups, UserRepository } from '../ports/index.js';
import { isAdmin } from './admin.js';
import type { SsoSettingsDeps } from './current-sso.js';
import {
  type CodeLoginDeps,
  canStillLogIn,
  type LoginSettingsDeps,
  loginSettings,
} from './login-settings.js';
import { type MailSettingsDeps, usesMail } from './mail-settings.js';
import { openSecret, type SecretNeed } from './sealed-secret.js';

type StoredSsoSettings = SettingGroups['sso'];

/** SSO の設定の初期値（環境変数でも画面でも決めていないとき）。issuer が空なので使わない */
const INITIAL_SSO_SETTINGS: SsoSettings = { issuer: '', clientId: '', trustEmail: false };

const visible = ({ sealedSecret: _, ...settings }: StoredSsoSettings): SsoSettings => settings;

const storedSecret = (stored: StoredSsoSettings | null, { ssoServer }: SsoSettingsDeps) =>
  openSecret(ssoServer.cipher, stored?.sealedSecret);

/** 管理画面で見る SSO の設定 */
export interface SsoSettingsView {
  settings: SsoSettings;
  /** クライアントシークレットを決めてあるか。シークレットそのものは見せない */
  hasSecret: boolean;
  /** 環境変数（OIDC_ISSUER など）で決めていて、画面では変えられない */
  managedByEnv: boolean;
}

const viewOf = (stored: StoredSsoSettings | null, deps: SsoSettingsDeps): SsoSettingsView => {
  const { env } = deps.ssoServer;
  if (env !== null) {
    const { issuer, clientId } = env.connection;
    const settings = { issuer, clientId, trustEmail: env.trustEmail };
    return { settings, hasSecret: true, managedByEnv: true };
  }
  return {
    settings: stored === null ? INITIAL_SSO_SETTINGS : visible(stored),
    hasSecret: Boolean(storedSecret(stored, deps)),
    managedByEnv: false,
  };
};

export async function getSsoSettings(
  deps: SsoSettingsDeps,
  viewer: Viewer,
): Promise<SsoSettingsView | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return viewOf(await deps.settingGroups.get('sso'), deps);
}

const sameClient = (a: SsoSettings, b: SsoSettings) =>
  a.issuer === b.issuer && a.clientId === b.clientId;
const sameSettings = (a: SsoSettings, b: SsoSettings) =>
  sameClient(a, b) && a.trustEmail === b.trustEmail;

/**
 * next で使うシークレット。written は打ったシークレットで、打っていなければ保存したものを使う。
 * ID プロバイダーかクライアント ID を変えたのに打っていなければ null。保存したシークレットを、別のサーバーへ送らせて読み取るのを防ぐ
 */
function secretFor(
  next: SsoSettings,
  written: string | undefined,
  stored: StoredSsoSettings | null,
  deps: SsoSettingsDeps,
): string | null {
  if (next.issuer === '') return '';
  if (written !== undefined) return written;
  if (stored === null || !sameClient(next, stored)) return null;
  return storedSecret(stored, deps) || null;
}

/** saved（いまの設定）から next に変えるか next を試すのに、クライアントシークレットを打つ必要があるか。決まりは secretFor と同じ */
export function ssoSecretNeed(
  saved: SsoSettings & Pick<SsoSettingsView, 'hasSecret' | 'managedByEnv'>,
  next: SsoSettings,
): SecretNeed {
  if (saved.managedByEnv || next.issuer === '') return 'none';
  return saved.hasSecret && sameClient(next, saved) ? 'optional' : 'required';
}

/**
 * - changed: base を見たあとにほかの管理者が変えていて、何も変えなかった。current はいまの設定
 * - managed_by_env: 環境変数で決めている
 * - secret_required: 保存したシークレットがないか、ID プロバイダーを変えたのにシークレットを打っていない
 * - mail_required: SSO をやめるとコードでログインすることになるのに、メールを送る設定がない
 * - own_login_blocked: SSO をやめると、変える本人が次からログインできなくなる
 */
export type SsoSettingsUpdateResult =
  | { kind: 'saved'; view: SsoSettingsView }
  | { kind: 'changed'; current: SsoSettingsView }
  | { kind: 'managed_by_env' }
  | { kind: 'secret_required' }
  | { kind: 'mail_required' }
  | { kind: 'own_login_blocked' }
  | { kind: 'forbidden' };

/** SSO の設定を next に変える。base は変える人が見ていた設定で、メールの設定と同じく、いまの設定と照合する */
export async function updateSsoSettings(
  deps: SsoSettingsDeps &
    MailSettingsDeps &
    LoginSettingsDeps &
    CodeLoginDeps & { users: UserRepository; clock: Clock },
  viewer: Viewer,
  next: SsoSettings,
  written: string | undefined,
  base: SsoSettings,
): Promise<SsoSettingsUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  if (deps.ssoServer.env !== null) return { kind: 'managed_by_env' };
  const stored = await deps.settingGroups.get('sso');
  const secret = secretFor(next, written, stored, deps);
  const current = viewOf(stored, deps);
  const same = sameSettings(current.settings, next);
  // もう送った内容になっていれば、もとが違っても成功にする（応答だけが届かなかった保存の送り直し）
  if (same && secret !== null && secret === storedSecret(stored, deps)) {
    return { kind: 'saved', view: current };
  }
  if (!sameSettings(current.settings, base)) return { kind: 'changed', current };
  if (secret === null) return { kind: 'secret_required' };
  if (next.issuer === '' && current.settings.issuer !== '') {
    if (!(await usesMail(deps))) return { kind: 'mail_required' };
    if (!(await canStillLogIn(deps, viewer, await loginSettings(deps)))) {
      return { kind: 'own_login_blocked' };
    }
  }
  const value = {
    ...next,
    sealedSecret: secret === '' ? null : deps.ssoServer.cipher.seal(secret),
  };
  const updated = await deps.settingGroups.update('sso', value, stored, {
    actorId: viewer.userId,
    action: 'settings.sso_changed',
    targetId: null,
    detail: JSON.stringify(next),
    at: deps.clock.now(),
  });
  if (updated) return { kind: 'saved', view: viewOf(value, deps) };
  // 読んでから書くまでの間に、ほかの管理者が変えた。いまの設定ともう一度照合する
  return updateSsoSettings(deps, viewer, next, written, base);
}

/**
 * - done: ID プロバイダーにつないでみた。failure はつなげなかったわけで、つながれば null
 * - not_configured: まだ設定していない
 */
export type SsoCheckResult =
  | { kind: 'done'; failure: { reason: SsoFailureReason; actualIssuer: string | null } | null }
  | { kind: 'not_configured' }
  | { kind: 'secret_required' }
  | { kind: 'forbidden' };

/** ID プロバイダーにつながるかを確かめる。draft があればそれを保存せずに使い、なければいま効いている設定を使う */
export async function checkSso(
  deps: SsoSettingsDeps,
  viewer: Viewer,
  draft: { settings: SsoSettings; clientSecret: string | undefined } | null,
): Promise<SsoCheckResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  let connection: SsoConnection;
  if (deps.ssoServer.env !== null) {
    connection = deps.ssoServer.env.connection;
  } else {
    const stored = await deps.settingGroups.get('sso');
    const settings = draft?.settings ?? viewOf(stored, deps).settings;
    const { issuer, clientId } = settings;
    if (issuer === '') return { kind: 'not_configured' };
    const clientSecret = secretFor(settings, draft?.clientSecret, stored, deps);
    if (clientSecret === null) return { kind: 'secret_required' };
    connection = { issuer, clientId, clientSecret };
  }
  try {
    await deps.ssoServer.connector.check(connection);
    return { kind: 'done', failure: null };
  } catch (error) {
    if (!(error instanceof SsoConnectionError)) throw error;
    const { reason, actualIssuer } = error;
    return { kind: 'done', failure: { reason, actualIssuer } };
  }
}
