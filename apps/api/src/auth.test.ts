import { AsyncLocalStorage } from 'node:async_hooks';
import {
  MemoryApiTokenRepository,
  MemoryAttachmentRepository,
  MemoryAuditLogRepository,
  MemoryBookmarkRepository,
  MemoryBookRepository,
  MemoryCommentRepository,
  MemoryEventOutbox,
  MemoryFeedRepository,
  MemoryFollowRepository,
  MemoryLikeRepository,
  MemoryLinkCardRepository,
  MemoryLoginAttemptRepository,
  MemoryLoginCodeRepository,
  MemoryMailer,
  MemoryManualRepository,
  MemoryNoteRepository,
  MemoryNoteViewRepository,
  MemoryNotificationRepository,
  MemoryObjectStorage,
  MemoryOperationRequestRepository,
  MemoryPeerReviewRepository,
  MemoryReviewRepository,
  MemorySearchIndex,
  MemorySessionRepository,
  MemorySettingGroupRepository,
  MemorySiteSettingsRepository,
  MemorySuggestionRepository,
  MemoryUsageEventRepository,
  MemoryUsageStatsRepository,
  MemoryUserRepository,
  MemoryWebhookRepository,
  memoryMailServer,
  memorySemanticSearch,
  memorySsoServer,
  uuidV7Ids,
} from '@knowledge/adapters';
import {
  AFFILIATION_MAX_LENGTH,
  BIO_MAX_LENGTH,
  DISPLAY_NAME_MAX_LENGTH,
  INTEREST_MAX_LENGTH,
  INTERESTS_MAX,
  LOGIN_CODE_LENGTH,
  LOGIN_CODE_LIFETIME_MINUTES,
  RECENT_LOGIN_MINUTES,
} from '@knowledge/contract';
import {
  LOGIN_CODE_CHECK_LIMIT,
  LOGIN_CODE_CHECK_WINDOW_MS,
  LOGIN_CODE_LIFETIME_MS,
  LOGIN_CODE_SEND_LIMIT,
  LOGIN_CODE_SEND_WINDOW_MS,
  MailNotConfiguredError,
  RECENT_LOGIN_MS,
  SESSION_LIFETIME_MS,
  type SsoAccount,
  type SsoProvider,
} from '@knowledge/core';
import { setupLogger } from '@knowledge/logger';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import type { AppDeps } from './context.js';

/** 画面サーバーが公開ノートの本文を読むときの秘密の値 */
const WEB_READER_SECRET = 'web-reader-secret';

const now = new Date('2026-12-15T10:00:00+09:00');
const COOKIE = '__Host-knowledge-session';
const LOGIN_COOKIE = '__Host-knowledge-login';

