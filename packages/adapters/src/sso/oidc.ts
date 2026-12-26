import {
  type SsoAccount,
  type SsoConnection,
  SsoConnectionError,
  type SsoConnector,
  type SsoFailureReason,
  type SsoProvider,
  type SsoSettingsDeps,
} from '@knowledge/core';
import * as client from 'openid-client';
import { type Env, flagFromEnv, httpUrlFromEnv, requiredFromEnv } from '../env.js';

/** 接続先と署名の鍵は {issuer}/.well-known/openid-configuration から取る */
export interface OidcConfig extends SsoConnection {
  /** ID プロバイダーから戻る URL。ID プロバイダーに登録したものと同じにする */
  redirectUri: string;
}

/** ID プロバイダーの応答を待つ上限（秒）。ログインの画面で待たせすぎないようにする */
const TIMEOUT_SECONDS = 10;

/** 環境変数（OIDC_ISSUER・OIDC_CLIENT_ID・OIDC_CLIENT_SECRET・OIDC_TRUST_EMAIL）で決めた ID プロバイダー。OIDC_ISSUER がなければ null で、管理画面で決める */
export function ssoServerFromEnv(env: Env): SsoSettingsDeps['ssoServer']['env'] {
  if (!env.OIDC_ISSUER) return null;
  return {
    connection: {
      issuer: httpUrlFromEnv(env, 'OIDC_ISSUER'),
      clientId: requiredFromEnv(env, 'OIDC_CLIENT_ID'),
      clientSecret: requiredFromEnv(env, 'OIDC_CLIENT_SECRET'),
    },
    trustEmail: flagFromEnv(env, 'OIDC_TRUST_EMAIL') ?? false,
  };
}

/** begin から finish まで、ログインを始めたブラウザーが持つ値 */
interface Checks {
  state: string;
  nonce: string;
  codeVerifier: string;
}

/** OpenID Connect（認可コードフローと PKCE）の ID プロバイダー。Entra ID・Keycloak など、製品によらず同じ手順でつなぐ */
export class OidcSsoProvider implements SsoProvider {
  private discovered: Promise<client.Configuration> | null = null;

  constructor(private readonly config: OidcConfig) {}

  async begin({ confirm }: { confirm: boolean }): Promise<{ url: string; secret: string }> {
    const configuration = await this.configuration();
    const checks: Checks = {
      state: client.randomState(),
      nonce: client.randomNonce(),
      codeVerifier: client.randomPKCECodeVerifier(),
    };
    const url = client.buildAuthorizationUrl(configuration, {
      redirect_uri: this.config.redirectUri,
      scope: 'openid email profile',
      state: checks.state,
      nonce: checks.nonce,
      code_challenge: await client.calculatePKCECodeChallenge(checks.codeVerifier),
      code_challenge_method: 'S256',
      // max_age を付けると、確かめた時刻（auth_time）が必ず返る（OpenID Connect Core 3.1.2.1）
      ...(confirm && { prompt: 'login', max_age: '0' }),
    });
    return { url: url.href, secret: JSON.stringify(checks) };
  }

  async finish(query: string, secret: string): Promise<SsoAccount> {
    const configuration = await this.configuration();
    const checks = JSON.parse(secret) as Checks;
    const url = new URL(this.config.redirectUri);
    url.search = query;
    const tokens = await client.authorizationCodeGrant(configuration, url, {
      expectedState: checks.state,
      expectedNonce: checks.nonce,
      pkceCodeVerifier: checks.codeVerifier,
      idTokenExpected: true,
    });
    const claims = tokens.claims();
    if (claims === undefined) throw new Error('ID プロバイダーが ID トークンを返さなかった');
    // アドレスを ID トークンに入れず、ユーザー情報の API だけで返す ID プロバイダーもある（OpenID Connect Core 5.4）
    const source =
      claims.email === undefined && configuration.serverMetadata().userinfo_endpoint
        ? await client.fetchUserInfo(configuration, tokens.access_token, claims.sub)
        : claims;
    // 氏名は飾りの項目なので、氏名のためだけにユーザー情報の API を呼んでログインを遅くしない
    const name = source.name ?? claims.name;
    return {
      issuer: claims.iss,
      subject: claims.sub,
      email: typeof source.email === 'string' ? source.email : null,
      emailVerified: toBoolean(source.email_verified),
      name: typeof name === 'string' ? name : null,
      authenticatedAt: claims.auth_time === undefined ? null : new Date(claims.auth_time * 1000),
    };
  }

