import { type Locale, mailLocale } from '../domain/locale.js';
import { MailNotConfiguredError } from '../domain/mail-server.js';
import { type MailTemplates, renderMail } from '../domain/mail-template.js';
import type { Viewer } from '../domain/note.js';
import {
  emailDomain,
  isRecentlyConfirmed,
  isSessionUsable,
  LOGIN_CODE_CHECK_LIMIT,
  LOGIN_CODE_CHECK_WINDOW_MS,
  LOGIN_CODE_LIFETIME_MS,
  LOGIN_CODE_SEND_LIMIT,
  LOGIN_CODE_SEND_WINDOW_MS,
  mailboxOf,
  normalizeEmail,
  SESSION_LIFETIME_MS,
  SSO_SESSION_LIFETIME_MS,
} from '../domain/session.js';
import {
  type AuditLogRepository,
  type Clock,
  type LoginAttemptRepository,
  type LoginCodeRepository,
  type Mail,
  type Mailer,
  type SessionRepository,
  type SignInOptions,
  type SsoAccount,
  type SsoIdentity,
  SsoLinkUnconfirmedError,
  type User,
  type UserRepository,
} from '../ports/index.js';
import { mailTemplates } from './current-mail-templates.js';
import { type SsoSettingsDeps, usesSsoIssuer } from './current-sso.js';
import {
  admitsCodeLoginNow,
  type CodeLoginDeps,
  type LoginSettingsDeps,
  loginSettings,
} from './login-settings.js';
import { sendIfConfigured } from './send-if-configured.js';

/**
 * ログインのコードを頼んだ結果。
 * - sent: コードを作った。challenge はコードを頼んだブラウザーの Cookie に入れる秘密の値
 *   （無効だと断るアドレス（isDisabledAccount）には、コードの代わりに無効だと知らせるメールを送って同じ結果を返し、無効かどうかを知らせない）
 * - domain_not_allowed: ログインを許すドメイン（loginSettings）のアドレスでも ADMIN_EMAILS のアドレスでもないか、受け付ける形のアドレスでない。
 *   guide は管理者が決めた案内で、どのアドレスでも同じ（アカウントがあるかを知らせない）。決めていなければ空
 * - throttled: 同じ受信箱（mailboxOf）に送りすぎたので送らなかった。retryAt から頼める
 */
export type LoginCodeRequestResult =
  | { kind: 'sent'; challenge: string; expiresAt: Date }
  | { kind: 'domain_not_allowed'; guide: string }
  | { kind: 'throttled'; retryAt: Date };

/** ログインのコードか、SSO のアカウントをつなぐ前に本人か確かめるコードのメール */
function codeMail(
  kind: 'login_code' | 'sso_link_code',
  to: string,
  code: string,
  locale: Locale,
  templates: MailTemplates,
): Mail {
  const minutes = String(LOGIN_CODE_LIFETIME_MS / 60_000);
  return { to, ...renderMail(kind, locale, { code, minutes }, templates) };
}

/**
 * 無効だと断るアドレス（isDisabledAccount）に、コードの代わりに送るメール。
 * 何も送らないと、応答の速さや SMTP の障害時の応答で、だれが無効かが外から分かってしまう
 */
export function disabledAccountMail(to: string, locale: Locale, templates: MailTemplates): Mail {
  return { to, ...renderMail('login_disabled', locale, {}, templates) };
}

/** 承認を待っている人がいると管理者に知らせるメール */
export function approvalRequestMail(
  to: string,
  email: string,
  locale: Locale,
  templates: MailTemplates,
): Mail {
  return { to, ...renderMail('approval_request', locale, { email }, templates) };
}

