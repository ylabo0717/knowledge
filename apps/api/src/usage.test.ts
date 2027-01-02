import { randomUUID } from 'node:crypto';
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
  type UsageFacts,
  uuidV7Ids,
} from '@knowledge/adapters';
import { MAIL_VISIT_MARK, USAGE_FOLLOW_DAYS, usageMetric } from '@knowledge/contract';
import { linkFromMail, NOTE_FOLLOW_DAYS, type TokenScope, type UsageEvent } from '@knowledge/core';
import { setupLogger } from '@knowledge/logger';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { seenTarget } from './testing.js';
import { ANONYMOUS_STUMBLES_PER_HOUR } from './usage.js';

/** UTC ではまだ 28 日だが、日本時間では 29 日の 0 時 30 分 */
const now = new Date('2026-11-29T00:30:00+09:00');
const today = '2026-11-29';

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

/** 認証の値を要求のヘッダーにする。Cookie（セッション）ならそのまま、それ以外は Authorization（トークン） */
const credential = (auth: string): Record<string, string> =>
  auth.startsWith(`${SESSION_COOKIE}=`) ? { cookie: auth } : { authorization: auth };

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは、テストから直接書く */
function setup({
  record,
  facts,
}: {
  record?: (event: UsageEvent) => Promise<void>;
  facts?: UsageFacts;
} = {}) {
  const usage = new MemoryUsageEventRepository();
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const notes = new MemoryNoteRepository(users);
  const loginAttempts = new MemoryLoginAttemptRepository();
  const suggestions = new MemorySuggestionRepository(users, notes);
  const app = createApp({
    notes,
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
    reviews: new MemoryReviewRepository(users, notes, suggestions),
    peerReviews: new MemoryPeerReviewRepository(users, notes, suggestions),
    notifications: new MemoryNotificationRepository(),
    views: new MemoryNoteViewRepository(),
    usage: record === undefined ? usage : { record },
    usageStats: new MemoryUsageStatsRepository(facts),
    tokens,
    operationRequests: new MemoryOperationRequestRepository(tokens),
    loginCodes: new MemoryLoginCodeRepository(),
    mailer: new MemoryMailer(),
    mailServer: memoryMailServer(),
    ...memorySemanticSearch(),
    ssoServer: memorySsoServer(),
    users,
    auditLogs: new MemoryAuditLogRepository(users),
    webhooks: new MemoryWebhookRepository(users),
    siteSettings: new MemorySiteSettingsRepository(users),
    adminEmails: new Set<string>(),
    settingGroups: new MemorySettingGroupRepository(users),
    loginEnv: {},
    sessions,
    loginAttempts,
    ids: uuidV7Ids,
    clock: { now: () => now },
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown) => ({
        html: `<p>${markdown}</p>`,
        links: [],
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      }),
    },
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  /** ユーザーを作る。token はトークン（Authorization の値と ID）、session はセッションの Cookie を返す */
  const user = (handle: string, { role = 'member' }: { role?: 'member' | 'admin' } = {}) => {
    const id = users.insert({ handle, displayName: `${handle} さん`, role });
    const token = (scopes: TokenScope[] = ['notes:write']) => {
      const secret = `secret-${crypto.randomUUID()}`;
      const tokenId = tokens.insert({
        secret,
        userId: id,
        scopes,
        expiresAt: null,
        revokedAt: null,
      });
      return { auth: `Bearer ${secret}`, secret, tokenId };
    };
    const session = async () =>
      `${SESSION_COOKIE}=${await sessions.create({ userId: id, expiresAt: new Date(now.getTime() + 7 * 86_400_000) })}`;
    return { id, token, session };
  };

  const send = (method: string, path: string, auth?: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...(auth === undefined ? {} : credential(auth)),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** ノートを作って公開し、その ID を返す */
  const createPublished = async (auth: string, visibility: 'public' | 'private' = 'public') => {
    const created = await send('POST', '/notes', auth, {
      title: '題',
      markdown: '本文',
      visibility,
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const res = await app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers: { ...credential(auth), 'content-type': 'application/json', 'if-match': '0' },
      body: await seenTarget(app, id, {
        ...credential(auth),
        'content-type': 'application/json',
        'if-match': '0',
      }),
    });
    expect(res.status).toBe(200);
    return id;
  };

  /** そのトークンで /mcp につないだクライアント */
  const connect = async (secret: string) => {
    const client = new Client({ name: 'test', version: '0.0.0' });
    await client.connect(
      new StreamableHTTPClientTransport(new URL('http://localhost/mcp'), {
        requestInit: { headers: { authorization: `Bearer ${secret}` } },
        fetch: async (url, init) => app.request(String(url), init),
      }),
    );
    return client;
  };

  /** ログインの前のつまずきが、いまの 1 時間にさらに times 回あったことにする。上限までの要求を実際には送らない */
  const addAnonymousStumbles = async (times: number) => {
    const inAnHour = new Date(now.getTime() + 60 * 60 * 1000);
    for (let i = 0; i < times; i++) await loginAttempts.hit('stumble', now, inAnHour);
  };

  return {
    app,
    user,
    send,
    createPublished,
    connect,
    addAnonymousStumbles,
    recorded: () => usage.recorded(),
  };
}

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ status, code });
};

