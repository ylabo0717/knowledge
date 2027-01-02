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
import { deliverEvents, type TokenScope } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { seenTarget } from './testing.js';

const now = new Date('2026-11-28T10:00:00+09:00');

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

/** 認証の値を要求のヘッダーにする。Cookie（セッション）ならそのまま、それ以外は Authorization（トークン） */
const credential = (auth: string): Record<string, string> =>
  auth.startsWith(`${SESSION_COOKIE}=`) ? { cookie: auth } : { authorization: auth };

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const notes = new MemoryNoteRepository(users);
  const attachments = new MemoryAttachmentRepository();
  const search = new MemorySearchIndex(users);
  const feed = new MemoryFeedRepository();
  const likes = new MemoryLikeRepository();
  const bookmarks = new MemoryBookmarkRepository();
  const books = new MemoryBookRepository(users);
  const follows = new MemoryFollowRepository(users);
  const comments = new MemoryCommentRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes);
  const reviews = new MemoryReviewRepository(users, notes, suggestions);
  const peerReviews = new MemoryPeerReviewRepository(users, notes, suggestions);
  const views = new MemoryNoteViewRepository();
  const outbox = new MemoryEventOutbox(notes.events);
  const app = createApp({
    notes,
    attachments,
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search,
    outbox,
    jobs: { lastCompletedAt: async () => null },
    feed,
    linkCards: new MemoryLinkCardRepository(),
    likes,
    bookmarks,
    books,
    manual: new MemoryManualRepository(),
    follows,
    comments,
    suggestions,
    reviews,
    peerReviews,
    notifications: new MemoryNotificationRepository(),
    views,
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
    sessions,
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
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  /** ジョブ処理の配信と同じく、たまったイベントを配って検索の索引とフィードを作る */
  const deliver = () =>
    deliverEvents({
      outbox,
      notes,
      attachments,
      search,
      semantic: { reserve: async () => {} },
      feed,
      likes,
      bookmarks,
      follows,
      comments,
      suggestions,
      reviews,
      peerReviews,
      views,
      // 外のサイトのリンクのカードの予約は、この API の応答に使わない（ページはジョブ処理が読む）
      linkCards: { replaceNote: async () => {} },
      webOrigin: 'https://knowledge.example.com',
      notifications: new MemoryNotificationRepository(),
      users,
      ids: uuidV7Ids,
      clock: { now: () => now },
    });

  /** ユーザーを作る。token と session は、そのユーザーとしての認証の値を返す */
  const user = (handle: string, { role = 'member' }: { role?: 'member' | 'admin' } = {}) => {
    const id = users.insert({ handle, displayName: `${handle} さん`, role });
    const token = (scopes: TokenScope[] = ['notes:write']) => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId: id, scopes, expiresAt: null, revokedAt: null });
      return `Bearer ${secret}`;
    };
    const session = async () =>
      `${SESSION_COOKIE}=${await sessions.create({ userId: id, expiresAt: new Date(now.getTime() + 7 * 86_400_000) })}`;
    return { token, session };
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
  const createPublished = async (
    auth: string,
    visibility: 'public' | 'private' = 'public',
    { title = '題', markdown = '本文' } = {},
  ) => {
    const created = await send('POST', '/notes', auth, {
      title,
      markdown,
      visibility,
      tags: ['運用'],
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

  const like = (id: string, auth: string) => send('PUT', `/notes/${id}/like`, auth);
  const unlike = (id: string, auth: string) => send('DELETE', `/notes/${id}/like`, auth);

  /** GET /notes/{id} の likes と permissions */
  const viewOf = async (id: string, auth: string) => {
    const res = await send('GET', `/notes/${id}?format=none`, auth);
    expect(res.status).toBe(200);
    const { likes, permissions } = (await res.json()) as {
      likes: unknown;
      permissions: { like: boolean };
    };
    return { likes, canLike: permissions.like };
  };

  return { user, send, createPublished, like, unlike, viewOf, deliver };
}

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ status, code });
};