/** メモリーに持つ依存で API を組み立てる。許可するドメインは example.com */
function setup({
  loginEnv = { emailDomains: ['example.com'] },
  adminEmails = new Set<string>(),
  sso,
}: Partial<Pick<AppDeps, 'loginEnv' | 'adminEmails'>> & {
  sso?: { provider: SsoProvider; trustEmail: boolean };
} = {}) {
  const mailer = new MemoryMailer();
  const users = new MemoryUserRepository();
  const sessions = new MemorySessionRepository(users);
  const tokens = new MemoryApiTokenRepository(users);
  /** いまの時刻。期限切れを確かめるテストが進める */
  const clock = { current: now, now: () => clock.current };

  const loginCodes = new MemoryLoginCodeRepository();
  const suggestions = new MemorySuggestionRepository(users, { forSuggestion: () => null });
  const app = createApp({
    notes: new MemoryNoteRepository(users),
    attachments: new MemoryAttachmentRepository(),
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search: new MemorySearchIndex(users),
    outbox: new MemoryEventOutbox([]),
    jobs: { lastCompletedAt: async () => null },
    feed: new MemoryFeedRepository(),
    linkCards: new MemoryLinkCardRepository(),
    likes: new MemoryLikeRepository(),
    bookmarks: new MemoryBookmarkRepository(),
    books: new MemoryBookRepository(users),
    manual: new MemoryManualRepository(),
    follows: new MemoryFollowRepository(users),
    comments: new MemoryCommentRepository(users),
    suggestions,
    reviews: new MemoryReviewRepository(users, { forSuggestion: () => null }, suggestions),
    peerReviews: new MemoryPeerReviewRepository(
      users,
      new MemoryNoteRepository(users),
      suggestions,
    ),
    notifications: new MemoryNotificationRepository(),
    views: new MemoryNoteViewRepository(),
    usage: new MemoryUsageEventRepository(),
    usageStats: new MemoryUsageStatsRepository(),
    tokens,
    operationRequests: new MemoryOperationRequestRepository(tokens),
    users,
    auditLogs: new MemoryAuditLogRepository(users),
    webhooks: new MemoryWebhookRepository(users),
    siteSettings: new MemorySiteSettingsRepository(users),
    settingGroups: new MemorySettingGroupRepository(users),
    adminEmails,
    loginEnv,
    sessions,
    loginCodes,
    loginAttempts: new MemoryLoginAttemptRepository(),
    mailer,
    mailServer: memoryMailServer(),
    ...memorySemanticSearch(),
    ssoServer: memorySsoServer(sso?.provider, sso?.trustEmail),
    ids: uuidV7Ids,
    clock,
    webReaderSecret: WEB_READER_SECRET,
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown) => ({
        html: markdown,
        links: [],
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      }),
    },
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  /** 残っているセッションの数。期限がいつでも消える時刻で消して数える */
  const sessionCount = () => sessions.deleteExpired(new Date(8.64e15));

  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    app.request(`/api/v1${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    });

  /** コードを頼み、コードのブラウザーの Cookie ヘッダーの値と、届いたメールのコードを返す */
  const requestCode = async (email = 'alice@example.com') => {
    const res = await post('/auth/code', { email });
    if (res.status !== 204) throw new Error(`コードを頼めなかった: ${res.status}`);
    const challenge = new RegExp(`^${LOGIN_COOKIE}=([^;]+)`).exec(
      res.headers.get('set-cookie') ?? '',
    )?.[1];
    const code = /\b(\d{6})\b/.exec(mailer.sent.at(-1)?.text ?? '')?.[1];
    if (!challenge || !code) throw new Error('Cookie かメールが届かなかった');
    return { cookie: `${LOGIN_COOKIE}=${challenge}`, code };
  };

  const login = (code: string, cookie?: string) =>
    post('/auth/login', { code }, cookie === undefined ? {} : { cookie });

  /** ログインして、以降の要求に付ける Cookie ヘッダーの値を返す */
  const loggedIn = async () => {
    const { cookie, code } = await requestCode();
    const res = await login(code, cookie);
    const secret = new RegExp(`${COOKIE}=([^;]+)`).exec(res.headers.get('set-cookie') ?? '')?.[1];
    if (!secret) throw new Error('Cookie が返らなかった');
    return `${COOKIE}=${secret}`;
  };

  return {
    app,
    post,
    requestCode,
    login,
    loggedIn,
    sessionCount,
    clock,
    tokens,
    mailer,
    users,
    loginCodes,
  };
}

describe('ログインコードのメールの言語', () => {
  it('ドメインを決めていなくても、ADMIN_EMAILS の人にはコードを送る（入れたばかりのアプリで設定を始めるため）', async () => {
    const { app, post } = setup({ loginEnv: {}, adminEmails: new Set(['boss@example.com']) });
    expect(await (await app.request('/api/v1/auth/methods')).json()).toEqual({
      code: true,
      sso: false,
      mail: false,
    });
    expect((await post('/auth/code', { email: 'boss@example.com' })).status).toBe(204);
    expect((await post('/auth/code', { email: 'alice@example.com' })).status).toBe(422);
  });

  it('locale を渡すとその言語で書き、知らない言語は 400', async () => {
    const { post, mailer } = setup();
    expect((await post('/auth/code', { email: 'alice@example.com', locale: 'en' })).status).toBe(
      204,
    );
    expect(mailer.sent.at(-1)?.subject).toBe('[Knowledge] Login code');
    expect((await post('/auth/code', { email: 'alice@example.com', locale: 'fr' })).status).toBe(
      400,
    );
    expect(mailer.sent).toHaveLength(1);
  });
});

describe('初回の承認', () => {
  it('承認が要るとき、初めての人はコードが合っても 403 APPROVAL_PENDING でセッションを作らず、管理者にメールで知らせる。承認されればログインできる', async () => {
    const { requestCode, login, sessionCount, mailer, users } = setup({
      loginEnv: { emailDomains: ['example.com'], requireApproval: true },
    });
    users.insert({ handle: 'boss', email: 'boss@example.com', role: 'admin' });
    const { cookie, code } = await requestCode();
    const res = await login(code, cookie);
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'APPROVAL_PENDING' });
    const setCookie = res.headers.get('set-cookie') ?? '';
    expect(setCookie).toContain(`${LOGIN_COOKIE}=;`);
    expect(setCookie).not.toContain('__Host-knowledge-session');
    expect(await sessionCount()).toBe(0);
    expect(mailer.sent.at(-1)).toMatchObject({
      to: 'boss@example.com',
      subject: '[Knowledge] ログインの承認待ちの人がいます',
    });

    const pending = await users.findByEmail('alice@example.com');
    await users.approve(pending?.id ?? '', {
      actorId: null,
      action: 'user.approved',
      targetId: pending?.id ?? null,
      detail: null,
      at: now,
    });
    const again = await requestCode();
    expect((await login(again.code, again.cookie)).status).toBe(200);
  });

  it('承認待ちになる人にも、ログインの前に選んだ言語を残す', async () => {
    const { requestCode, post, users } = setup({
      loginEnv: { emailDomains: ['example.com'], requireApproval: true },
    });
    const { cookie, code } = await requestCode();
    const res = await post('/auth/login', { code, locale: 'en' }, { cookie });
    expect(res.status).toBe(403);
    expect(await users.findByEmail('alice@example.com')).toMatchObject({
      pending: true,
      locale: 'en',
    });
  });
});

describe('ログインのコード（POST /api/v1/auth/code）', () => {
  it('許可したドメインのアドレスにコードのメールを送り、204 とコードを頼んだブラウザーの Cookie（10 分）を返す', async () => {
    const { post, mailer } = setup();
    const res = await post('/auth/code', { email: ' Alice@Example.com ' });
    expect(res.status).toBe(204);
    expect(res.headers.get('set-cookie')).toMatch(
      new RegExp(
        `^${LOGIN_COOKIE}=[^;]{43,}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$`,
      ),
    );
    expect(mailer.sent).toEqual([
      expect.objectContaining({ to: 'alice@example.com', subject: '[Knowledge] ログインコード' }),
    ]);
  });

  it('契約が画面に見せるコードの桁数と期限は、実際に送るコードと期限に合う', async () => {
    const { requestCode } = setup();
    const { code } = await requestCode();
    expect(code).toMatch(new RegExp(`^\\d{${LOGIN_CODE_LENGTH}}$`));
    expect(LOGIN_CODE_LIFETIME_MINUTES * 60_000).toBe(LOGIN_CODE_LIFETIME_MS);
    expect(RECENT_LOGIN_MINUTES * 60_000).toBe(RECENT_LOGIN_MS);
  });

  it('許可したドメインでなければ 422 で、メールも Cookie も返さない', async () => {
    const { post, mailer } = setup();
    const res = await post('/auth/code', { email: 'alice@example.org' });
    expect(res.status).toBe(422);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({
      code: 'EMAIL_DOMAIN_NOT_ALLOWED',
      data: { guide: '' },
    });
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(mailer.sent).toEqual([]);
  });

  it('同じアドレスに送りすぎると 429 で断り、Retry-After に頼めるまでの秒数を返す', async () => {
    const { post, mailer } = setup();
    for (let i = 0; i < LOGIN_CODE_SEND_LIMIT; i++) {
      expect((await post('/auth/code', { email: 'alice@example.com' })).status).toBe(204);
    }
    const res = await post('/auth/code', { email: 'alice@example.com' });
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ code: 'TOO_MANY_LOGIN_ATTEMPTS' });
    expect(res.headers.get('retry-after')).toBe(String(LOGIN_CODE_SEND_WINDOW_MS / 1000));
    expect(mailer.sent).toHaveLength(LOGIN_CODE_SEND_LIMIT);
  });

  it('メールサーバーの障害で送れなかった分は数えず、直ったらすぐに送れる', async () => {
    const { post, mailer } = setup();
    const send = vi.spyOn(mailer, 'send').mockRejectedValue(new Error('つながらない'));
    for (let i = 0; i <= LOGIN_CODE_SEND_LIMIT; i++) {
      expect((await post('/auth/code', { email: 'alice@example.com' })).status).toBe(500);
    }
    send.mockRestore();
    expect((await post('/auth/code', { email: 'alice@example.com' })).status).toBe(204);
    expect(mailer.sent).toHaveLength(1);
  });

  it('アドレスがなければ 400', async () => {
    const { post } = setup();
    for (const body of [{}, { email: '' }])
      expect((await post('/auth/code', body)).status).toBe(400);
  });
});

it('メールのサーバーを設定していなければ、コードを頼むと 409 で直し方が分かる', async () => {
  const { post, mailer } = setup();
  vi.spyOn(mailer, 'send').mockRejectedValue(new MailNotConfiguredError());
  const res = await post('/auth/code', { email: 'alice@example.com' });
  expect(res.status).toBe(409);
  expect(await res.json()).toMatchObject({ code: 'MAIL_NOT_CONFIGURED' });
  expect(res.headers.get('set-cookie')).toBeNull();
});

describe('1 回限りのリンクでのログイン（POST /api/v1/auth/login-link）', () => {
  it('秘密の値が合えば自分の情報とセッションの Cookie を返し、使ったリンクと違う値は 401 で Cookie を返さない', async () => {
    const { app, post, loginCodes } = setup({ adminEmails: new Set(['boss@example.net']) });
    const token = await loginCodes.issueLink('boss@example.net', new Date(now.getTime() + 1));
    const res = await post('/auth/login-link', { token, locale: 'en' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ role: 'admin', locale: 'en' });
    const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
    expect((await app.request('/api/v1/me', { headers: { cookie } })).status).toBe(200);

    for (const used of [token, 'x']) {
      const refused = await post('/auth/login-link', { token: used });
      expect(refused.status).toBe(401);
      expect(await refused.json()).toMatchObject({ code: 'LOGIN_LINK_INVALID' });
      expect(refused.headers.get('set-cookie')).toBeNull();
    }
  });
});

describe('ログイン（POST /api/v1/auth/login）', () => {
  it('コードが合えば、自分の情報とセッションの Cookie を返し、コードの Cookie を消させる', async () => {
    const { requestCode, login } = setup();
    const { cookie, code } = await requestCode();
    const res = await login(code, cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: expect.any(String),
      handle: 'alice',
      displayName: 'alice',
      disabled: false,
      role: 'member',
      profileConfirmed: false,
      siteGuideSeen: false,
      editorMode: null,
      locale: null,
      defaultEditorMode: 'live',
      timeZone: 'Asia/Tokyo',
      fileMaxMib: 100,
      notificationMails: {
        published: 'all',
        comment: true,
        reply: true,
        mention: true,
        shared: true,
        invited: true,
        like: true,
        link: true,
        weekly: true,
      },
      introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
    });
    // スクリプトから読めず（HttpOnly）、HTTPS だけで送り（Secure）、ほかのサイトからの POST には付かない（SameSite=Lax）。
    // __Host- の名前は、Domain を付けずにこのホストだけに置くことをブラウザーに守らせる
    expect(res.headers.getSetCookie()).toEqual([
      `${LOGIN_COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
      expect.stringMatching(
        new RegExp(`^${COOKIE}=[^;]+; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=2592000$`),
      ),
    ]);
  });

  it('コードが違う、コードの Cookie がない、ほかのブラウザーの Cookie、使ったあとのコードは 401 で、セッションを作らない', async () => {
    const { requestCode, login, sessionCount } = setup();
    const alice = await requestCode();
    const bob = await requestCode('bob@example.com');
    const wrong = alice.code === '000000' ? '000001' : '000000';
    for (const res of [
      await login(wrong, alice.cookie),
      await login(alice.code),
      await login(alice.code, bob.cookie),
    ]) {
      expect(res.status).toBe(401);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
      expect(await res.json()).toMatchObject({ status: 401, code: 'LOGIN_FAILED' });
      expect(res.headers.get('set-cookie')).toBeNull();
    }
    expect(await sessionCount()).toBe(0);
    expect((await login(alice.code, alice.cookie)).status).toBe(200);
    expect((await login(alice.code, alice.cookie)).status).toBe(401);
  });

  it('同じアドレスで間違いが続くと 429 で断り、Retry-After に試せるまでの秒数を返す', async () => {
    const { requestCode, login, sessionCount } = setup();
    const { cookie, code } = await requestCode();
    const wrong = code === '000000' ? '000001' : '000000';
    for (let i = 0; i < LOGIN_CODE_CHECK_LIMIT; i++) {
      expect((await login(wrong, cookie)).status).toBe(401);
    }
    const res = await login(code, cookie);
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ status: 429, code: 'TOO_MANY_LOGIN_ATTEMPTS' });
    expect(res.headers.get('retry-after')).toBe(String(LOGIN_CODE_CHECK_WINDOW_MS / 1000));
    expect(res.headers.get('set-cookie')).toBeNull();
    expect(await sessionCount()).toBe(0);
  });

  it('ログインの前に選んだ言語を残す。本人がもう選んでいれば変えない', async () => {
    const { requestCode, post } = setup();
    const locales: unknown[] = [];
    for (const locale of ['en', 'ja']) {
      const { cookie, code } = await requestCode();
      const res = await post('/auth/login', { code, locale }, { cookie });
      locales.push((await res.json()).locale);
    }
    expect(locales).toEqual(['en', 'en']);
  });

  it('コードが 6 桁の数字でなければ 400', async () => {
    const { requestCode, login } = setup();
    const { cookie } = await requestCode();
    for (const code of ['', '12345', '1234567', 'abcdef']) {
      expect((await login(code, cookie)).status).toBe(400);
    }
  });

  it('ほかのサイトからのフォーム送信は 403 で断り、セッションを作らない', async () => {
    const { app, requestCode, sessionCount } = setup();
    const { cookie, code } = await requestCode();
    const res = await app.request('http://localhost/api/v1/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        origin: 'https://evil.example',
        cookie,
      },
      body: `code=${code}`,
    });
    expect(res.status).toBe(403);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await sessionCount()).toBe(0);
  });
});