const uuid = () => crypto.randomUUID();

describe('POST /usage-events', () => {
  it('画面のセッションで送ると 204 で、その人・画面の経路・日本時間の日で記録する', async () => {
    const s = setup();
    const bob = s.user('bob');
    const event = { id: uuid(), kind: 'note_open', noteId: uuid(), from: 'feed', seconds: 0 };

    const res = await s.send('POST', '/usage-events', await bob.session(), event);
    expect(res.status).toBe(204);
    expect(s.recorded()).toEqual([{ ...event, userId: bob.id, channel: 'web', day: today }]);
  });

  it('見ていた時間を同じ id で送り直すと、1 件のまま秒数を伸ばす', async () => {
    const s = setup();
    const bob = await s.user('bob').session();
    const event = { id: uuid(), kind: 'note_open', noteId: uuid(), from: 'feed' };
    for (const seconds of [0, 75, 30]) {
      const res = await s.send('POST', '/usage-events', bob, { ...event, seconds });
      expect(res.status).toBe(204);
    }
    expect(s.recorded()).toMatchObject([{ id: event.id, seconds: 75 }]);
  });

  it('画面のつまずきは、API の操作の名前なしで記録する', async () => {
    const s = setup();
    const bob = await s.user('bob').session();
    const event = { id: uuid(), kind: 'stumble', code: 'PAGE_NOT_FOUND' };
    expect((await s.send('POST', '/usage-events', bob, event)).status).toBe(204);
    expect(s.recorded()).toMatchObject([{ ...event, operation: null }]);
  });

  it('トークンからは 403、ログインしていなければ 401、形が違えば 400 で、どれも記録しない', async () => {
    const s = setup();
    const bob = s.user('bob');
    const event = { id: uuid(), kind: 'publish_check', noteId: uuid() };
    await expectProblem(
      await s.send('POST', '/usage-events', bob.token().auth, event),
      403,
      'FORBIDDEN',
    );
    await expectProblem(
      await s.send('POST', '/usage-events', undefined, event),
      401,
      'UNAUTHORIZED',
    );
    await expectProblem(
      await s.send('POST', '/usage-events', await bob.session(), { ...event, noteId: 'x' }),
      400,
      'BAD_REQUEST',
    );
    expect(s.recorded()).toEqual([]);
  });
});

