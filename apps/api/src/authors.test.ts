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
import type { TokenScope, UserRole } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { seenTarget } from './testing.js';

const now = new Date('2026-11-26T10:00:00+09:00');

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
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
    sessions: new MemorySessionRepository(users),
    loginAttempts: new MemoryLoginAttemptRepository(),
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
    // 秘密情報の検知は notes.test.ts で確かめる
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  /** ユーザーを作り、そのユーザーのトークン（Authorization ヘッダーの値）を返す */
  const token = (
    handle: string,
    {
      role = 'member',
      scopes = ['notes:write'],
      displayName = `${handle} さん`,
    }: { role?: UserRole; scopes?: TokenScope[]; displayName?: string } = {},
  ) => {
    const userId = users.insert({ handle, displayName, role });
    const secret = `secret-${crypto.randomUUID()}`;
    tokens.insert({ secret, userId, scopes, expiresAt: null, revokedAt: null });
    return `Bearer ${secret}`;
  };

  /** body を渡すと JSON の POST、渡さなければ GET */
  const request = (path: string, authorization?: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(authorization === undefined ? {} : { authorization }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** ノートを作り、その ID を返す。公開するまではタグがほかの人に見えない */
  const draft = async (authorization: string, body: object) => {
    const res = await request('/notes', authorization, body);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };

  /** ノートを作って公開し、その ID を返す */
  const published = async (authorization: string, body: object) => {
    const id = await draft(authorization, body);
    const res = await app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers: { authorization, 'content-type': 'application/json', 'if-match': '0' },
      body: await seenTarget(app, id, {
        authorization,
        'content-type': 'application/json',
        'if-match': '0',
      }),
    });
    expect(res.status).toBe(200);
    return id;
  };

  const authorsFor = async (authorization: string, query: string) => {
    const res = await request(`/authors?${query}`, authorization);
    expect(res.status).toBe(200);
    return ((await res.json()) as { authors: { handle: string; count: number }[] }).authors;
  };

  return { token, request, draft, published, authorsFor };
}

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ type: 'about:blank', status, code });
};

/** 人ごとのユーザー名と数だけ */
const counts = (authors: { handle: string; count: number }[]) =>
  authors.map(({ handle, count }) => ({ handle, count }));

describe('GET /authors', () => {
  it('表示名に q を含む人を、読めるノートの数とともに多い順に返す。同じ姓の 2 人はユーザー名で見分けられる', async () => {
    const s = setup();
    const miki = s.token('sato-m', { displayName: '佐藤 美紀' });
    const ryo = s.token('sato-r', { displayName: '佐藤 亮' });
    const reader = s.token('reader', { scopes: ['notes:read'] });
    s.token('suzuki', { displayName: '鈴木 一郎' });
    await s.published(miki, { title: '測定 CSV の取り込み', tags: ['csv'] });
    await s.published(miki, { title: '測定の手順' });
    await s.published(ryo, { title: 'CSV の書き出し', tags: ['csv'] });

    const res = await s.request(`/authors?q=${encodeURIComponent('佐藤')}`, reader);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      authors: [
        {
          id: expect.any(String),
          handle: 'sato-m',
          displayName: '佐藤 美紀',
          disabled: false,
          count: 2,
        },
        {
          id: expect.any(String),
          handle: 'sato-r',
          displayName: '佐藤 亮',
          disabled: false,
          count: 1,
        },
      ],
    });
  });

  it('完全一致で絞ってから上限を適用する。ノートが多い部分一致の人で枠が埋まらない', async () => {
    const s = setup();
    const more = s.token('satoshi', { displayName: '佐藤 美穂子' });
    const exact = s.token('sato', { displayName: '佐藤 美穂' });
    await s.published(more, { title: '朝' });
    await s.published(more, { title: '昼' });
    await s.published(exact, { title: '夜' });
    for (const name of ['＠ＳＡＴＯ', '佐藤 美穂']) {
      const query = new URLSearchParams({ q: name, limit: '1' });
      expect(counts(await s.authorsFor(exact, query.toString()))).toEqual([
        { handle: 'satoshi', count: 2 },
      ]);
      expect(counts(await s.authorsFor(exact, `${query}&match=exact`))).toEqual([
        { handle: 'sato', count: 1 },
      ]);
    }
  });

  it('ユーザー名でも探せる。先頭の @、全角と半角、英字の大文字と小文字は区別しない', async () => {
    const s = setup();
    const miki = s.token('sato-m', { displayName: '佐藤 美紀' });
    await s.published(miki, { title: '測定' });
    for (const q of ['sato-m', '@sato', '＠ＳＡＴＯ－Ｍ', 'SATO']) {
      expect(counts(await s.authorsFor(miki, `q=${encodeURIComponent(q)}`))).toEqual([
        { handle: 'sato-m', count: 1 },
      ]);
    }
  });

  it('他人の非公開ノートは数えず、それしかない人は返さない。管理者でも同じ。自分の非公開ノートは数える', async () => {
    const s = setup();
    const alice = s.token('alice');
    const bob = s.token('bob');
    const admin = s.token('admin', { role: 'admin' });
    await s.published(alice, { title: '公開' });
    await s.published(alice, { title: '非公開', visibility: 'private' });
    await s.published(bob, { title: 'bob の非公開', visibility: 'private' });

    for (const viewer of [bob, admin]) {
      expect(counts(await s.authorsFor(viewer, 'q=alice'))).toEqual([
        { handle: 'alice', count: 1 },
      ]);
    }
    expect(await s.authorsFor(alice, 'q=bob')).toEqual([]);
    expect(counts(await s.authorsFor(alice, 'q=alice'))).toEqual([{ handle: 'alice', count: 2 }]);
  });

  it('limit 人まで返し、ログインした人の一覧のようにメールアドレスや役割は返さない', async () => {
    const s = setup();
    const reader = s.token('reader');
    for (const handle of ['dev-a', 'dev-b', 'dev-c']) {
      await s.published(s.token(handle), { title: handle });
    }
    const authors = await s.authorsFor(reader, 'q=dev&limit=2');
    expect(authors.map((a) => a.handle)).toEqual(['dev-a', 'dev-b']);
    expect(Object.keys(authors[0] ?? {}).toSorted()).toEqual([
      'count',
      'disabled',
      'displayName',
      'handle',
      'id',
    ]);
  });

  it('読む人ごとに違う候補なので、共有のキャッシュに残させない', async () => {
    const s = setup();
    const alice = s.token('alice');
    const res = await s.request('/authors?q=a', alice);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('q がないか空白だけなら 400', async () => {
    const s = setup();
    const alice = s.token('alice');
    await expectProblem(await s.request('/authors', alice), 400, 'BAD_REQUEST');
    await expectProblem(await s.request('/authors?q=%20%20', alice), 400, 'BAD_REQUEST');
  });

  it('ログインしていなければ 401、スコープのないトークンは 403', async () => {
    const s = setup();
    await expectProblem(await s.request('/authors?q=a'), 401, 'UNAUTHORIZED');
    await expectProblem(
      await s.request('/authors?q=a', s.token('alice', { scopes: [] })),
      403,
      'FORBIDDEN',
    );
  });
});