describe('SSO のログイン', () => {
  const SSO_COOKIE = '__Host-knowledge-sso';
  const account: SsoAccount = {
    issuer: 'https://idp.example.com',
    subject: 's-1',
    email: 'alice@example.com',
    emailVerified: null,
    name: null,
    authenticatedAt: null,
  };

  /** いつも signedIn の人がログインする ID プロバイダー。始めたときの秘密の値と戻りのクエリが合わなければ投げる */
  const idp = (signedIn: SsoAccount = account, trustEmail = true) => ({
    trustEmail,
    provider: {
      begin: async ({ confirm }: { confirm: boolean }) => ({
        url: `https://idp.example.com/authorize?${confirm ? 'confirm' : 'x'}=1`,
        secret: 'started',
      }),
      finish: async (query: string, secret: string) => {
        if (query !== '?code=good' || secret !== 'started') throw new Error('確かめられない');
        return signedIn;
      },
    },
  });

  /** ログインを始め、ブラウザーが ID プロバイダーから戻るときに送る Cookie ヘッダーの値を返す */
  const start = async (
    app: ReturnType<typeof setup>['app'],
    next = '/notes/1?x=1',
    query: Record<string, string> = {},
  ) => {
    const res = await app.request(
      `/api/v1/auth/oidc/start?${new URLSearchParams({ next, ...query })}`,
    );
    const value = new RegExp(`${SSO_COOKIE}=([^;]+)`).exec(
      res.headers.get('set-cookie') ?? '',
    )?.[1];
    return { res, cookie: `${SSO_COOKIE}=${value}` };
  };
  const callback = (app: ReturnType<typeof setup>['app'], cookie?: string, query = '?code=good') =>
    app.request(`/api/v1/auth/oidc/callback${query}`, {
      headers: { 'sec-fetch-site': 'cross-site', ...(cookie && { cookie }) },
    });

  it('使える方式を返す。設定していない方式は false', async () => {
    const methods = async (options: Parameters<typeof setup>[0]) =>
      (await setup(options).app.request('/api/v1/auth/methods')).json();
    expect(await methods({})).toEqual({ code: true, sso: false, mail: false });
    expect(await methods({ sso: idp(), loginEnv: {} })).toEqual({
      code: false,
      sso: true,
      mail: false,
    });
  });

  it('始めると ID プロバイダーへ移し、ブラウザーの Cookie（10 分）を渡す', async () => {
    const { res } = await start(setup({ sso: idp() }).app);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://idp.example.com/authorize?x=1');
    expect(res.headers.get('set-cookie')).toMatch(
      new RegExp(`^${SSO_COOKIE}=[^;]+; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=600$`),
    );
  });

  it('戻ると、使える セッションの Cookie を渡し、戻り先を持って画面へ移す。SSO の Cookie は消させる', async () => {
    const { app } = setup({ sso: idp() });
    const res = await callback(app, (await start(app)).cookie);
    expect(res.headers.get('location')).toBe(
      'https://knowledge.example.com/login/done?next=%2Fnotes%2F1%3Fx%3D1',
    );
    const [cleared, session] = res.headers.getSetCookie();
    expect(cleared).toMatch(new RegExp(`^${SSO_COOKIE}=;.*Max-Age=0$`));
    expect(session).toMatch(new RegExp(`^${COOKIE}=[^;]+;.*Max-Age=604800$`));
    const me = await app.request('/api/v1/me', {
      headers: { cookie: session?.split(';')[0] ?? '' },
    });
    expect(await me.json()).toMatchObject({ handle: 'alice' });
  });

  it('本人確認の項目がない前の版の Cookie を持って戻っても、ログインでき、戻り先も失わない', async () => {
    const { app } = setup({ sso: idp() });
    const { cookie } = await start(app);
    const { confirm: _, ...old } = JSON.parse(
      Buffer.from(cookie.slice(SSO_COOKIE.length + 1), 'base64url').toString(),
    );
    const value = Buffer.from(JSON.stringify(old)).toString('base64url');
    const res = await callback(app, `${SSO_COOKIE}=${value}`);
    expect(res.headers.get('location')).toBe(
      'https://knowledge.example.com/login/done?next=%2Fnotes%2F1%3Fx%3D1',
    );
  });

  it.each([
    ['氏名', '佐藤 美紀', '佐藤 美紀'],
    ['タブを含む氏名', '佐藤 美紀', '佐藤\t美紀'],
    ['氏名なし', 'alice', null],
    ['空の氏名', 'alice', ''],
    ['51 文字の氏名', 'alice', 'あ'.repeat(51)],
    ['文字の向きを変える文字を含む氏名', 'alice', '佐藤\u202e美紀'],
  ])('%sが届いた初めての人もログインでき、表示名は「%s」になる', async (_, displayName, name) => {
    const { app } = setup({ sso: idp({ ...account, name }) });
    const res = await callback(app, (await start(app)).cookie);
    const me = await app.request('/api/v1/me', {
      headers: { cookie: res.headers.getSetCookie()[1]?.split(';')[0] ?? '' },
    });
    expect(await me.json()).toMatchObject({
      handle: 'alice',
      displayName,
      profileConfirmed: false,
    });
  });

  it.each([
    ['選んだ言語（en）', { locale: 'en' }, 'en'],
    ['知らない言語（fr）', { locale: 'fr' }, null],
    ['選んでいない', {}, null],
  ])('ログインの前に選んだ言語を戻りまで運んで残す：%s', async (_, query, locale) => {
    const { app, users } = setup({ sso: idp() });
    const res = await callback(app, (await start(app, '/', query)).cookie);
    expect(res.headers.get('location')).toBe('https://knowledge.example.com/login/done?next=%2F');
    expect(await users.findByEmail('alice@example.com')).toMatchObject({ locale });
  });

  it('メールのコードで登録した人が初めて SSO で入るときは、届いたコードで確かめてから同じユーザーにつなぐ', async () => {
    const { app, loggedIn, login, users, mailer, sessionCount } = setup({ sso: idp() });
    await loggedIn();
    await sessionCount();
    const res = await callback(app, (await start(app)).cookie);
    expect(res.headers.get('location')).toBe(
      'https://knowledge.example.com/login?sso=link_code&next=%2Fnotes%2F1%3Fx%3D1',
    );
    const [, challenge] = res.headers.getSetCookie();
    expect(challenge).toMatch(new RegExp(`^${LOGIN_COOKIE}=[^;]+;.*Max-Age=600$`));
    expect(await users.findBySsoIdentity(account)).toBeNull();

    const code = /\b(\d{6})\b/.exec(mailer.sent.at(-1)?.text ?? '')?.[1] ?? '';
    const linked = await login(code, challenge?.split(';')[0]);
    expect(linked.headers.get('set-cookie')).toMatch(
      new RegExp(`${COOKIE}=[^;]+;.*Max-Age=604800`),
    );
    expect(await users.findBySsoIdentity(account)).toMatchObject({ email: account.email });
    expect(await users.list({ text: '', filter: null, after: null, limit: 10 })).toHaveLength(1);
  });

  it('最近ログインしたブラウザーなら、コードを求めずに自分のユーザーへつなぐ', async () => {
    const { app, loggedIn, users } = setup({ sso: idp() });
    const session = await loggedIn();
    const res = await callback(app, `${(await start(app)).cookie}; ${session}`);
    expect(res.headers.get('location')).toContain('/login/done');
    expect(await users.findBySsoIdentity(account)).toMatchObject({ email: account.email });
  });

  it.each([
    ['Cookie がない（ほかのブラウザーで始めた）', undefined, '?code=good', '/'],
    ['ID プロバイダーで確かめられない', 'started', '?error=access_denied', '/notes/1?x=1'],
  ])('%sなら、セッションを作らずログインの画面へ戻す', async (_, started, query, next) => {
    const { app, sessionCount } = setup({ sso: idp() });
    const cookie = started && (await start(app)).cookie;
    const res = await callback(app, cookie, query);
    expect(res.headers.get('location')).toBe(
      `https://knowledge.example.com/login?${new URLSearchParams({ sso: 'failed', next })}`,
    );
    expect(await sessionCount()).toBe(0);
  });

  it('使えるアドレスが届かない人と承認待ちの人は、わけを添えてログインの画面へ戻す', async () => {
    const reason = async (options: Parameters<typeof setup>[0]) => {
      const { app, sessionCount } = setup(options);
      const res = await callback(app, (await start(app, '/')).cookie);
      expect(await sessionCount()).toBe(0);
      return res.headers.get('location');
    };
    expect(await reason({ sso: idp(account, false) })).toBe(
      'https://knowledge.example.com/login?sso=email&next=%2F',
    );
    expect(await reason({ sso: idp(), loginEnv: { requireApproval: true } })).toBe(
      'https://knowledge.example.com/login?sso=pending&next=%2F',
    );
  });

  it('SSO で届いたアドレスを使えず断ったとき、アドレスをログに書かない', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    setupLogger({ contextLocalStorage: new AsyncLocalStorage() });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const { app } = setup({ sso: idp(account, false) });
    await callback(app, (await start(app, '/')).cookie);
    const lines = warn.mock.calls.map(([line]) => String(line));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('"hasEmail":true');
    expect(lines[0]).not.toContain('alice');
  });

  it('本人確認のログインは、ID プロバイダーに確かめ直させ、確かめた時刻が届いたときだけ済ませる', async () => {
    const confirm = async (authenticatedAt: Date | null) => {
      const { app } = setup({ sso: idp({ ...account, authenticatedAt }) });
      const { res, cookie } = await start(app, '/', { confirm: '1' });
      expect(res.headers.get('location')).toBe('https://idp.example.com/authorize?confirm=1');
      const back = await callback(app, cookie);
      return [back.headers.get('location'), back.headers.getSetCookie().length];
    };
    expect(await confirm(now)).toEqual(['https://knowledge.example.com/login/done?next=%2F', 2]);
    // ログイン済みのまま通された（ブラウザーで URL から頼みを外した）か、時刻を知らせない
    for (const at of [new Date(now.getTime() - 15 * 60_000), null]) {
      expect(await confirm(at)).toEqual([
        'https://knowledge.example.com/login?sso=unconfirmed&next=%2F&confirm=1',
        1,
      ]);
    }
  });

  it('ログイン中に SSO で入り直すと、前のセッションは使えなくなる', async () => {
    const { app, loggedIn } = setup({ sso: idp() });
    const before = await loggedIn();
    await callback(app, `${(await start(app)).cookie}; ${before}`);
    expect((await app.request('/api/v1/me', { headers: { cookie: before } })).status).toBe(401);
  });

  it('ID プロバイダーに届かなければ、ログインの画面へ戻す', async () => {
    const down = idp();
    down.provider.begin = async () => {
      throw new Error('届かない');
    };
    const { res } = await start(setup({ sso: down }).app);
    expect(res.headers.get('location')).toBe(
      'https://knowledge.example.com/login?sso=failed&next=%2Fnotes%2F1%3Fx%3D1',
    );
  });

  it.each([
    ['JSON でない', 'foo'],
    ['形が違う', '123'],
  ])('SSO の Cookie の中身が%sなら、ログインの画面へ戻す', async (_, value) => {
    const { app } = setup({ sso: idp() });
    const res = await callback(app, `${SSO_COOKIE}=${Buffer.from(value).toString('base64url')}`);
    expect(res.headers.get('location')).toBe(
      'https://knowledge.example.com/login?sso=failed&next=%2F',
    );
  });

  it('ユーザーを保存できなければ、セッションを作らずログインの画面へ戻す', async () => {
    const { app, users, sessionCount } = setup({ sso: idp() });
    users.signIn = async () => {
      throw new Error('DB に届かない');
    };
    const res = await callback(app, (await start(app)).cookie);
    expect(res.headers.get('location')).toBe(
      'https://knowledge.example.com/login?sso=failed&next=%2Fnotes%2F1%3Fx%3D1',
    );
    expect(await sessionCount()).toBe(0);
  });

  it('ログインの画面を開いている間に管理者が SSO をやめていたら、ログインの画面へ戻す', async () => {
    const { res } = await start(setup().app, '/');
    expect(res.headers.get('location')).toBe(
      'https://knowledge.example.com/login?sso=failed&next=%2F',
    );
  });
});