describe('利用の記録の残し方', () => {
  const path = '/admin/settings/usage-records';
  const initial = { keepSearchWords: true, retentionDays: null };
  const strict = { keepSearchWords: false, retentionDays: 90 };

  it('管理者が変えると、ログインしていない人にも見え、次の検索から言葉を残さない。先に変わっていれば 409', async () => {
    const s = setup();
    const root = await s.user('root', { role: 'admin' }).session();
    const shown = async () => (await s.send('GET', '/usage-records')).json();
    expect(await shown()).toEqual(initial);
    const search = { kind: 'search', q: '有給', place: 'page', results: 3 };
    await s.send('POST', '/usage-events', root, { id: uuid(), ...search });

    const saved = await s.send('PATCH', path, root, { ...strict, base: initial });
    expect(await saved.json()).toEqual(strict);
    expect(await shown()).toEqual(strict);
    expect(await (await s.send('GET', path, root)).json()).toEqual(strict);
    await s.send('POST', '/usage-events', root, { id: uuid(), ...search });
    expect(s.recorded()).toMatchObject([{ q: '有給' }, { q: null, results: 3 }]);

    const late = { keepSearchWords: true, retentionDays: 365, base: initial };
    const conflicted = await s.send('PATCH', path, root, late);
    expect(conflicted.status).toBe(409);
    expect(await conflicted.json()).toMatchObject({ data: { current: strict } });
  });

  it('変えられるのは管理者のセッションだけ。選べない日数は 400 で、保存しない', async () => {
    const s = setup();
    const root = s.user('root', { role: 'admin' });
    for (const auth of [await s.user('bob').session(), root.token().auth]) {
      await expectProblem(await s.send('GET', path, auth), 403, 'FORBIDDEN');
      const res = await s.send('PATCH', path, auth, { ...strict, base: initial });
      await expectProblem(res, 403, 'FORBIDDEN');
    }
    for (const retentionDays of [0, 30, '90', undefined]) {
      const body = { ...strict, retentionDays, base: initial };
      const res = await s.send('PATCH', path, await root.session(), body);
      await expectProblem(res, 400, 'BAD_REQUEST');
    }
    expect(await (await s.send('GET', '/usage-records')).json()).toEqual(initial);
  });
});

describe('記録できなかったとき', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** DB の失敗の文には、SQL の引数（検索した言葉とだれか）が入る */
  const failing = () =>
    setup({
      record: async (event) => {
        throw Object.assign(new Error(`Failed query: insert … params: ${JSON.stringify(event)}`), {
          code: '57P01',
        });
      },
    });

  it.each([
    ['画面', 'POST'],
    ['トークン', 'GET'],
  ])('%sからの検索の言葉とだれかを、ログに書かない', async (_, method) => {
    vi.stubEnv('NODE_ENV', 'production');
    setupLogger();
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const s = failing();
    const bob = s.user('bob');
    const res =
      method === 'POST'
        ? await s.send('POST', '/usage-events', await bob.session(), {
            id: uuid(),
            kind: 'search',
            q: '人事評価',
            place: 'page',
            results: 1,
          })
        : await s.send('GET', '/search?q=%E4%BA%BA%E4%BA%8B%E8%A9%95%E4%BE%A1', bob.token().auth);

    // 記録できなくても、画面には知らせない
    expect(res.status).toBe(method === 'POST' ? 204 : 200);
    expect(logged).toHaveBeenCalledTimes(1);
    const line = String(logged.mock.calls[0]?.[0]);
    expect(line).toContain('57P01');
    expect(line).not.toContain('人事評価');
    expect(line).not.toContain(bob.id);
  });
});

describe('トークンでの検索の記録', () => {
  it('REST と MCP の検索を、入口を経路にして 1 回ずつ記録する。画面のセッションの検索は、画面が送るので記録しない', async () => {
    const s = setup();
    const bob = s.user('bob');
    const { auth, secret } = bob.token();
    await s.send('GET', '/search?q=%E6%9C%89%E7%B5%A6', auth);
    const client = await s.connect(secret);
    await client.callTool({ name: 'search_notes', arguments: { q: 'VPN' } });
    await client.close();
    await s.send('GET', '/search?q=%E7%94%BB%E9%9D%A2', await bob.session());

    const common = { kind: 'search', place: 'token', results: 0, userId: bob.id, day: today };
    expect(s.recorded()).toMatchObject([
      { ...common, channel: 'api', q: '有給' },
      { ...common, channel: 'mcp', q: 'VPN' },
    ]);
  });

  it('記録できなくても、検索の結果は返す', async () => {
    const s = setup({
      record: async () => {
        throw new Error('DB につながらない');
      },
    });
    const res = await s.send('GET', '/search?q=VPN', s.user('bob').token().auth);
    expect(res.status).toBe(200);
  });
});

