/**
 * 画面のログインのセッション。
 */

import type { UserRole } from './user.js';

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * ログインしてから使える期間。使っても延ばさない（NIST SP 800-63B-4 の AAL1 の目安の上限の 30 日）。
 * 通知のメールからノートを開くたびに、コードを入れ直さずに済む長さにする。代わりに通知のメールのリンクでログインさせることはしない。
 * メールを転送すると、受け取った人が本人としてログインできてしまうため
 */
export const SESSION_LIFETIME_MS = 30 * DAY_MS;

/** SSO でログインしてから使える期間。ID プロバイダーで無効にした人が残る時間を短くする。切れても、コードを入れずにログインし直せる */
export const SSO_SESSION_LIFETIME_MS = 7 * DAY_MS;

/**
 * 重要な操作（契約の recentLogin）を、もう一度ログインせずにできる時間。
 * 開いたままの端末や盗まれた Cookie だけでは、操作させないため。設定の画面で試しながら直す間は、聞き直さない長さにする
 */
export const RECENT_LOGIN_MS = 15 * 60 * 1000;

/** 保存されているセッション。秘密の値は持たない */
export interface LoginSession {
  id: string;
  user: { id: string; role: UserRole; disabled: boolean };
  expiresAt: Date;
  /** 本人だと確かめた時刻（コードかリンクでログインしたか、ID プロバイダーが本人に入力させた時刻）。分からなければ null */
  confirmedAt: Date | null;
}

/** 使えるセッションか。期限（expiresAt ちょうどから使えない）が切れていない、持ち主が無効でない */
export function isSessionUsable(session: LoginSession, now: Date): boolean {
  return !session.user.disabled && now < session.expiresAt;
}

/** confirmedAt に本人だと確かめてから、重要な操作をしてよい時間が過ぎていないか。分からなければ、過ぎたことにする */
export function isRecentlyConfirmed(confirmedAt: Date | null, now: Date): boolean {
  return confirmedAt !== null && now.getTime() - confirmedAt.getTime() < RECENT_LOGIN_MS;
}

/** ログインのコードと、サーバーで発行する 1 回限りのログインのリンクが使える期間（NIST SP 800-63B-4 の上限の 10 分） */
export const LOGIN_CODE_LIFETIME_MS = 10 * 60 * 1000;

/**
 * ログインの回数制限。コードを送るのは受信箱（mailboxOf）ごとに窓（最初の送信から LOGIN_CODE_SEND_WINDOW_MS）の間に
 * LOGIN_CODE_SEND_LIMIT 回まで、照合はアドレスごとに窓（最初の照合から LOGIN_CODE_CHECK_WINDOW_MS）の間に LOGIN_CODE_CHECK_LIMIT 回まで。
 * 照合はログインできたら数え直す。照合の上限で、6 桁のコードを 1 年当て続けても 3,650 回しか試せない
 */
export const LOGIN_CODE_SEND_LIMIT = 5;
export const LOGIN_CODE_SEND_WINDOW_MS = 15 * 60 * 1000;
export const LOGIN_CODE_CHECK_LIMIT = 10;
export const LOGIN_CODE_CHECK_WINDOW_MS = DAY_MS;

/**
 * 入力されたメールアドレスを一つの書き方にまとめる。前後の空白を除き、全角半角をそろえ（NFKC）、小文字にする。
 * 多くのメールサーバーはアドレスの大文字と小文字を区別しないので、その違いで別の人や別の回数にしない
 */
export function normalizeEmail(input: string): string {
  return input.normalize('NFKC').trim().toLowerCase();
}

/**
 * ログインのメールアドレスとして受け付ける形。@ は 1 つ、前は英数字と ._%+- だけ、後ろは点で区切った 2 つ以上のラベル。
 * 宛先を分ける記号（, ;）・空白・引用・山かっこを入れさせないのは、送信でほかの宛先に分かれないようにするため。
 * ドメインの形は、契約の emailDomainInput と同じにする
 */
const EMAIL_SHAPE = /^[a-z0-9._%+-]+@((?:[a-z0-9-]+\.)+[a-z0-9-]+)$/;

/** 同じ受信箱に届くアドレスをまとめた名前。+ から後ろは、多くのメールサーバーが受信箱の区別に使わない。送る回数を数えるのと、無効にした人が別名のアドレスで入れないようにするのに使う */
export function mailboxOf(email: string): string {
  return email.replace(/\+[^@]*/, '');
}

/** normalizeEmail でまとめたアドレスのドメイン（@ より後ろ）。受け付ける形でなければ null */
export function emailDomain(email: string): string | null {
  return EMAIL_SHAPE.exec(email)?.[1] ?? null;
}

/**
 * カンマ区切りのメールアドレス・ドメイン・ホストの設定（ADMIN_EMAILS・LOGIN_EMAIL_DOMAINS・OUTBOUND_ALLOWED_HOSTS）を、
 * normalizeEmail でまとめたアドレスと比べられるよう、同じくまとめた集合にする。空の項目は捨てる
 */
export function parseAddressList(value: string | undefined): ReadonlySet<string> {
  return new Set(
    // 区切る前にまとめるので、全角のカンマでも区切れる
    normalizeEmail(value ?? '')
      .split(',')
      .map((item) => item.trim())
      .filter((item) => item !== ''),
  );
}
