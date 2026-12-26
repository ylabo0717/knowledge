/**
 * SSO（OpenID Connect）の ID プロバイダーの設定。
 */

/** 管理画面で決める SSO の設定。クライアントシークレットは含まない */
export interface SsoSettings {
  /** ID プロバイダーの発行者の URL。空なら SSO を使わない */
  issuer: string;
  clientId: string;
  /** アドレスを確かめてあるかを知らせない ID プロバイダー（Entra ID など）のアドレスを信用するか */
  trustEmail: boolean;
}

/** ID プロバイダーにつなぐのに使うもの。clientSecret を含むので、ログや応答に出さない */
export interface SsoConnection {
  issuer: string;
  clientId: string;
  clientSecret: string;
}

/**
 * ID プロバイダーにつなげなかったわけ。
 * - unreachable: サーバーが見つからないか、応答がない
 * - not_provider: 応答はあったが、OpenID Connect の設定（.well-known/openid-configuration）を読めない
 * - issuer_mismatch: ID プロバイダーが名乗る発行者が、設定した URL と違う
 * - client: クライアント ID かクライアントシークレットが違う
 */
export type SsoFailureReason = 'unreachable' | 'not_provider' | 'issuer_mismatch' | 'client';

/** ID プロバイダーにつなげなかった。元のエラーは cause */
export class SsoConnectionError extends Error {
  constructor(
    readonly reason: SsoFailureReason,
    message: string,
    /** ID プロバイダーが名乗った発行者。issuer_mismatch のときだけ */
    readonly actualIssuer: string | null = null,
    cause?: unknown,
  ) {
    super(message, { cause });
  }
}