/**
 * メールアドレスにログインのコードを送る。リンクでなくコードにするのは、メールを守る製品が届いたリンクを先に開き、1 回限りのリンクを使ってしまうため。
 * 回数は送り元の IP アドレスでは数えない。API に届く送り元は画面のサーバーで、転送のヘッダーは偽れるため。
 * そのため、ほかの人のアドレスで間違え続けて、その人のログインを上限の時間だけ止められるが、受け入れている。
 * 許可していないドメインを断ると、ADMIN_EMAILS のアドレスかどうかが外から分かるが、送ったと答えるとドメインの設定の誤りに気づけないので、断る。
 * アドレスをまとめてドメインを確かめ、送る回数を数えてから、コードを作って送る（数えてから送るので、同時の要求も上限を抜けない）。
 * 断った分と送れなかった分は、数えたのを取り消す。メールサーバーが止まっていただけの人を、直ったあとも待たせないため。
 * メールは本人が選んだ言語で書き、選んでいなければ locale（コードを頼んだ画面の言語）で書く
 */
export async function requestLoginCode(
  deps: SendCodeDeps & CodeLoginDeps & LoginSettingsDeps & SsoSettingsDeps,
  input: string,
  locale?: Locale,
): Promise<LoginCodeRequestResult> {
  const email = normalizeEmail(input);
  const settings = await loginSettings(deps);
  if (!(await admitsCodeLoginNow(deps, settings, email))) {
    return { kind: 'domain_not_allowed', guide: settings.emailGuide };
  }
  return sendCode(deps, email, { ...(locale && { locale }) });
}

/** コードを作ってメールで送るのに要るもの */
interface SendCodeDeps extends LoginSettingsDeps {
  adminEmails: ReadonlySet<string>;
  users: UserRepository;
  loginCodes: LoginCodeRepository;
  loginAttempts: LoginAttemptRepository;
  mailer: Mailer;
  clock: Clock;
}

/**
 * 送る回数を数えてから、コードを作って送る。sso を渡すと、その ID を email の人につなぐ前に本人か確かめるコードにする。
 * つなぐコードは SSO で確かめた人にだけ送るので、だれでも頼めるログインのコードとは別に数える
 * （ほかの人がログインのコードの上限を使い切っても、SSO でつなげる）
 */
async function sendCode(
  deps: SendCodeDeps,
  email: string,
  { locale, sso }: { locale?: Locale; sso?: SsoIdentity },
): Promise<Exclude<LoginCodeRequestResult, { kind: 'domain_not_allowed' }>> {
  const now = deps.clock.now();
  const key = `${sso ? 'link-send' : 'send'}:${mailboxOf(email)}`;
  const attempt = await deps.loginAttempts.hit(
    key,
    now,
    new Date(now.getTime() + LOGIN_CODE_SEND_WINDOW_MS),
  );
  if (attempt.count > LOGIN_CODE_SEND_LIMIT) {
    await deps.loginAttempts.undo(key, attempt.expiresAt);
    return { kind: 'throttled', retryAt: attempt.expiresAt };
  }

  try {
    const expiresAt = new Date(now.getTime() + LOGIN_CODE_LIFETIME_MS);
    const { challenge, code } = await deps.loginCodes.issue(email, expiresAt, sso);
    const [user, templates] = await Promise.all([
      deps.users.findByEmail(email),
      mailTemplates(deps),
    ]);
    const disabled = await isDisabledAccount(deps, email, user);
    const language = mailLocale(user, locale);
    await deps.mailer.send(
      disabled
        ? disabledAccountMail(email, language, templates)
        : codeMail(sso ? 'sso_link_code' : 'login_code', email, code, language, templates),
    );
    return { kind: 'sent', challenge, expiresAt };
  } catch (error) {
    await deps.loginAttempts.undo(key, attempt.expiresAt);
    throw error;
  }
}

/**
 * このアドレスでのログインを、無効なアカウントとして断るか。user はアドレスの人（いなければ null）。
 * まだいない人と承認待ちの人は、同じ受信箱（mailboxOf）に無効な人がいれば断る。受信箱を読める本人が、+ を付けた別名で新しいユーザーになるため。
 * それ以外の人は、管理者がその人として見て決めた状態に従う。
 * ADMIN_EMAILS のアドレスは、サーバーを動かす人が選んだものなので、受信箱では断らない（別のアドレスで管理者に戻れるように）
 */
