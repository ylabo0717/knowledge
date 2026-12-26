import { afterEach, describe, expect, it, vi } from 'vitest';
import { FakeIdp, type FakeIdpOptions } from '../testing/fake-idp.js';
import { describeSsoConnector } from './contract.js';
import { OidcSsoConnector, OidcSsoProvider, ssoServerFromEnv } from './oidc.js';

const redirectUri = 'http://localhost:3000/api/v1/auth/oidc/callback';
const accounts = {
  alice: { email: 'Alice@example.com', email_verified: true, name: '佐藤 美紀' },
  entra: { email: 'taro@example.com' },
  nobody: {},
  stated: { email: 'eve@example.com', email_verified: 'false' },
};
const closing: (() => Promise<void>)[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const close of closing.splice(0)) await close();
});

async function setup(options: Partial<FakeIdpOptions> = {}) {
  const common = { clientId: 'knowledge', clientSecret: 'idp-secret', redirectUri };
  const idp = await FakeIdp.start({ accounts, ...common, ...options });
  closing.push(() => idp.close());
  return { idp, provider: new OidcSsoProvider({ issuer: idp.issuer, ...common }) };
}

/** ブラウザーの代わりに ID プロバイダーの画面で as を選び、戻りの URL のクエリを返す */
async function signInAtIdp(
  start: string,
  as: string,
  cookies = new Map<string, string>(),
): Promise<string> {
  let url = start;
  while (!url.startsWith(redirectUri)) {
    const res = await fetch(url, {
      redirect: 'manual',
      headers: { cookie: [...cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
    });
    for (const line of res.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (name && value !== undefined) cookies.set(name, value);
    }
    const location = res.headers.get('location');
    url = location === null ? `${url}?as=${as}` : new URL(location, url).href;
  }
  return new URL(url).search;
}

describe('OidcSsoProvider', () => {
  it('ID プロバイダーでログインした人の、発行者・ID・アドレス・氏名を返す', async () => {
    const { idp, provider } = await setup();
    const { url, secret } = await provider.begin({ confirm: false });
    expect(await provider.finish(await signInAtIdp(url, 'alice'), secret)).toEqual({
      issuer: idp.issuer,
      subject: 'alice',
      email: 'Alice@example.com',
      emailVerified: true,
      name: '佐藤 美紀',
      authenticatedAt: null,
    });
  });

  it.each([
    ['entra', { email: 'taro@example.com', emailVerified: null, name: null }],
    ['nobody', { email: null, emailVerified: null, name: null }],
    ['stated', { email: 'eve@example.com', emailVerified: false }],
  ])('%s の、知らせない項目は null、文字列の真偽はその値にする', async (as, expected) => {
    const { provider } = await setup();
    const { url, secret } = await provider.begin({ confirm: false });
    expect(await provider.finish(await signInAtIdp(url, as), secret)).toMatchObject(expected);
  });

  it('アドレスと氏名をユーザー情報の API だけで返し、秘密の値を Basic 認証だけで受け取る ID プロバイダーでもログインできる', async () => {
    const { provider } = await setup({
      claimsOnlyInUserInfo: ['email', 'email_verified', 'name'],
      authMethod: 'client_secret_basic',
    });
    const { url, secret } = await provider.begin({ confirm: false });
    expect(await provider.finish(await signInAtIdp(url, 'alice'), secret)).toMatchObject({
      email: 'Alice@example.com',
      emailVerified: true,
      name: '佐藤 美紀',
    });
  });

  it('氏名だけがユーザー情報の API にあるときは、取りに行かずに null にする', async () => {
    const { provider } = await setup({ claimsOnlyInUserInfo: ['name'] });
    const { url, secret } = await provider.begin({ confirm: false });
    expect(await provider.finish(await signInAtIdp(url, 'alice'), secret)).toMatchObject({
      email: 'Alice@example.com',
      name: null,
    });
  });

  it('ほかのブラウザーで始めたログインの戻りと、使ったあとのコードは断る', async () => {
    const { provider } = await setup();
    const mine = await provider.begin({ confirm: false });
    const others = await provider.begin({ confirm: false });
    const query = await signInAtIdp(mine.url, 'alice');
    await expect(provider.finish(query, others.secret)).rejects.toThrow();
    await provider.finish(query, mine.secret);
    await expect(provider.finish(query, mine.secret)).rejects.toThrow();
  });

  it.each(['nonce', 'codeVerifier'])('%s が違えば断る', async (name) => {
    const { provider } = await setup();
    const { url, secret } = await provider.begin({ confirm: false });
    const query = await signInAtIdp(url, 'alice');
    const other = JSON.parse((await provider.begin({ confirm: false })).secret);
    const swapped = JSON.stringify({ ...JSON.parse(secret), [name]: other[name] });
    await expect(provider.finish(query, swapped)).rejects.toThrow();
  });

  it('ID プロバイダーがエラーで戻したら断る', async () => {
    const { provider } = await setup();
    const { secret } = await provider.begin({ confirm: false });
    const { state } = JSON.parse(secret);
    await expect(provider.finish(`?error=access_denied&state=${state}`, secret)).rejects.toThrow();
  });

  it('届かなければ投げ、ID プロバイダーが戻れば次のログインでつながる', async () => {
    const { idp, provider } = await setup();
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
    await expect(provider.begin({ confirm: false })).rejects.toThrow();
    vi.unstubAllGlobals();
    expect((await provider.begin({ confirm: false })).url).toContain(`${idp.issuer}/`);
  });
});

describe('OidcSsoProvider の本人確認', () => {
  it('confirm なら、ログイン済みでも本人に確かめ直し、その時刻を返す。頼まなければ、確かめずに戻る', async () => {
    const { provider } = await setup();
    const browser = new Map<string, string>();
    const first = await provider.begin({ confirm: false });
    await signInAtIdp(first.url, 'alice', browser);

    // ログイン済みなので画面が出ず、ほかの人を選ぶ機会もない
    const silent = await provider.begin({ confirm: false });
    const same = await provider.finish(
      await signInAtIdp(silent.url, 'nobody', browser),
      silent.secret,
    );
    expect(same.subject).toBe('alice');

    const { url, secret } = await provider.begin({ confirm: true });
    expect(new URL(url).searchParams.get('prompt')).toBe('login');
    const confirmed = await provider.finish(await signInAtIdp(url, 'alice', browser), secret);
    expect(confirmed).toMatchObject({ subject: 'alice', authenticatedAt: expect.any(Date) });
  });
});

describe('OidcSsoProvider の発行者', () => {
  it('どのテナントの人も受け付ける Entra ID の発行者（organizations）は断る', async () => {
    const issuer = 'https://login.microsoftonline.com/organizations/v2.0';
    vi.stubGlobal('fetch', async () =>
      Response.json({
        issuer: 'https://login.microsoftonline.com/{tenantid}/v2.0',
        authorization_endpoint: `${issuer}/authorize`,
        token_endpoint: `${issuer}/token`,
      }),
    );
    const provider = new OidcSsoProvider({
      issuer,
      clientId: 'id',
      clientSecret: 'secret',
      redirectUri,
    });
    await expect(provider.begin({ confirm: false })).rejects.toThrow('テナント ID');
  });
});

describeSsoConnector('oidc', async (reachable) => {
  const { idp } = await setup();
  if (!reachable) {
    vi.stubGlobal('fetch', async () => {
      throw new TypeError('fetch failed');
    });
  }
  return {
    connector: new OidcSsoConnector(redirectUri),
    connection: { issuer: idp.issuer, clientId: 'knowledge', clientSecret: 'idp-secret' },
  };
});

describe('OidcSsoConnector', () => {
  const connector = new OidcSsoConnector(redirectUri);

  it('設定が同じ間は同じ ID プロバイダーを返し、変われば作り直す', () => {
    const connection = { issuer: 'https://a.example.com', clientId: 'id', clientSecret: 's' };
    const first = connector.connect(connection);
    expect(connector.connect({ ...connection })).toBe(first);
    expect(connector.connect({ ...connection, clientSecret: 't' })).not.toBe(first);
  });

  it.each(['client_secret_post', 'client_secret_basic'] as const)(
    'つながれば何も投げず、シークレットかクライアント ID が違えば client（%s）',
    async (authMethod) => {
      const { idp } = await setup({ authMethod });
      const connection = {
        issuer: idp.issuer,
        clientId: 'knowledge',
        clientSecret: 'idp-secret',
      };
      await connector.check(connection);
      for (const wrong of [{ clientSecret: 'x' }, { clientId: 'x' }]) {
        await expect(connector.check({ ...connection, ...wrong })).rejects.toMatchObject({
          reason: 'client',
        });
      }
    },
  );

  const connection = {
    issuer: 'https://idp.example.com/tenant',
    clientId: 'id',
    clientSecret: 's',
  };
  it.each<[string, () => Promise<Response>, object]>([
    [
      '応答が時間切れになる',
      async () => {
        throw new DOMException('timeout', 'TimeoutError');
      },
      { reason: 'unreachable' },
    ],
    ['設定のない URL', async () => new Response('', { status: 404 }), { reason: 'not_provider' }],
    ['画面の HTML を返す URL', async () => new Response('<html>'), { reason: 'not_provider' }],
    [
      '発行者が違う',
      async () => Response.json({ issuer: 'https://idp.example.com/tenant/' }),
      { reason: 'issuer_mismatch', actualIssuer: 'https://idp.example.com/tenant/' },
    ],
  ])('%sときは、わけを添えて投げる', async (_, respond, expected) => {
    vi.stubGlobal('fetch', respond);
    await expect(connector.check(connection)).rejects.toMatchObject(expected);
  });
});

describe('ssoServerFromEnv', () => {
  const env = {
    OIDC_ISSUER: 'https://idp.example.com',
    OIDC_CLIENT_ID: 'id',
    OIDC_CLIENT_SECRET: 'secret',
  };

  it('OIDC_ISSUER が空なら null（管理画面で決める）。アドレスを信用するかは、書かなければ false', () => {
    expect(ssoServerFromEnv({ ...env, OIDC_ISSUER: '' })).toBeNull();
    const connection = {
      issuer: 'https://idp.example.com',
      clientId: 'id',
      clientSecret: 'secret',
    };
    expect(ssoServerFromEnv(env)).toEqual({ connection, trustEmail: false });
    expect(ssoServerFromEnv({ ...env, OIDC_TRUST_EMAIL: 'true' })?.trustEmail).toBe(true);
  });

  it.each(['OIDC_CLIENT_ID', 'OIDC_CLIENT_SECRET'])('%s がなければ起動を止める', (name) => {
    expect(() => ssoServerFromEnv({ ...env, [name]: '' })).toThrow(name);
  });
});
