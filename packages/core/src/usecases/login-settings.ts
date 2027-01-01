import type { Viewer } from '../domain/note.js';
import { emailDomain } from '../domain/session.js';
import type {
  Clock,
  LoginSettings,
  SettingGroupRepository,
  UserRepository,
} from '../ports/index.js';
import { isAdmin } from './admin.js';
import { type SsoSettingsDeps, usesSso } from './current-sso.js';

/** ログインの設定の初期値（環境変数でも画面でも決めていないとき） */
const INITIAL_LOGIN_SETTINGS: LoginSettings = {
  emailDomains: [],
  requireApproval: false,
  emailGuide: '',
};

/** 環境変数で決められる項目 */
const ENV_KEYS = ['emailDomains', 'requireApproval'] as const;
/** 環境変数で決めたログインの設定 */
export type LoginEnv = Partial<Pick<LoginSettings, (typeof ENV_KEYS)[number]>>;

/** ログインの設定を読むのに要るもの */
export interface LoginSettingsDeps {
  settingGroups: SettingGroupRepository;
  /** 環境変数で決めたログインの設定。ある項目は画面の設定より優先し、画面では変えられない */
  loginEnv: LoginEnv;
}

/** 環境変数で決めた項目、管理画面で決めた項目（stored）、初期値の順に優先する */
const effective = (
  stored: LoginSettings | null,
  { loginEnv }: LoginSettingsDeps,
): LoginSettings => ({
  ...INITIAL_LOGIN_SETTINGS,
  ...stored,
  ...loginEnv,
});

/** いま効いているログインの設定 */
export const loginSettings = async (deps: LoginSettingsDeps): Promise<LoginSettings> =>
  effective(await deps.settingGroups.get('login'), deps);

/** 環境変数で決めていて、画面では変えられない項目 */
const managedKeys = ({ loginEnv }: LoginSettingsDeps) =>
  ENV_KEYS.filter((key) => loginEnv[key] !== undefined);

/** コードのログインを受け付ける相手を決めるもの */
export interface CodeLoginDeps {
  /** 最初の管理者にする人のアドレス（設定 ADMIN_EMAILS） */
  adminEmails: ReadonlySet<string>;
}

/**
 * メールのコードのログインを使うか。ドメインを決めておらず、SSO があるときだけ止める（SSO だけの運用）。
 * SSO もないときに止めないのは、入れたばかりで何も設定していないアプリに、最初の管理者（ADMIN_EMAILS）が入って設定できるようにするため
 */
export const usesCodeLogin = (settings: LoginSettings, sso: boolean): boolean =>
  settings.emailDomains.length > 0 || !sso;

/** email（normalizeEmail でまとめたもの）の人が、コードでログインしてよいか。ADMIN_EMAILS の人は、ドメインによらずログインできる */
export function admitsCodeLogin(
  settings: LoginSettings,
  deps: CodeLoginDeps,
  email: string,
  /** SSO を使うか */
  sso: boolean,
): boolean {
  const domain = emailDomain(email);
  if (domain === null || !usesCodeLogin(settings, sso)) return false;
  return settings.emailDomains.includes(domain) || deps.adminEmails.has(email);
}

/** email の人が、いまの設定でコードを使ってログインしてよいか。SSO の設定は、答えが変わるときだけ読む */
export async function admitsCodeLoginNow(
  deps: LoginSettingsDeps & CodeLoginDeps & SsoSettingsDeps,
  email: string,
): Promise<boolean> {
  const settings = await loginSettings(deps);
  const sso = settings.emailDomains.length === 0 && (await usesSso(deps));
  return admitsCodeLogin(settings, deps, email, sso);
}

/** SSO がなく、ログインの設定が settings のとき、操作した管理者が次からもログインできるか */
export async function canStillLogIn(
  deps: CodeLoginDeps & { users: UserRepository },
  viewer: Viewer,
  settings: LoginSettings,
): Promise<boolean> {
  const user = await deps.users.findById(viewer.userId);
  return user !== null && admitsCodeLogin(settings, deps, user.email, false);
}