async function isDisabledAccount(
  deps: { users: Pick<UserRepository, 'hasDisabledIn'>; adminEmails: ReadonlySet<string> },
  email: string,
  user: User | null,
): Promise<boolean> {
  if (user !== null && (user.disabled || !user.pending)) return user.disabled;
  return !deps.adminEmails.has(email) && (await deps.users.hasDisabledIn(mailboxOf(email)));
}

/**
 * ログインの結果。
 * - ok: セッションを作った
 * - failed: コードが違う、切れている、ほかのブラウザーで頼んだ、頼んだあとにドメインを許さなくなったか SSO をやめた、確かめたあとに管理者が一括で失効させた、またはアカウントが無効
 * - pending: コードは合ったが、管理者の承認を待っている（初回の承認の設定）。セッションは作らない
 * - throttled: 同じアドレスの照合が多すぎるので照合しなかった。retryAt から試せる
 */
export type LoginResult =
  | { kind: 'ok'; secret: string; expiresAt: Date; user: User }
  | { kind: 'failed' }
  | { kind: 'pending' }
  | { kind: 'throttled'; retryAt: Date };

/**
 * 画面のログイン。コードを頼んだブラウザーの秘密の値（challenge）でコードを探し、照合の回数を数えてから照合する。
 * 合えば、そのアドレスの人のセッションを作る（startSession）。locale はログインの前に選んだ言語。
 * SSO のアカウントをつなぐためのコード（loginWithSso）なら、つないでから作る。SSO で確かめたあとにだけ送るので、コードのログインを許さない設定でも通す。
 * 上限を超えたときは、だれかがその人になろうとしているかもしれないので、窓ごとに 1 回だけ監査ログに残す。
 * いない人のアドレスは残さない（守るアカウントがなく、試すアドレスを変えるだけで記録を増やせてしまう）
 */
export async function login(
  deps: StartSessionDeps & {
    loginCodes: LoginCodeRepository;
    loginAttempts: LoginAttemptRepository;
    auditLogs: Pick<AuditLogRepository, 'add'>;
  } & SsoSettingsDeps &
    CodeLoginDeps,
  challenge: string,
  code: string,
  locale?: Locale,
): Promise<LoginResult> {
  const now = deps.clock.now();
  const requested = await deps.loginCodes.find(challenge, now);
  if (requested === null) return { kind: 'failed' };
  const { email, sso } = requested;
  const admitsCode = await admitsCodeLoginNow(deps, await loginSettings(deps), email);
  // コードを送ったあとに、管理者がドメインを外したか、SSO をやめたか替えたかもしれない
  const admitted = sso === null ? admitsCode : await usesSsoIssuer(deps, sso.issuer);
  if (!admitted) return { kind: 'failed' };
  // つなぐコードを別に数えるわけは sendCode のとおり
  const key = `${sso ? 'link-check' : 'check'}:${email}`;
  const attempt = await deps.loginAttempts.hit(
    key,
    now,
    new Date(now.getTime() + LOGIN_CODE_CHECK_WINDOW_MS),
  );
  if (attempt.count > LOGIN_CODE_CHECK_LIMIT) {
    if (attempt.count === LOGIN_CODE_CHECK_LIMIT + 1) {
      try {
        await recordLoginBlocked(deps, email, now);
      } catch (error) {
        // 数えたままにすると次は上限 + 2 回目になり、この窓では二度と残せない
        await deps.loginAttempts.undo(key, attempt.expiresAt);
        throw error;
      }
    }
    return { kind: 'throttled', retryAt: attempt.expiresAt };
  }
  const accessGeneration = await deps.users.accessGeneration(email);
  if ((await deps.loginCodes.consume(challenge, code, now)) === null) return { kind: 'failed' };

  const result = await startSession(deps, email, now, accessGeneration, {
    // SSO だけにした構成では、メールのコードを重要な操作の前の本人確認にも使わせない
    confirmedAt: admitsCode ? now : null,
    ...(sso && { sso, linkConfirmed: true }),
    ...(locale && { locale }),
  });
  if (result.kind !== 'ok' && result.kind !== 'pending') return { kind: 'failed' };
  // コードは合ったので、承認待ちでも数え直す
  await deps.loginAttempts.clear(key);
  return result;
}

