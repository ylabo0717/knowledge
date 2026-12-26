import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Provider } from 'oidc-provider';

/** 偽物の ID プロバイダーの人が知らせる項目。email_verified を省けば Entra ID と同じ形になる */
export interface FakeIdpAccount {
  email?: string;
  email_verified?: boolean | string;
  /** 氏名。profile のスコープを要求されたときだけ返す */
  name?: string;
}

export interface FakeIdpOptions {
  /** 待ち受けるポート。省けば空いているポート */
  port?: number;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  /** 人の ID（sub）と項目。ログインの画面に並ぶ */
  accounts: Record<string, FakeIdpAccount>;
  /** ID トークンに入れず、ユーザー情報の API だけで返す項目 */
  claimsOnlyInUserInfo?: (keyof FakeIdpAccount)[];
  /** 秘密の値の受け取り方。client_secret_basic なら本文では受け取らない */
  authMethod?: 'client_secret_post' | 'client_secret_basic';
}

/**
 * OpenID Connect の ID プロバイダー（oidc-provider）をメモリーで動かす。ログインの画面に並ぶ人を押すと、パスワードなしでその人になる。
 * SSO の実装のテストと、本物のアプリでの動作の確認（verify-knowledge の scripts/fake-idp.mts）に使う
 */
export class FakeIdp {
  private constructor(
    private readonly server: Server,
    readonly issuer: string,
  ) {}

  static async start(options: FakeIdpOptions): Promise<FakeIdp> {
    const { accounts, authMethod = 'client_secret_post' } = options;
    // 発行者の URL にポートが入るので、先に待ち受けてポートを決める
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(options.port ?? 0, '127.0.0.1', resolve);
    });
    const issuer = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const provider = new Provider(issuer, {
      clients: [
        {
          client_id: options.clientId,
          client_secret: options.clientSecret,
          redirect_uris: [options.redirectUri],
          token_endpoint_auth_method: authMethod,
        },
      ],
      clientAuthMethods: [authMethod],
      claims: { openid: ['sub'], email: ['email', 'email_verified'], profile: ['name'] },
      conformIdTokenClaims: false,
      findAccount: (_ctx, sub) =>
        accounts[sub] && {
          accountId: sub,
          claims: (use) => {
            const claims = { ...accounts[sub] };
            if (use === 'id_token')
              for (const name of options.claimsOnlyInUserInfo ?? []) delete claims[name];
            return { sub, ...claims };
          },
        },
      features: { devInteractions: { enabled: false } },
      interactions: { url: (_ctx, interaction) => `/interaction/${interaction.uid}` },
      cookies: { keys: ['fake-idp'] },
      ttl: { Interaction: 600, Session: 600, Grant: 600, AccessToken: 600, IdToken: 600 },
    });
    provider.use(async (ctx, next) => {
      if (!ctx.path.startsWith('/interaction/')) return next();
      const { params } = await provider.interactionDetails(ctx.req, ctx.res);
      const accountId = ctx.query.as;
      if (typeof accountId !== 'string') {
        ctx.type = 'html';
        ctx.body = loginPage(Object.keys(accounts));
        return;
      }
      const grant = new provider.Grant({ accountId, clientId: String(params.client_id) });
      grant.addOIDCScope('openid email profile');
      await provider.interactionFinished(ctx.req, ctx.res, {
        login: { accountId },
        consent: { grantId: await grant.save() },
      });
      ctx.respond = false;
    });
    server.on('request', provider.callback());
    return new FakeIdp(server, issuer);
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }
}

const loginPage = (subs: string[]) =>
  `<!doctype html><html lang="ja"><meta charset="utf-8"><title>偽物の ID プロバイダー</title><h1>偽物の ID プロバイダー</h1><ul>${subs
    .map((sub) => `<li><a href="?as=${encodeURIComponent(sub)}">${sub}</a></li>`)
    .join('')}</ul></html>`;