describe('セッションでの認証', () => {
  it('ログインした Cookie で、自分の情報（GET /api/v1/me）を読める', async () => {
    const { app, loggedIn } = setup();
    const res = await app.request('/api/v1/me', { headers: { cookie: await loggedIn() } });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ handle: 'alice', displayName: 'alice' });
  });

  it('ログインした Cookie で、ノートの API も使える', async () => {
    const { app, loggedIn } = setup();
    const res = await app.request('/api/v1/notes/0190d000-0000-7000-8000-000000000000', {
      headers: { cookie: await loggedIn() },
    });
    // 認証は通り、ノートがないので 404
    expect(res.status).toBe(404);
  });

  it('Cookie がないか、知らないセッションなら 401', async () => {
    const { app } = setup();
    const cases: Record<string, string>[] = [{}, { cookie: `${COOKIE}=unknown` }];
    for (const headers of cases) {
      const res = await app.request('/api/v1/me', { headers });
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: 'UNAUTHORIZED' });
    }
  });

  it('期限が切れたセッションは 401', async () => {
    const { app, loggedIn, clock } = setup();
    const cookie = await loggedIn();
    clock.current = new Date(now.getTime() + SESSION_LIFETIME_MS);
    expect((await app.request('/api/v1/me', { headers: { cookie } })).status).toBe(401);
  });

  it('Bearer トークンでも自分の情報を読める', async () => {
    const { app, loggedIn, tokens } = setup();
    const me = await app.request('/api/v1/me', { headers: { cookie: await loggedIn() } });
    const alice = (await me.json()) as { id: string };
    tokens.insert({
      secret: 'token-secret',
      userId: alice.id,
      scopes: ['notes:read'],
      expiresAt: null,
      revokedAt: null,
    });
    const res = await app.request('/api/v1/me', {
      headers: { authorization: 'Bearer token-secret' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: alice.id });
  });
});