  /**
   * 設定が使えるかを確かめる。クライアントシークレットは、でたらめなコードを引き換えてみて、断られたわけで見分ける。
   * わけをはっきり返さない ID プロバイダーでは、違っていても分からないまま通る
   */
  async check(): Promise<void> {
    try {
      const configuration = await this.configuration();
      await client.genericGrantRequest(configuration, 'authorization_code', {
        code: client.randomState(),
        redirect_uri: this.config.redirectUri,
        code_verifier: client.randomPKCECodeVerifier(),
      });
    } catch (error) {
      if (error instanceof client.WWWAuthenticateChallengeError || isClientRefused(error)) {
        throw new SsoConnectionError(
          'client',
          'ID プロバイダーが、クライアント ID かクライアントシークレットを断った',
          null,
          error,
        );
      }
      // コードを断ったのなら、つながっていて、クライアントは通っている
      if (!(error instanceof client.ResponseBodyError)) throw connectionError(error);
    }
  }

  /** ID プロバイダーの情報。最初のログインで取り、覚えておく。取れなければ次のログインで取り直す */
  private configuration(): Promise<client.Configuration> {
    this.discovered ??= this.discover().catch((error: unknown) => {
      this.discovered = null;
      throw error;
    });
    return this.discovered;
  }

  private async discover(): Promise<client.Configuration> {
    const { issuer, clientId, clientSecret } = this.config;
    const server = new URL(issuer);
    const configuration = await client.discovery(
      server,
      clientId,
      undefined,
      // ID プロバイダーが秘密の値を本文で受け取らなければ、仕様の既定の Basic 認証で送る
      (as, ...rest) =>
        (as.token_endpoint_auth_methods_supported?.includes('client_secret_post')
          ? client.ClientSecretPost(clientSecret)
          : client.ClientSecretBasic(clientSecret))(as, ...rest),
      {
        timeout: TIMEOUT_SECONDS,
        // http:// は、発行者をそう設定したとき（手元の ID プロバイダー）だけ許す
        execute: server.protocol === 'http:' ? [client.allowInsecureRequests] : [],
      },
    );
    // Entra ID の common など、だれのテナントでも入れる発行者は、名乗る発行者が設定と違う（{tenantid} を含む）。
    // どのテナントの管理者もアドレスを好きに付けられ、ほかの人になりすませるので断る
    const actual = configuration.serverMetadata().issuer;
    if (withoutTrailingSlash(actual) !== withoutTrailingSlash(issuer)) {
      throw new SsoConnectionError(
        'issuer_mismatch',
        `設定した発行者（${issuer}）と、ID プロバイダーが名乗る発行者（${actual}）が違う。Entra ID ではテナント ID を入れた URL にする`,
        actual,
      );
    }
    return configuration;
  }
}

/** 設定ごとの ID プロバイダー。情報を取り直さないよう、設定が同じ間は同じものを返す */
export class OidcSsoConnector implements SsoConnector {
  private last: { key: string; provider: OidcSsoProvider } | null = null;

  constructor(private readonly redirectUri: string) {}

  connect(connection: SsoConnection): SsoProvider {
    const key = JSON.stringify([connection.issuer, connection.clientId, connection.clientSecret]);
    if (this.last?.key !== key) this.last = { key, provider: this.open(connection) };
    return this.last.provider;
  }

  async check(connection: SsoConnection): Promise<void> {
    await this.open(connection).check();
  }

  private open(connection: SsoConnection) {
    return new OidcSsoProvider({ ...connection, redirectUri: this.redirectUri });
  }
}

const isClientRefused = (error: unknown) =>
  error instanceof client.ResponseBodyError &&
  (error.status === 401 || ['invalid_client', 'unauthorized_client'].includes(error.error));

/** つなげなかったわけを見分ける */
function connectionError(error: unknown): SsoConnectionError {
  if (error instanceof SsoConnectionError) return error;
  const { code, cause } = error as { code?: string; cause?: unknown };
  if (code === 'OAUTH_JSON_ATTRIBUTE_COMPARISON_FAILED') {
    const { body } = cause as { body?: { issuer?: string } };
    return new SsoConnectionError('issuer_mismatch', '発行者が違う', body?.issuer ?? null, error);
  }
  // 届かなかったとき、fetch は TypeError を投げる
  const reason: SsoFailureReason =
    error instanceof TypeError || code === 'OAUTH_TIMEOUT' ? 'unreachable' : 'not_provider';
  return new SsoConnectionError(reason, 'ID プロバイダーにつなげなかった', null, error);
}

const withoutTrailingSlash = (url: string) => url.replace(/\/$/, '');

/** 確かめてあるかの値。文字列で返す ID プロバイダーもある。ほかの値と、値がないときは null */
function toBoolean(value: unknown): boolean | null {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
}
