/**
 * 検証用の偽物の ID プロバイダー（OpenID Connect）。verify.sh up が VERIFY_SSO=true のときに起動し、API の OIDC_ISSUER に渡す。
 * ログインの画面に並ぶ人を押すと、パスワードなしでその人として戻る。手元の開発（pnpm dev）でも同じように使える（CONTRIBUTING.md）。
 * 人の項目は Entra ID と同じ形で、アドレスを確かめてあるか（email_verified）を知らせない
 *
 *   tsx fake-idp.mts <ポート> <画面のオリジン>
 */
import { FakeIdp } from '../../../../packages/adapters/src/testing/fake-idp.js';

const port = Number(process.argv[2]);
const webOrigin = process.argv[3];
if (!Number.isInteger(port) || port <= 0 || webOrigin === undefined)
  throw new Error(
    'ポートと画面のオリジンを渡す（例: tsx fake-idp.mts 18090 http://localhost:13000）',
  );
const idp = await FakeIdp.start({
  port,
  clientId: 'knowledge',
  clientSecret: 'fake-idp-secret',
  redirectUri: `${webOrigin}/api/v1/auth/oidc/callback`,
  accounts: {
    alice: { email: 'alice@example.com', name: '佐藤 美紀' },
    bob: { email: 'bob@example.com' },
    'no-email': {},
    unverified: { email: 'alice@example.com', email_verified: false },
  },
});
console.log(`偽物の ID プロバイダーが ${idp.issuer} で待ち受けている`);