describe('断った操作（つまずき）の記録', () => {
  const missing = `/notes/${uuid()}`;

  it('画面からの書き込みを断ると、操作の名前とエラーの種類を記録する', async () => {
    const s = setup();
    const bob = s.user('bob');
    await expectProblem(
      await s.send('PUT', `${missing}/like`, await bob.session()),
      404,
      'NOT_FOUND',
    );
    expect(s.recorded()).toMatchObject([
      {
        kind: 'stumble',
        operation: 'notes.like',
        code: 'NOT_FOUND',
        userId: bob.id,
        channel: 'web',
      },
    ]);
  });

  it('読み取り、トークンの要求、ログインしていない要求、画面が自動で送る要求は記録しない', async () => {
    const s = setup();
    const bob = s.user('bob');
    const session = await bob.session();
    const token = bob.token().auth;
    expect((await s.send('GET', missing, session)).status).toBe(404);
    expect((await s.send('PUT', `${missing}/like`, token)).status).toBe(404);
    expect((await s.send('PUT', `${missing}/like`)).status).toBe(401);
    expect((await s.send('POST', `${missing}/views`, session, {})).status).toBe(404);
    expect((await s.send('POST', '/preview', session, {})).status).toBe(400);
    expect(s.recorded()).toEqual([]);
  });

  it('書いた人と違う人がログインしているので断った書き込みは、ログインしている人のつまずきにしない', async () => {
    const s = setup();
    const res = await s.app.request('/api/v1/notes', {
      method: 'POST',
      headers: {
        cookie: await s.user('bob').session(),
        'content-type': 'application/json',
        'x-knowledge-writer': s.user('carol').id,
      },
      body: '{}',
    });
    await expectProblem(res, 409, 'OTHER_USER');
    expect(s.recorded()).toEqual([]);
  });

  it('一時 URL へのアップロードを断っても記録しない。送るのは画面の人ではなく、トークンでつないだ AI なので', async () => {
    const s = setup();
    const issued = await s.send('POST', '/attachments/upload-urls', s.user('bob').token().auth);
    const { url } = (await issued.json()) as { url: string };
    const form = new FormData();
    form.append('file', new File([new Uint8Array([0x4d, 0x5a, 0x90, 0])], 'tool.exe'));
    const res = await s.app.request(new URL(url).pathname, { method: 'POST', body: form });
    await expectProblem(res, 415, 'UNSUPPORTED_MEDIA_TYPE');
    expect(s.recorded()).toEqual([]);
  });

  it('ログインの失敗は、だれかを付けずに記録する。だれでも送れるので 1 時間の上限で止める', async () => {
    const s = setup();
    const login = () => s.send('POST', '/auth/login', undefined, { code: '123456' });
    await expectProblem(await login(), 401, 'LOGIN_FAILED');
    expect(s.recorded()).toMatchObject([
      { kind: 'stumble', operation: 'auth.login', code: 'LOGIN_FAILED', userId: null },
    ]);

    // 記録した 1 回と合わせて、上限の 1 回手前まで進める
    await s.addAnonymousStumbles(ANONYMOUS_STUMBLES_PER_HOUR - 2);
    await login();
    expect(s.recorded()).toHaveLength(2);
    await expectProblem(await login(), 401, 'LOGIN_FAILED');
    expect(s.recorded()).toHaveLength(2);
  });

  it('記録できなくても、元のエラーをそのまま返す', async () => {
    const s = setup({
      record: async () => {
        throw new Error('DB につながらない');
      },
    });
    const bob = await s.user('bob').session();
    await expectProblem(await s.send('PUT', `${missing}/like`, bob), 404, 'NOT_FOUND');
  });
});

