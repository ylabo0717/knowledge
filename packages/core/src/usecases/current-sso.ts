import type { SsoConnection } from '../domain/sso-server.js';
import type {
  SecretCipher,
  SettingGroupRepository,
  SsoConnector,
  SsoProvider,
} from '../ports/index.js';
import { openSecretOrThrow } from './sealed-secret.js';

/** SSO の設定を読み、ID プロバイダーにつなぐのに要るもの */
export interface SsoSettingsDeps {
  settingGroups: SettingGroupRepository;
  ssoServer: {
    /** 環境変数で決めた ID プロバイダー。あれば管理画面の設定より優先し、画面では変えられない */
    env: { connection: SsoConnection; trustEmail: boolean } | null;
    connector: SsoConnector;
    /** 保存するクライアントシークレットの暗号化 */
    cipher: SecretCipher;
  };
}

/** SSO を使うか。シークレットを読めるかと、ID プロバイダーにつながるかは見ない */
export async function usesSso(deps: SsoSettingsDeps): Promise<boolean> {
  return deps.ssoServer.env !== null || Boolean((await deps.settingGroups.get('sso'))?.issuer);
}

/** issuer が、いま使っている ID プロバイダーの発行者か。末尾の / の違いは、接続のとき（adapters の oidc.ts）と同じく見ない */
export async function usesSsoIssuer(deps: SsoSettingsDeps, issuer: string): Promise<boolean> {
  const current =
    deps.ssoServer.env?.connection.issuer ?? (await deps.settingGroups.get('sso'))?.issuer;
  const trimmed = (url: string) => url.replace(/\/$/, '');
  return Boolean(current) && trimmed(current ?? '') === trimmed(issuer);
}

/** いま効いている接続先。SSO を使わなければ null */
async function ssoConnection(
  deps: SsoSettingsDeps,
): Promise<{ connection: SsoConnection; trustEmail: boolean } | null> {
  const { env, cipher } = deps.ssoServer;
  if (env !== null) return env;
  const stored = await deps.settingGroups.get('sso');
  if (stored === null || stored.issuer === '') return null;
  const { issuer, clientId, trustEmail, sealedSecret } = stored;
  const clientSecret = openSecretOrThrow(cipher, sealedSecret, ' SSO のクライアントシークレット');
  return { connection: { issuer, clientId, clientSecret }, trustEmail };
}

/** いま効いている ID プロバイダー。SSO を使わなければ null */
export async function currentSso(
  deps: SsoSettingsDeps,
): Promise<{ provider: SsoProvider; trustEmail: boolean } | null> {
  const sso = await ssoConnection(deps);
  if (sso === null) return null;
  return { provider: deps.ssoServer.connector.connect(sso.connection), trustEmail: sso.trustEmail };
}
