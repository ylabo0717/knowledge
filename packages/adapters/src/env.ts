import { isIPv6 } from 'node:net';
import { domainToUnicode } from 'node:url';
import {
  emailDomain,
  type LoginSettings,
  type OutboundPolicy,
  parseAddressList,
} from '@knowledge/core';

/** 記号を %40 の形で書いた値として読めるか */
function decodable(written: string): boolean {
  try {
    decodeURIComponent(written);
    return true;
  } catch {
    return false;
  }
}

/** 環境変数。どの設定も process.env をそのまま渡して読む */
export type Env = Record<string, string | undefined>;

/** なければ起動を止める環境変数 */
export function requiredFromEnv(env: Env, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} が設定されていません`);
  return value;
}

/**
 * URL の環境変数。スキームの抜けなどを、使うときではなく起動したときに見つける（使うときまで気づけないと、起動は成功したように見える）。
 * パスワードを含みうるので、失敗の文には値を出さず、値を持つ URL の失敗（ERR_INVALID_URL の input）も伝えない
 */
export function urlFromEnv(env: Env, name: string, schemes: readonly string[]): string {
  const value = requiredFromEnv(env, name);
  const url = URL.parse(value);
  if (
    url === null ||
    url.hostname === '' ||
    !decodable(url.username + url.password) ||
    !schemes.includes(url.protocol.slice(0, -1))
  ) {
    const forms = schemes.map((scheme) => `${scheme}://`).join(' か ');
    throw new Error(
      `${name} を URL として読めません。${forms} で始め、ユーザー名とパスワードの記号は %40 の形で書いてください（値はログに出しません）`,
    );
  }
  return value;
}

const HTTP = ['http', 'https'] as const;

/** HTTP の接続先 */
export const httpUrlFromEnv = (env: Env, name: string) => urlFromEnv(env, name, HTTP);

/** PostgreSQL の接続先 */
export const databaseUrlFromEnv = (env: Env, name = 'DATABASE_URL') =>
  urlFromEnv(env, name, ['postgres', 'postgresql']);

/** 画面のオリジン（WEB_ORIGIN）。メールに書く URL と、SSO の戻り先に使う */
export const webOriginFromEnv = (env: Env) => new URL(httpUrlFromEnv(env, 'WEB_ORIGIN')).origin;

/** true か false の環境変数。空なら undefined。ほかの値は書き間違いとみなして起動を止める */
export function flagFromEnv(env: Env, name: string): boolean | undefined {
  const value = env[name]?.trim() ?? '';
  if (value === '') return undefined;
  if (value === 'true' || value === 'false') return value === 'true';
  throw new Error(`${name} は true か false にしてください（いまは ${value}）`);
}

/** 環境変数で決めたログインの設定（LOGIN_EMAIL_DOMAINS はカンマ区切り）。空の項目は省き、管理画面で決める */
export function loginSettingsFromEnv(env: Env): Partial<LoginSettings> {
  const written = [...parseAddressList(env.LOGIN_EMAIL_DOMAINS)];
  // 画面から同じ値を送り返して照合できるよう、画面の入力と同じく、先頭の @ と重なりを除いて形を確かめる
  const emailDomains = [...new Set(written.map((domain) => domain.replace(/^@/, '')))];
  const invalid = emailDomains.find((domain) => emailDomain(`a@${domain}`) === null);
  if (invalid !== undefined) {
    throw new Error(
      `LOGIN_EMAIL_DOMAINS の「${invalid}」はドメインとして使えません。example.com の形で書いてください`,
    );
  }
  const requireApproval = flagFromEnv(env, 'LOGIN_REQUIRE_APPROVAL');
  return {
    ...(emailDomains.length > 0 && { emailDomains }),
    ...(requireApproval !== undefined && { requireApproval }),
  };
}

/**
 * 管理画面で決めた送り先に送ってよいか。OUTBOUND_ALLOWED_HOSTS（ホストの名前か IP アドレスのカンマ区切り）にあるホストだけを許し、空なら限らない。
 * 名前はそのまま照合し、サブドメインや、名前を引いた先のアドレスでは許さない。ポートは見ない
 */
export function outboundPolicyFromEnv(env: Env): OutboundPolicy {
  const written = env.OUTBOUND_ALLOWED_HOSTS?.trim() ?? '';
  if (written === '') return { allows: () => true };
  const hosts = new Set([...parseAddressList(written)].map(hostnameOf));
  // 「,」だけのような書き間違いで、限っているつもりのまま限りが外れないようにする
  if (hosts.size === 0) throw new Error('OUTBOUND_ALLOWED_HOSTS にホストの名前がありません');
  return { allows: (url) => hosts.has(new URL(url).hostname) };
}

/** 送り先の URL の hostname と比べられるよう、小文字や Punycode に直す。書き間違いで黙って広くも狭くもならないよう、ホストのほかを書いていれば起動を止める */
function hostnameOf(written: string): string {
  const ipv6 = isIPv6(written);
  const hostname = URL.parse(`http://${ipv6 ? `[${written}]` : written}/`)?.hostname ?? '';
  // URL は、010 を 8 進数に、192.168.1 を 192.168.0.1 に、全角の句点を「.」に読み替え、ポートの 80 や途中のタブを黙って落とす。
  // Punycode のほかに書いたものと変わっていれば、違うホストになっている。中黒のような記号は変わらずに通るので、使う文字も見る
  const kept = written === hostname || written === domainToUnicode(hostname);
  if (hostname === '' || !(ipv6 || (kept && /^[\p{L}\p{M}\p{N}._-]+$/u.test(written)))) {
    throw new Error(
      `OUTBOUND_ALLOWED_HOSTS の「${written}」はホストの名前として使えません。https:// やポートを付けず、search.example.com の形で書いてください`,
    );
  }
  return hostname;
}