describe('利用の統計', () => {
  const alice = crypto.randomUUID();
  const facts: UsageFacts = {
    registrations: [{ userId: alice, day: '2026-10-05', disabled: false }],
    activeDays: ['2026-10-05', '2026-11-03', '2026-11-27', '2026-11-28'].map((day) => ({
      userId: alice,
      day,
      reads: 2,
      published: day === '2026-11-28' ? 1 : 0,
      quests: 2,
      found: 1,
    })),
    shared: [],
    openings: [{ userId: alice, day: '2026-11-28', from: 'search', seconds: 30 }],
    reactions: [],
    quests: [
      {
        userId: alice,
        day: '2026-11-28',
        first: 'オンボ',
        last: 'オンボーディング',
        outcome: 'retried',
      },
    ],
    stumbles: [
      { userId: alice, day: '2026-11-28', operation: 'comments.create', code: 'FORBIDDEN' },
    ],
    uses: [
      { userId: alice, day: '2026-11-28', feature: 'like' },
      { userId: alice, day: '2026-11-28', feature: 'tag' },
    ],
    visits: [
      { userId: alice, day: '2026-11-27', from: 'mail', count: 2 },
      { userId: alice, day: '2026-11-28', from: 'direct', count: 1 },
    ],
    checks: [{ day: '2026-11-20', outcome: 'reopened' }],
    notes: [{ day: '2026-11-20', readers: 4, reactedAfterDays: 0 }],
    articles: [
      {
        ...{ id: crypto.randomUUID(), title: '経費の締め日', ownerId: alice, characters: 900 },
        tags: ['Expense'],
        days: [{ day: '2026-11-20', reads: 4, likes: 1, seconds: [30] }],
      },
    ],
  };
  const inNovember = (metric: string) =>
    `/usage/series?metric=${metric}&unit=month&from=2026-11-01&to=2026-11-29`;
  const paths = [
    '/usage/series?metric=active_users&unit=month&from=2026-10-01&to=2026-11-29',
    '/usage/distribution',
    '/usage/people',
    '/usage/retention',
    '/usage/searches',
    '/usage/reading',
    '/usage/writing',
    '/usage/content',
    ...usageMetric.options.map(inNovember),
    '/usage/metrics',
  ];

  it('管理者は、人の内訳と開いたきっかけを読める。応答に人の ID は入らない', async () => {
    const s = setup({ facts });
    const admin = await s.user('admin', { role: 'admin' }).session();
    const res = await s.send('GET', '/usage/people?from=2026-11-01&to=2026-11-28', admin);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text).not.toContain(alice);
    const found = JSON.parse(text);
    expect(found).toMatchObject({
      recordedSince: '2026-10-05',
      people: 1,
      used: { published: 1, readOnly: 0, neither: 0 },
      visits: {
        recordedSince: '2026-11-27',
        sources: [
          { from: 'direct', people: 1, count: 1 },
          { from: 'mail', people: 1, count: 2 },
          { from: 'link', people: 0, count: 0 },
        ],
        mailOnly: 0,
      },
    });
    expect(found.acts).toContainEqual({ act: 'like', during: 1, before: 0, never: 0 });
    expect(found.acts).toContainEqual({ act: 'comment', during: 0, before: 0, never: 1 });
  });

  it('管理者は、推移・分布・継続を読める。応答に人の ID は入らない', async () => {
    const s = setup({ facts });
    const admin = await s.user('admin', { role: 'admin' }).session();
    const read = async (path: string) => {
      const res = await s.send('GET', path, admin);
      expect(res.status).toBe(200);
      const text = await res.text();
      expect(text).not.toContain(alice);
      return JSON.parse(text);
    };
    const [series, distribution, retention] = [
      await read('/usage/series?metric=active_users&unit=month&from=2026-10-01&to=2026-11-29'),
      await read('/usage/distribution'),
      await read('/usage/retention'),
    ];
    expect(series).toMatchObject({
      metric: 'active_users',
      recordedSince: '2026-10-05',
      // 10 月は、4 日までの記録が残っていない
      points: [
        { from: '2026-10-01', to: '2026-10-31', complete: false, users: 1, first: 1 },
        { from: '2026-11-01', to: '2026-11-30', complete: false, users: 1, continuing: 1 },
      ],
    });
    expect(distribution).toMatchObject({ people: 1, recent: { from: '2026-11-01' } });
    expect(distribution.recent.segments).toContainEqual(
      expect.objectContaining({ min: 1, people: 1, publishers: 1, topEntrance: 'search' }),
    );
    expect(retention.steps).toMatchObject({ people: 1, read: 1, published: 0 });

    const week = await read('/usage/distribution?from=2026-11-22&to=2026-11-28');
    const range = { from: '2026-11-22', to: '2026-11-28' };
    expect(week).toMatchObject({ reads: range, published: range, recent: range });
  });

  it('探した言葉と、記事の開き方・読み方を読める。応答に人の ID は入らない', async () => {
    const s = setup({ facts });
    const admin = await s.user('admin', { role: 'admin' }).session();
    const read = async (path: string) => {
      const text = await (await s.send('GET', path, admin)).text();
      expect(text).not.toContain(alice);
      return JSON.parse(text);
    };
    expect(await read(inNovember('quests'))).toMatchObject({
      metric: 'quests',
      points: [{ from: '2026-11-01', quests: 6, found: 3 }],
    });
    expect(await read('/usage/searches')).toMatchObject({
      from: '2026-11-01',
      quests: { direct: 0, retried: 1 },
      words: { total: 1, items: [{ q: 'オンボーディング', people: 1, unfoundPeople: 0 }] },
      retried: { items: [{ first: 'オンボ', found: 'オンボーディング', people: 1 }] },
    });
    expect(await read('/usage/reading')).toMatchObject({
      openings: { count: 1, averageSeconds: 30 },
      entrances: [{ from: 'search', people: 1 }],
      stumbles: { people: 1, items: [{ operation: 'comments.create', count: 1 }] },
    });
    expect(await read('/usage/reading?to=2026-11-27')).toMatchObject({ openings: { count: 0 } });
  });

  it('公開した人の推移と、公開までの進み方・受け取られ方を読める。応答に人の ID は入らない', async () => {
    const s = setup({ facts });
    const admin = await s.user('admin', { role: 'admin' }).session();
    const read = async (path: string) => {
      const text = await (await s.send('GET', path, admin)).text();
      expect(text).not.toContain(alice);
      return JSON.parse(text);
    };
    expect(await read(inNovember('publishers'))).toMatchObject({
      metric: 'publishers',
      points: [{ from: '2026-11-01', users: 1, first: 1 }],
    });
    expect(await read('/usage/writing')).toMatchObject({
      publications: { count: 1, people: 1 },
      stumbles: { people: 0, items: [] },
      followed: { from: '2026-10-25', to: '2026-11-21', notes: 1, checks: { reopened: 1 } },
    });
    expect(await read('/usage/writing?to=2026-11-26')).toMatchObject({
      followed: { to: '2026-11-19', notes: 0, checks: { reopened: 0 } },
    });
  });

  it('記事の読まれ方を、タグごと・記事ごと・期間ごとに読める。応答に人の ID は入らない', async () => {
    const s = setup({ facts });
    const admin = await s.user('admin', { role: 'admin' }).session();
    const read = async (path: string) => {
      const text = await (await s.send('GET', path, admin)).text();
      expect(text).not.toContain(alice);
      return JSON.parse(text);
    };
    expect(await read('/usage/content')).toMatchObject({
      ...{ published: 1, readNotes: 1, reads: 4, likes: 1, averageSeconds: 30 },
      tags: { total: 1, items: [{ tag: 'expense', reads: 4, writers: 1 }] },
      notes: { total: 1, items: [{ title: '経費の締め日', reads: 4, characters: 900 }] },
    });
    // 記録は 2026-10-05 からなので、11-27 と 11-28 の前の 2 日はそろい、昨日までの 28 日の前（10-04 から）は 1 日足りない
    const both = '/usage/content?from=2026-11-27&to=2026-11-28';
    expect((await read(both)).previous).toBeNull();
    expect((await read(`${both}&compare=true`)).previous).toMatchObject({
      from: '2026-11-25',
      to: '2026-11-26',
      tags: [{ tag: 'expense' }],
    });
    expect((await read('/usage/content?compare=true')).previous).toBeNull();
    expect(await read(inNovember('reads'))).toMatchObject({
      metric: 'reads',
      points: [{ from: '2026-11-01', reads: 4, tags: [{ tag: 'expense', reads: 4 }] }],
    });
  });

  it('言葉と記事を何件まで返すかを選べる。省くと 100 件で、1,000 件を超えると 400', async () => {
    const [quest, article] = [facts.quests[0], facts.articles[0]];
    if (quest === undefined || article === undefined) throw new Error('探しものと記事がない');
    const many = Array.from({ length: 101 }, (_, i) => `言葉${i}`);
    const s = setup({
      facts: {
        ...facts,
        quests: many.map((q) => ({ ...quest, last: q })),
        articles: many.map((title) => ({ ...article, id: randomUUID(), title })),
      },
    });
    const admin = await s.user('admin', { role: 'admin' }).session();
    for (const [path, list] of [
      ['/usage/searches', 'words'],
      ['/usage/content', 'notes'],
    ]) {
      const read = async (limit: string) => (await s.send('GET', `${path}${limit}`, admin)).json();
      for (const [limit, count] of [
        ['', 100],
        ['?limit=3', 3],
        ['?limit=1000', 101],
      ] as const) {
        const { total, items } = (await read(limit))[list as string];
        expect([total, items.length]).toEqual([101, count]);
      }
      expect((await s.send('GET', `${path}?limit=1001`, admin)).status).toBe(400);
    }
  });

  it('使う頻度を、期間ごとに返す', async () => {
    const s = setup({ facts });
    const admin = await s.user('admin', { role: 'admin' }).session();
    const res = await s.send(
      'GET',
      '/usage/series?metric=frequency&unit=week&from=2026-11-28&to=2026-11-29',
      admin,
    );
    // 11-28 までの 28 日の 4 週のうち、2 週に使った
    expect(await res.json()).toMatchObject({
      metric: 'frequency',
      points: [{ complete: false, weekly: 0.5 }],
    });
  });

  it.each([
    '/usage/series?metric=active_users&unit=day&from=0000-01-01',
    '/usage/distribution?to=0000-01-01',
    '/usage/searches?from=0000-01-01&to=0000-01-02',
    '/usage/reading?from=0000-01-01&to=0000-01-02',
    '/usage/writing?to=1969-12-31',
    '/usage/content?to=0000-02-29',
  ])('1970 年より前の日は 400 で断る（%s）', async (path) => {
    const s = setup({ facts });
    const { auth } = s.user('admin', { role: 'admin' }).token(['usage:read']);
    const res = await s.send('GET', path, auth);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ code: 'BAD_REQUEST' });
  });

  it.each(paths)(
    '%s は、管理者の usage:read のトークンなら読め、一般の人とほかのトークンには 403、ログインしていなければ 401',
    async (path) => {
      const s = setup({ facts });
      const admin = s.user('admin', { role: 'admin' });
      const bob = s.user('bob');
      expect((await s.send('GET', path, admin.token(['usage:read']).auth)).status).toBe(200);
      // bob は、管理者だったときに発行したトークンをまだ持っている
      const former = bob.token(['usage:read']).auth;
      for (const auth of [await bob.session(), former, admin.token(['notes:write']).auth]) {
        expect((await s.send('GET', path, auth)).status).toBe(403);
      }
      expect((await s.send('GET', path)).status).toBe(401);
    },
  );

  it('usage:read だけのトークンでは、ノートも管理者向けの API も読めない', async () => {
    const s = setup({ facts });
    const { auth } = s.user('admin', { role: 'admin' }).token(['usage:read']);
    for (const path of ['/notes', '/admin/users', '/admin/settings']) {
      expect((await s.send('GET', path, auth)).status).toBe(403);
    }
  });

  it('指標の一覧は、選べる指標のすべてに数え方を付け、記録を始めた日を返す', async () => {
    const s = setup({ facts });
    const { auth } = s.user('admin', { role: 'admin' }).token(['usage:read']);
    const body = (await (await s.send('GET', '/usage/metrics', auth)).json()) as {
      recordedSince: string;
      notesSince: string;
      metrics: { metric: string }[];
    };
    expect(body.recordedSince).toBe('2026-10-05');
    // facts でいちばん早くノートを見せた日
    expect(body.notesSince).toBe('2026-11-20');
    for (const { metric } of body.metrics) {
      const res = await s.send('GET', `/usage/series?metric=${metric}&unit=month`, auth);
      expect(await res.json()).toMatchObject({ metric });
    }
  });

  it('MCP のツールは、REST と同じ統計を返す。使えないトークンには見せない', async () => {
    const s = setup({ facts });
    const admin = s.user('admin', { role: 'admin' });
    const { secret, auth } = admin.token(['usage:read']);
    const ai = await s.connect(secret);
    const usageTools = async (client: Awaited<ReturnType<typeof s.connect>>) =>
      (await client.listTools()).tools.map((t) => t.name).filter((name) => /usage/.test(name));
    const series = { metric: 'active_users', unit: 'month', from: '2026-10-01', to: '2026-11-29' };
    const calls: [string, string, Record<string, string>][] = [
      ['list_usage_metrics', '/usage/metrics', {}],
      ['get_usage_series', '/usage/series', series],
      ['get_usage_distribution', '/usage/distribution', {}],
      ['get_usage_people', '/usage/people', { from: '2026-11-01', to: '2026-11-28' }],
      ['get_usage_retention', '/usage/retention', {}],
      ['get_usage_reading', '/usage/reading', { to: '2026-11-28' }],
      ['get_usage_writing', '/usage/writing', {}],
      ['list_usage_searches', '/usage/searches', {}],
      ['list_usage_content', '/usage/content', {}],
    ];
    expect((await usageTools(ai)).toSorted()).toEqual(calls.map(([name]) => name).toSorted());
    expect(ai.getInstructions()).toContain('先に list_usage_metrics');
    for (const [name, path, args] of calls) {
      const result = await ai.callTool({ name, arguments: args });
      const rest = await s.send('GET', `${path}?${new URLSearchParams(args)}`, auth);
      expect(rest.status).toBe(200);
      expect(result.structuredContent).toEqual(await rest.json());
    }

    const former = s.user('bob').token(['usage:read']).secret;
    for (const other of [former, admin.token(['notes:write']).secret]) {
      const client = await s.connect(other);
      expect(await usageTools(client)).toEqual([]);
      expect(client.getInstructions()).not.toContain('list_usage_metrics');
    }
  });

  it('暦にない日や、知らない単位は 400', async () => {
    const s = setup({ facts });
    const admin = await s.user('admin', { role: 'admin' }).session();
    for (const path of [
      '/usage/distribution?to=2026-02-30',
      '/usage/series?metric=active_users&unit=hour&from=2026-10-01&to=2026-11-29',
    ]) {
      expect((await s.send('GET', path, admin)).status).toBe(400);
    }
  });
});

it('画面が推移をずらす日数は、公開や確認のあとを追う日数と同じ', () => {
  expect(USAGE_FOLLOW_DAYS).toBe(NOTE_FOLLOW_DAYS);
});

it('通知のメールのリンクに付ける印は、画面が見分ける印と同じ', () => {
  const url = linkFromMail('https://knowledge.example.com/settings?a=1#notification-mails');
  const [name, value] = MAIL_VISIT_MARK;
  expect(url).toBe(
    `https://knowledge.example.com/settings?a=1&${name}=${value}#notification-mails`,
  );
});