/** ログインできる人がいるか。ドメインも SSO も ADMIN_EMAILS も決めていなければ、管理画面を開いて決められる人もいない */
export const anyoneCanLogin = (
  { emailDomains }: LoginSettings,
  { adminEmails }: CodeLoginDeps,
  sso: boolean,
): boolean => emailDomains.length > 0 || sso || adminEmails.size > 0;

/** 管理画面で見るログインの設定。managedByEnv は、環境変数で決めていて画面では変えられない項目 */
export interface LoginSettingsView {
  settings: LoginSettings;
  managedByEnv: (keyof LoginEnv)[];
}

const viewOf = (settings: LoginSettings, deps: LoginSettingsDeps): LoginSettingsView => ({
  settings,
  managedByEnv: managedKeys(deps),
});

export async function getLoginSettings(
  deps: LoginSettingsDeps,
  viewer: Viewer,
): Promise<LoginSettingsView | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return viewOf(await loginSettings(deps), deps);
}

const sameDomains = (a: LoginSettings, b: LoginSettings) =>
  JSON.stringify(a.emailDomains) === JSON.stringify(b.emailDomains);
const sameSettings = (a: LoginSettings, b: LoginSettings) =>
  sameDomains(a, b) && a.requireApproval === b.requireApproval && a.emailGuide === b.emailGuide;

/**
 * - changed: base を見たあとにほかの管理者が変えていて、何も変えなかった。current はいまの設定
 * - managed_by_env: 環境変数で決めた項目を変えようとした
 * - own_login_blocked: 変えると、変える本人が次からログインできなくなる
 */
export type LoginSettingsUpdateResult =
  | { kind: 'saved'; view: LoginSettingsView }
  | { kind: 'changed'; current: LoginSettingsView }
  | { kind: 'managed_by_env' }
  | { kind: 'own_login_blocked' }
  | { kind: 'forbidden' };

/**
 * ログインの設定を next に変える。base は変える人が見ていた設定で、全体設定（updateSiteSettings）と同じく、いまの設定と照合する。
 * 変えた本人が締め出されるドメインの変更は断る。SSO があれば、コードを止めても SSO で入れるので断らない
 */
export async function updateLoginSettings(
  deps: LoginSettingsDeps &
    CodeLoginDeps &
    SsoSettingsDeps & { users: UserRepository; clock: Clock },
  viewer: Viewer,
  next: LoginSettings,
  base: LoginSettings,
): Promise<LoginSettingsUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const stored = await deps.settingGroups.get('login');
  const current = effective(stored, deps);
  if (sameSettings(current, next)) return { kind: 'saved', view: viewOf(current, deps) };
  if (!sameSettings(current, base)) return { kind: 'changed', current: viewOf(current, deps) };
  if (!sameSettings({ ...next, ...deps.loginEnv }, next)) return { kind: 'managed_by_env' };
  if (!sameDomains(current, next) && !(await usesSso(deps))) {
    if (!(await canStillLogIn(deps, viewer, next))) return { kind: 'own_login_blocked' };
  }
  // 環境変数で決めた項目は、環境変数を消したときに前の画面の設定へ戻るよう、保存してあった値を残す
  const kept = { ...INITIAL_LOGIN_SETTINGS, ...stored };
  const saved = await deps.settingGroups.update(
    'login',
    { ...next, ...Object.fromEntries(managedKeys(deps).map((key) => [key, kept[key]])) },
    stored,
    {
      actorId: viewer.userId,
      action: 'settings.login_changed',
      targetId: null,
      detail: JSON.stringify(next),
      at: deps.clock.now(),
    },
  );
  if (saved) return { kind: 'saved', view: viewOf(next, deps) };
  // 読んでから書くまでの間に、ほかの管理者が変えた。いまの設定ともう一度照合する（同じ内容が先に保存されていれば、保存済みになる）
  return updateLoginSettings(deps, viewer, next, base);
}