async function recordLoginBlocked(
  deps: { users: Pick<UserRepository, 'findByEmail'>; auditLogs: Pick<AuditLogRepository, 'add'> },
  email: string,
  at: Date,
) {
  const target = await deps.users.findByEmail(email);
  if (target === null) return;
  await deps.auditLogs.add({
    actorId: null,
    action: 'user.login_blocked',
    targetId: target.id,
    detail: null,
    at,
  });
}

/** 1 回限りのログインのリンクで入れる人か。ADMIN_EMAILS の人か、いまの管理者だけで、無効の人と承認待ちの人は入れない（ADMIN_EMAILS の人は承認を待たない） */
function admitsLoginLink(
  user: User | null,
  email: string,
  adminEmails: ReadonlySet<string>,
): boolean {
  if (user?.disabled || emailDomain(email) === null) return false;
  return adminEmails.has(email) || (user?.role === 'admin' && !user.pending);
}

/**
 * サーバーで発行する、1 回限りのログインのリンクの秘密の値を作る。
 * メールも SSO も使えないときに、管理者が入って設定するためのもの。サーバーで動かすコマンドだけが呼び、API からは発行できない。
 * 発行できない人なら null
 */
export async function issueLoginLink(
  deps: {
    users: UserRepository;
    loginCodes: LoginCodeRepository;
    clock: Clock;
    adminEmails: ReadonlySet<string>;
  },
  input: string,
): Promise<string | null> {
  const email = normalizeEmail(input);
  const user = await deps.users.findByEmail(email);
  if (!admitsLoginLink(user, email, deps.adminEmails)) return null;
  return deps.loginCodes.issueLink(
    email,
    new Date(deps.clock.now().getTime() + LOGIN_CODE_LIFETIME_MS),
  );
}

/**
 * リンクの秘密の値でログインする。秘密の値は推測できないので、回数は数えない。
 * サーバーを扱える人ならだれのリンクでも作れるので、使ったことを監査ログに残し、残せなければログインさせない。
 * 使えないリンクか、発行したあとに無効になった人・管理者でなくなった人か、確かめたあとに管理者が一括で失効させたなら null
 */
export async function loginWithLink(
  deps: StartSessionDeps & {
    loginCodes: LoginCodeRepository;
    auditLogs: Pick<AuditLogRepository, 'add'>;
  },
  token: string,
  locale?: Locale,
): Promise<{ secret: string; expiresAt: Date; user: User } | null> {
  const now = deps.clock.now();
  const email = await deps.loginCodes.findLink(token, now);
  if (email === null) return null;
  const accessGeneration = await deps.users.accessGeneration(email);
  if ((await deps.loginCodes.consumeLink(token, now)) === null) return null;
  if (!admitsLoginLink(await deps.users.findByEmail(email), email, deps.adminEmails)) return null;
  const result = await startSession(deps, email, now, accessGeneration, {
    confirmedAt: now,
    ...(locale && { locale }),
  });
  if (result.kind !== 'ok') return null;
  await deps.auditLogs.add({
    actorId: result.user.id,
    action: 'user.login_link_used',
    targetId: result.user.id,
    detail: null,
    at: now,
  });
  return result;
}

/** ログインした人が決まったあとの処理に要るもの */
interface StartSessionDeps extends LoginSettingsDeps {
  users: UserRepository;
  sessions: SessionRepository;
  mailer: Mailer;
  clock: Clock;
  /** 最初の管理者にする人のアドレス（parseAddressList で作る） */
  adminEmails: ReadonlySet<string>;
}