describe('PUT / DELETE /notes/{id}/like', () => {
  it('付けた人ごとに数え、応答とノートの取得で数と自分が付けたかを返す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = await s.user('bob').session();
    const carol = s.user('carol').token();
    const id = await s.createPublished(alice);
    expect(await s.viewOf(id, bob)).toEqual({ likes: { count: 0, liked: false }, canLike: true });

    const res = await s.like(id, bob);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 1, liked: true });
    expect(await (await s.like(id, carol)).json()).toEqual({ count: 2, liked: true });

    expect(await s.viewOf(id, bob)).toEqual({ likes: { count: 2, liked: true }, canLike: true });
    expect(await s.viewOf(id, alice)).toEqual({
      likes: { count: 2, liked: false },
      canLike: true,
    });
  });

  it('何度付けても 1 件で、取り消しも何度送っても同じ', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const id = await s.createPublished(alice);

    await s.like(id, bob);
    expect(await (await s.like(id, bob)).json()).toEqual({ count: 1, liked: true });

    const res = await s.unlike(id, bob);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 0, liked: false });
    expect(await (await s.unlike(id, bob)).json()).toEqual({ count: 0, liked: false });
  });

  it('自分のノートにも付けられ、取り消せる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const id = await s.createPublished(alice);

    expect(await (await s.like(id, alice)).json()).toEqual({ count: 1, liked: true });
    expect(await s.viewOf(id, alice)).toEqual({ likes: { count: 1, liked: true }, canLike: true });
    expect(await (await s.unlike(id, alice)).json()).toEqual({ count: 0, liked: false });
  });

  it('読めないノート（ない、他人の非公開、まだ公開していない）は、管理者でも 404', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const admin = await s.user('admin', { role: 'admin' }).session();
    const hidden = await s.createPublished(alice, 'private');
    const draft = (await (await s.send('POST', '/notes', alice, { title: '下書き' })).json()) as {
      id: string;
    };

    for (const id of [hidden, draft.id, crypto.randomUUID(), 'not-a-uuid']) {
      await expectProblem(await s.like(id, admin), 404, 'NOT_FOUND');
      await expectProblem(await s.unlike(id, admin), 404, 'NOT_FOUND');
    }
  });

  it('トークンは notes:write が要り、notes:read だけなら 403', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token(['notes:read']);
    const id = await s.createPublished(alice);

    await expectProblem(await s.like(id, bob), 403, 'FORBIDDEN');
    await expectProblem(await s.unlike(id, bob), 403, 'FORBIDDEN');
  });

  it('一覧（ノートの一覧・ブックマーク・リンクの下見・フィード・フォロー中・検索）の見出しに、いまのいいねの数を付ける。いいねのないノートは 0', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    // フィードに流れる長さの本文にする
    const body = { title: '手順', markdown: '手順をまとめたノートです。'.repeat(10) };
    const liked = await s.createPublished(alice, 'public', body);
    const plain = await s.createPublished(alice, 'public', body);
    await s.deliver();
    expect((await s.send('PUT', '/tags/運用/follow', bob)).status).toBe(200);
    await s.like(liked, alice);
    await s.like(liked, bob);
    for (const id of [liked, plain]) {
      expect((await s.send('PUT', `/notes/${id}/bookmark`, bob)).status).toBe(200);
    }
    const countsOf = (notes: { id: string; likeCount: number }[]) =>
      Object.fromEntries(notes.map((n) => [n.id, n.likeCount]));
    const expected = { [liked]: 2, [plain]: 0 };

    const list = (await (await s.send('GET', '/notes', bob)).json()) as {
      notes: { id: string; likeCount: number }[];
    };
    expect(countsOf(list.notes)).toEqual(expected);

    const bookmarks = (await (await s.send('GET', '/me/bookmarks', bob)).json()) as {
      items: { note: { id: string; likeCount: number } }[];
    };
    expect(countsOf(bookmarks.items.map((b) => b.note))).toEqual(expected);

    const previews = (await (
      await s.send('GET', `/notes/link-previews?ids[]=${liked}&ids[]=${plain}`, bob)
    ).json()) as { notes: { id: string; likeCount: number }[] };
    expect(countsOf(previews.notes)).toEqual(expected);

    const feed = (await (await s.send('GET', '/feed', bob)).json()) as {
      items: { note: { id: string; likeCount: number } }[];
    };
    expect(countsOf(feed.items.map((item) => item.note))).toEqual(expected);

    const followed = (await (await s.send('GET', '/me/follows/notes', bob)).json()) as {
      items: { note: { id: string; likeCount: number } }[];
    };
    expect(countsOf(followed.items.map((item) => item.note))).toEqual(expected);

    const found = (await (
      await s.send('GET', `/search?q=${encodeURIComponent('手順')}`, bob)
    ).json()) as {
      results: { id: string; likeCount: number }[];
    };
    expect(countsOf(found.results)).toEqual(expected);
  });

  it('ログインしていなければ 401', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token());
    await expectProblem(await s.send('PUT', `/notes/${id}/like`), 401, 'UNAUTHORIZED');
  });
});