describe('自分の設定の変更（PATCH /api/v1/me）', () => {
  const patch = (headers: Record<string, string>, body: unknown) =>
    ({
      method: 'PATCH',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
    }) as const;

  it('エディタの表示方式を変えると、変えた自分の情報を返し、次に読んでもその方式になる', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    for (const editorMode of ['source', 'live'] as const) {
      const res = await app.request('/api/v1/me', patch({ cookie }, { editorMode }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ handle: 'alice', editorMode });
      const me = await app.request('/api/v1/me', { headers: { cookie } });
      expect(await me.json()).toMatchObject({ editorMode });
    }
  });

  it('表示する言語を変えると、変えた自分の情報を返し、次に読んでもその言語になる', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    for (const locale of ['en', 'ja'] as const) {
      const res = await app.request('/api/v1/me', patch({ cookie }, { locale }));
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ handle: 'alice', locale });
      const me = await app.request('/api/v1/me', { headers: { cookie } });
      expect(await me.json()).toMatchObject({ locale });
    }
  });

  it('案内を見たことを残す。見ていないことには戻せない', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    const res = await app.request('/api/v1/me', patch({ cookie }, { siteGuideSeen: true }));
    expect(await res.json()).toMatchObject({ siteGuideSeen: true });
    const back = await app.request('/api/v1/me', patch({ cookie }, { siteGuideSeen: false }));
    expect(back.status).toBe(400);
    const me = await app.request('/api/v1/me', { headers: { cookie } });
    expect(await me.json()).toMatchObject({ siteGuideSeen: true });
  });

  it('確認後に所属を変えたら古い自己紹介と名前をまとめて拒否し、確認し直せば保存できる', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    const save = (body: object) => app.request('/api/v1/me', patch({ cookie }, body));
    const empty = { affiliation: '', bio: '', interests: [] };
    const first = { ...empty, affiliation: '開発部' };
    const next = { ...first, bio: '検索担当' };
    expect((await save({ displayName: '名前' })).status).toBe(400);
    expect((await save({ introduction: first })).status).toBe(400);
    expect((await save({ baseDisplayName: 'alice' })).status).toBe(400);
    expect((await save({ baseIntroduction: empty, introduction: first })).status).toBe(200);
    const name = { displayName: '新しい名前', baseDisplayName: 'alice' };
    expect(
      (
        await save({
          ...name,
          baseIntroduction: empty,
          introduction: { ...empty, bio: '検索担当' },
        })
      ).status,
    ).toBe(409);
    expect(await (await app.request('/api/v1/me', { headers: { cookie } })).json()).toMatchObject({
      displayName: 'alice',
      introduction: first,
    });
    // 応答だけが届かなかったときは同じ要求を送り直せる
    for (const attempt of [1, 2]) {
      expect(
        (await save({ ...name, baseIntroduction: first, introduction: next })).status,
        String(attempt),
      ).toBe(200);
    }
    expect((await save({ ...name, displayName: '古い操作' })).status).toBe(409);
    expect(await (await app.request('/api/v1/me', { headers: { cookie } })).json()).toMatchObject({
      displayName: '新しい名前',
      introduction: next,
    });
  });
  it('表示名を変えると前後の空白を除いて保存し、表示名を決めたことになる。表示方式はそのまま', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    await app.request('/api/v1/me', patch({ cookie }, { editorMode: 'source' }));
    const res = await app.request(
      '/api/v1/me',
      patch({ cookie }, { baseDisplayName: 'alice', displayName: '  山田 太郎 ' }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      handle: 'alice',
      displayName: '山田 太郎',
      profileConfirmed: true,
      editorMode: 'source',
    });
    const me = await app.request('/api/v1/me', { headers: { cookie } });
    expect(await me.json()).toMatchObject({ displayName: '山田 太郎', profileConfirmed: true });
  });

  it('タブ・改行・行の区切り・制御文字は 1 つの空白にまとめて保存する', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    let baseDisplayName = 'alice';
    for (const displayName of ['山田\t太郎', '山田\n\n太郎', '山田\u2028太郎', '山田\u0000 太郎']) {
      const res = await app.request(
        '/api/v1/me',
        patch({ cookie }, { baseDisplayName, displayName }),
      );
      baseDisplayName = '山田 太郎';
      expect(await res.json()).toMatchObject({ displayName: '山田 太郎' });
    }
  });

  it('空・見えない文字だけ・向きを変える文字入り・長すぎる表示名は 400 で、表示名を変えない', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    for (const displayName of [
      '',
      '   ',
      '\u200b',
      '\u200b\u200d\ufeff',
      '山田\u202eabc',
      '\u200f山田',
      '山田\u061c',
      '\u3164',
      '\u2800 \u200b',
      '\ufe0f',
      '\u034f',
      '\u17b4',
      '\ufff9',
      '\ufffa\ufffb',
      '\u{13430}',
      'あ'.repeat(DISPLAY_NAME_MAX_LENGTH + 1),
      `\t${'あ'.repeat(DISPLAY_NAME_MAX_LENGTH)}`,
      null,
    ]) {
      const res = await app.request(
        '/api/v1/me',
        patch({ cookie }, { baseDisplayName: 'alice', displayName }),
      );
      expect(res.status).toBe(400);
    }
    const ok = await app.request(
      '/api/v1/me',
      patch(
        { cookie },
        { baseDisplayName: 'alice', displayName: 'あ'.repeat(DISPLAY_NAME_MAX_LENGTH) },
      ),
    );
    expect(ok.status).toBe(200);
    // 絵文字をつなぐゼロ幅接合子は、見える文字と一緒なら通す
    const emoji = await app.request(
      '/api/v1/me',
      patch(
        { cookie },
        {
          baseDisplayName: 'あ'.repeat(DISPLAY_NAME_MAX_LENGTH),
          displayName: '山田 👨\u200d💻 ❤\ufe0f e\u0301',
        },
      ),
    );
    expect(emoji.status).toBe(200);
  });

  it('自己紹介を変えると、空白をまとめ、同じ興味を除いて保存し、書いた日時を添えて返す', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    const res = await app.request(
      '/api/v1/me',
      patch(
        { cookie },
        {
          baseIntroduction: { affiliation: '', bio: '', interests: [] },
          introduction: {
            affiliation: ' 開発部\tデータ基盤 ',
            bio: 'DB の\n係です',
            interests: [' ベクトル検索 ', 'PDF', 'ｐｄｆ'],
          },
        },
      ),
    );
    expect(res.status).toBe(200);
    const introduction = {
      affiliation: '開発部 データ基盤',
      bio: 'DB の 係です',
      interests: ['ベクトル検索', 'PDF'],
      interestsUpdatedAt: expect.stringMatching(/^\d{4}-/),
    };
    expect(await res.json()).toMatchObject({ introduction, profileConfirmed: false });
    const me = await app.request('/api/v1/me', { headers: { cookie } });
    expect(await me.json()).toMatchObject({ introduction });
  });

  it('自己紹介はどれも空にできる。長すぎる・多すぎる・向きを変える文字・見えない文字だけ・区切りの入った興味は 400', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    const status = async (over: object) =>
      (
        await app.request(
          '/api/v1/me',
          patch(
            { cookie },
            {
              baseIntroduction: { affiliation: '', bio: '', interests: [] },
              introduction: { affiliation: '', bio: '', interests: [], ...over },
            },
          ),
        )
      ).status;
    expect(await status({})).toBe(200);
    expect(await status({ bio: 'あ'.repeat(BIO_MAX_LENGTH) })).toBe(200);
    for (const over of [
      { affiliation: 'あ'.repeat(AFFILIATION_MAX_LENGTH + 1) },
      { bio: 'あ'.repeat(BIO_MAX_LENGTH + 1) },
      { bio: '山田\u202eabc' },
      { bio: '\u200b' },
      { interests: [''] },
      { interests: ['a、b'] },
      { interests: ['あ'.repeat(INTEREST_MAX_LENGTH + 1)] },
      { interests: Array.from({ length: INTERESTS_MAX + 1 }, (_, i) => `興味${i}`) },
      { interests: undefined },
    ])
      expect(await status(over)).toBe(400);
  });

  it('知らない表示方式は 400 で、設定を変えない', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    for (const body of [
      { editorMode: 'wysiwyg' },
      { locale: 'fr' },
      { locale: null },
      { editorMode: null },
      { notificationMails: {} },
      { notificationMails: { follow: false } },
      { notificationMails: { published: true } },
      { notificationMails: { published: 'none' } },
      {},
    ]) {
      const res = await app.request('/api/v1/me', patch({ cookie }, body));
      expect(res.status).toBe(400);
    }
    const me = await app.request('/api/v1/me', { headers: { cookie } });
    expect(await me.json()).toMatchObject({ editorMode: null, profileConfirmed: false });
  });

  it('通知のメールは、書いた種類だけ変える', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    const change = async (notificationMails: Record<string, boolean | string>) => {
      const res = await app.request('/api/v1/me', patch({ cookie }, { notificationMails }));
      expect(res.status).toBe(200);
      return ((await res.json()) as { notificationMails: unknown }).notificationMails;
    };
    const on = {
      published: 'all',
      comment: true,
      reply: true,
      mention: true,
      shared: true,
      invited: true,
      like: true,
      link: true,
      weekly: true,
    };
    expect(await change({ like: false })).toEqual({ ...on, like: false });
    expect(await change({ link: false })).toEqual({ ...on, like: false, link: false });
    expect(await change({ like: true, link: true, mention: false })).toEqual({
      ...on,
      mention: false,
    });
    expect(await change({ published: 'following' })).toEqual({
      ...on,
      mention: false,
      published: 'following',
    });
  });

  it('ログインしていなければ 401、Bearer トークンでは 403 で、設定を変えない', async () => {
    const { app, loggedIn, tokens } = setup();
    const cookie = await loggedIn();
    const alice = (await (await app.request('/api/v1/me', { headers: { cookie } })).json()) as {
      id: string;
    };
    tokens.insert({
      secret: 'token-secret',
      userId: alice.id,
      scopes: ['notes:write'],
      expiresAt: null,
      revokedAt: null,
    });
    expect((await app.request('/api/v1/me', patch({}, { editorMode: 'source' }))).status).toBe(401);
    const res = await app.request(
      '/api/v1/me',
      patch({ authorization: 'Bearer token-secret' }, { editorMode: 'source' }),
    );
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'FORBIDDEN' });
    const me = await app.request('/api/v1/me', { headers: { cookie } });
    expect(await me.json()).toMatchObject({ editorMode: null });
  });
});