/**
 * 確かめたアドレスの人のユーザーを（なければ作って）セッションを作る。ログインの方式によらない後半（使える期間だけは SSO で変わる）。
 * アドレスが adminEmails（設定 ADMIN_EMAILS）にある人は、初めてのログインのときか、有効な管理者が 1 人もいないときだけ管理者にする。
 * 最初の管理者を決めるためのもので、そのあとの役割は管理画面が正しい（いつも管理者に戻すと、外した人や、そのアドレスを手に入れた人が管理者になれてしまう）。
 * requireApproval なら、初めての人（adminEmails にある人を除く）は承認待ちで作ってセッションを作らず、有効な管理者に知らせる。
 * requireApproval でなくなったら、承認待ちの人は次のログインで承認する
 */
async function startSession(
  deps: StartSessionDeps,
  email: string,
  now: Date,
  /** ログインの手段を確かめる前に読んだ、一括の失効の回数。そのあとに失効していれば入れない */
  accessGeneration: number,
  /** confirmedAt は本人だと確かめた時刻、linkConfirmed は sso の人が email の人だと確かめたか。ほかは signIn と同じ */
  {
    confirmedAt,
    linkConfirmed,
    ...options
  }: { confirmedAt: Date | null; linkConfirmed?: boolean } & Omit<
    SignInOptions,
    'pending' | 'admin' | 'linkConfirmedAt'
  >,
): Promise<
  | { kind: 'ok'; secret: string; expiresAt: Date; user: User }
  | { kind: 'disabled' }
  | { kind: 'pending' }
  /** 手段を確かめたあとに、管理者が一括で失効させた */
  | { kind: 'revoked' }
  /** SSO の ID を紐付けるには、本人がその人だと確かめる必要がある */
  | { kind: 'link_unconfirmed' }
> {
  const { requireApproval } = await loginSettings(deps);
  const listedAdmin = deps.adminEmails.has(email);
  const mustWait = requireApproval && !listedAdmin;
  const existing = await deps.users.findByEmail(email);
  if (await isDisabledAccount(deps, email, existing)) return { kind: 'disabled' };
  // 知らせてから作る。だれにも知らせられなければ作らないので、次の試行でまた知らせる。
  // 送れない管理者のアドレス（利用を終了した人など）が 1 つあっても止まらないよう、1 人にでも届けば作る。
  // 有効な管理者がいなければ知らせずに作る（止めるとだれも登録できない。管理者は一覧で承認できる）
  if (mustWait && existing === null) {
    const [admins, templates] = await Promise.all([
      deps.users.activeAdminContacts(),
      mailTemplates(deps),
    ]);
    const results = await Promise.allSettled(
      admins.map((admin) =>
        sendIfConfigured(
          deps.mailer,
          approvalRequestMail(admin.email, email, mailLocale(admin), templates),
        ),
      ),
    );
    const failure = results.find((r) => r.status === 'rejected');
    if (failure !== undefined && results.every((r) => r.status === 'rejected')) {
      throw failure.reason;
    }
  }
  const signedIn = await deps.users
    .signIn(email, now, {
      pending: mustWait,
      admin: listedAdmin,
      ...(linkConfirmed && { linkConfirmedAt: accessGeneration }),
      ...options,
    })
    .catch((error) => {
      if (error instanceof SsoLinkUnconfirmedError) return null;
      throw error;
    });
  if (signedIn === null) return { kind: 'link_unconfirmed' };
  let user = signedIn;
  if (user.disabled) return { kind: 'disabled' };
  if (user.pending) {
    if (mustWait) return { kind: 'pending' };
    // 設定による承認（操作した人なし）なので actor_not_admin にはならない
    const approved = await deps.users.approve(user.id, {
      actorId: null,
      action: 'user.approved',
      targetId: user.id,
      detail: null,
      at: now,
    });
    if (approved === null || approved === 'actor_not_admin' || approved.disabled) {
      return { kind: 'disabled' };
    }
    user = approved;
  }
  if (
    listedAdmin &&
    user.role !== 'admin' &&
    (await deps.users.activeAdminContacts()).length === 0
  ) {
    // 設定による変更（操作した人なし）なので actor_not_admin にはならない
    const promoted = await deps.users.setRole(user.id, 'admin', {
      actorId: null,
      action: 'user.role_changed',
      targetId: user.id,
      detail: 'admin',
      at: now,
    });
    if (promoted !== null && promoted !== 'actor_not_admin') user = promoted;
  }
  const lifetime = options.sso ? SSO_SESSION_LIFETIME_MS : SESSION_LIFETIME_MS;
  const expiresAt = new Date(now.getTime() + lifetime);
  const secret = await deps.sessions.create({
    userId: user.id,
    createdAt: now,
    expiresAt,
    confirmedAt,
    accessGeneration,
  });
  if (secret === null) return { kind: 'revoked' };
  return { kind: 'ok', secret, expiresAt, user };
}

/**
 * SSO のログインの結果。
 * - ok: セッションを作った
 * - unconfirmed: 重要な操作の前の本人確認なのに、ID プロバイダーが、いま本人を確かめたと知らせなかった。または、途中で管理者がアクセスを一括で失効させた
 * - email_unusable: 初めての SSO のログインで、アドレスが届かないか、信用できないか、受け付ける形でない
 * - disabled: アカウントが無効
 * - pending: 管理者の承認を待っている（初回の承認の設定）
 * - link_code: 同じアドレスのユーザーがもういるので、つなぐ前に本人か確かめるコードを送った。
 *   challenge は Cookie に入れ、コードと一緒に login に渡す
 * - link_throttled: そのコードを送りすぎたので送らなかった
 * - link_without_mail: メールの設定がなく、そのコードを送れない
 */
export type SsoLoginResult =
  | { kind: 'ok'; secret: string; expiresAt: Date; user: User }
  | { kind: 'unconfirmed' }
  | { kind: 'email_unusable' }
  | { kind: 'disabled' }
  | { kind: 'pending' }
  | { kind: 'link_code'; challenge: string }
  | { kind: 'link_throttled' }
  | { kind: 'link_without_mail' };

/**
 * ID プロバイダーが確かめた人でログインする。
 * 人は発行者と ID の組で見分け、アドレスは初めての SSO のログインで、いるユーザーにつなぐか新しく作るときにだけ使う。
 * 氏名は新しく作るユーザーの表示名にだけ使い、その後の変更は追わない。
 * だれを入れるかは ID プロバイダーが決めるので、コードのログインを許すドメインでは限らない。
 * いるユーザーにつなぐ前には、その人のアドレスに送ったコードで本人か確かめる。同じアドレスというだけでつなぐと、
 * ID プロバイダーで他人のアドレスを名乗れた人が、その人のアカウントに入れてしまう。
 * メールを使わない構成でもつなげるよう、同じ人で最近ログインしたブラウザーなら、コードは求めない。
 * locale はログインの前に選んだ言語、confirm は重要な操作の前の本人確認か、session はブラウザーがいま持つセッションの秘密の値
 */
export async function loginWithSso(
  deps: StartSessionDeps &
    SendCodeDeps & {
      /** 確かめてあるかを知らせない ID プロバイダーのアドレスを信用するか（SSO の設定の trustEmail） */
      trustSsoEmail: boolean;
    },
  account: SsoAccount,
  {
    locale,
    confirm = false,
    session,
  }: { locale?: Locale; confirm?: boolean; session?: string } = {},
): Promise<SsoLoginResult> {
  const now = deps.clock.now();
  const sso = { issuer: account.issuer, subject: account.subject };
  const linked = await deps.users.findBySsoIdentity(sso);
  const email = linked?.email ?? usableSsoEmail(account, deps.trustSsoEmail);
  if (email === null) return { kind: 'email_unusable' };
  const accessGeneration = await deps.users.accessGeneration(email);
  // コードを求めずにつなげるよう、同じ人がこのブラウザーで本人だと確かめた時刻
  const bySession = linked === null ? await recentlyConfirmedAt(deps, session, email) : null;
  const linkConfirmed = bySession !== null;
  // つなぐ人をいまのセッションで確かめたなら、確かめた時刻を知らせない ID プロバイダーでも、つなぐのは止めない
  if (confirm && !linkConfirmed && !isRecentlyConfirmed(account.authenticatedAt, now)) {
    return { kind: 'unconfirmed' };
  }
  // ID プロバイダーの時計が進んでいると先の時刻になり、その分だけ長く本人確認が済んだままになる
  const byProvider =
    account.authenticatedAt !== null && account.authenticatedAt > now
      ? now
      : account.authenticatedAt;
  const result = await startSession(deps, email, now, accessGeneration, {
    sso,
    linkConfirmed,
    // 前のセッションは新しいものに替わるので、つないだせいで本人確認が済んでいないことにならないよう、新しいほうを使う
    confirmedAt:
      bySession !== null && (byProvider === null || bySession > byProvider)
        ? bySession
        : byProvider,
    ...(account.name !== null && { displayName: account.name }),
    ...(locale && { locale }),
  });
  if (result.kind === 'link_unconfirmed') return sendLinkCode(deps, email, sso, locale);
  return result.kind === 'revoked' ? { kind: 'unconfirmed' } : result;
}