describe('ログイン中の入り直し（重要な操作の前の本人確認）', () => {
  it('前のセッションは使えなくなる。失敗したら前のまま使える', async () => {
    const { app, loggedIn, requestCode, login } = setup();
    const before = await loggedIn();
    const me = async () =>
      (await app.request('/api/v1/me', { headers: { cookie: before } })).status;
    const { cookie, code } = await requestCode();
    expect(
      (await login(code === '000000' ? '000001' : '000000', `${cookie}; ${before}`)).status,
    ).toBe(401);
    expect(await me()).toBe(200);
    expect((await login(code, `${cookie}; ${before}`)).status).toBe(200);
    expect(await me()).toBe(401);
  });
});

describe('ログアウト（POST /api/v1/auth/logout）', () => {
  it('セッションを消して Cookie を消させ、その Cookie はもう使えない', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    const res = await app.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('set-cookie')).toBe(
      `${COOKIE}=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0`,
    );
    expect((await app.request('/api/v1/me', { headers: { cookie } })).status).toBe(401);
  });

  it('ログインしていなくても 204', async () => {
    const { app } = setup();
    const res = await app.request('/api/v1/auth/logout', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
    });
    expect(res.status).toBe(204);
  });

  it('Content-Type も Origin もない POST は、ほかのサイトからのフォーム送信と見分けられないので 403', async () => {
    const { app, loggedIn } = setup();
    const cookie = await loggedIn();
    const res = await app.request('/api/v1/auth/logout', { method: 'POST', headers: { cookie } });
    expect(res.status).toBe(403);
    expect((await app.request('/api/v1/me', { headers: { cookie } })).status).toBe(200);
  });
});