/** いるユーザーに SSO のアカウントをつなぐ前に、本人か確かめるコードを送る */
async function sendLinkCode(
  deps: SendCodeDeps,
  email: string,
  sso: SsoIdentity,
  locale: Locale | undefined,
): Promise<SsoLoginResult> {
  try {
    const sent = await sendCode(deps, email, { sso, ...(locale && { locale }) });
    return sent.kind === 'sent'
      ? { kind: 'link_code', challenge: sent.challenge }
      : { kind: 'link_throttled' };
  } catch (error) {
    if (error instanceof MailNotConfiguredError) return { kind: 'link_without_mail' };
    throw error;
  }
}

/** 秘密の値のセッションが、email の人のもので、重要な操作をさせてよいほど最近に本人だと確かめたものなら、その時刻。違えば null */
async function recentlyConfirmedAt(
  deps: Pick<StartSessionDeps, 'users' | 'sessions' | 'clock'>,
  secret: string | undefined,
  email: string,
): Promise<Date | null> {
  if (secret === undefined) return null;
  const session = await deps.sessions.findBySecret(secret);
  const now = deps.clock.now();
  if (session === null || !isSessionUsable(session, now)) return null;
  if (!isRecentlyConfirmed(session.confirmedAt, now)) return null;
  return (await deps.users.findByEmail(email))?.id === session.user.id ? session.confirmedAt : null;
}

/**
 * ユーザーにつないでよいアドレスを、小文字にして返す。だめなら null。
 * 入力の書き方をそろえる normalizeEmail は使わない。別の文字（全角など）のアドレスを確かめてもらって、
 * NFKC で同じ書き方になるほかの人につながるのを防ぐため
 */
function usableSsoEmail(account: SsoAccount, trustUnstated: boolean): string | null {
  const { email, emailVerified } = account;
  if (email === null || !(emailVerified ?? trustUnstated)) return null;
  if (!/^[\x21-\x7e]+$/.test(email)) return null;
  const lower = email.toLowerCase();
  return emailDomain(lower) === null ? null : lower;
}

/** Cookie に付いてきた秘密の値でセッションを確かめ、使えれば持ち主の Viewer を返す。使えなければ null */
export async function authenticateSession(
  deps: { sessions: SessionRepository; clock: Clock },
  secret: string,
): Promise<Viewer | null> {
  const session = await deps.sessions.findBySecret(secret);
  if (session === null || !isSessionUsable(session, deps.clock.now())) return null;
  return { kind: 'session', userId: session.user.id, role: session.user.role };
}

/** 秘密の値のセッションの人を、重要な操作をさせてよいほど最近に、本人だと確かめたか */
export async function hasRecentLogin(
  deps: { sessions: SessionRepository; clock: Clock },
  secret: string,
): Promise<boolean> {
  const session = await deps.sessions.findBySecret(secret);
  return session !== null && isRecentlyConfirmed(session.confirmedAt, deps.clock.now());
}
