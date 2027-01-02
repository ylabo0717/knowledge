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
  MemorySemanticIndex,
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
  outboundPolicyFromEnv,
  uuidV7Ids,
} from '@knowledge/adapters';
import {
  type DomainEvent,
  type Embedder,
  embedPendingNotes,
  type LoginEnv,
  type MailTemplateView,
  reindexNote,
  type TokenScope,
  type UserRole,
  type Visibility,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';

let now = new Date('2026-12-15T10:00:00+09:00');

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

/**
 * メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く。
 * semanticSearch が false なら、意味検索の設定がない API にする
 */
function setup({
  semanticSearch = true,
  loginEnv = {},
  allowedHosts = '',
}: {
  semanticSearch?: boolean;
  loginEnv?: LoginEnv;
  /** OUTBOUND_ALLOWED_HOSTS */
  allowedHosts?: string;
} = {}) {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const mailer = new MemoryMailer();
  const mailServer = memoryMailServer();
  const ssoServer = memorySsoServer();
  /** アウトボックスに記録したイベント。テストが足す */
  const events: DomainEvent[] = [];
  const outbox = new MemoryEventOutbox(events, { now: () => now });
  const notes = new MemoryNoteRepository(users);
  const attachments = new MemoryAttachmentRepository([], users.storageCleanups, users);
  const search = new MemorySearchIndex(users);
  const semantic = new MemorySemanticIndex(search);
  const webhooks = new MemoryWebhookRepository(users);
  /** 埋め込みに渡した入力。rejectEmbeddingOf に渡した文字のどれかを含む入力は失敗する */
  const embedded: string[][] = [];
  let rejected: string[] = [];
  const embedder: Embedder = {
    model: { name: 'test', revision: '1', dimensions: 1 },
    embed: async (inputs) => {
      embedded.push(inputs);
      if (inputs.some((input) => rejected.some((text) => input.includes(text)))) {
        throw new TypeError('ノートの本文を含む失敗の文');
      }
      return inputs.map(() => [1]);
    },
  };
  const { semanticIndex, embeddingServer } = memorySemanticSearch({
    index: semantic,
    embedder,
    ...(semanticSearch && { minSimilarity: 0 }),
  });
  const suggestions = new MemorySuggestionRepository(users, notes);
  const app = createApp({
    notes,
    attachments,
    storage: new MemoryObjectStorage(),
    search,
    outbox,
    jobs: { lastCompletedAt: async () => null },
    storageCleanups: users.storageCleanups,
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
    usage: new MemoryUsageEventRepository(),
    usageStats: new MemoryUsageStatsRepository(),
    tokens,
    operationRequests: new MemoryOperationRequestRepository(tokens),
    loginCodes: new MemoryLoginCodeRepository(users),
    mailer,
    mailServer,
    ssoServer,
    users,
    auditLogs: new MemoryAuditLogRepository(users),
    webhooks,
    outbound: outboundPolicyFromEnv({ OUTBOUND_ALLOWED_HOSTS: allowedHosts }),
    siteSettings: new MemorySiteSettingsRepository(users),
    adminEmails: new Set<string>(),
    settingGroups: new MemorySettingGroupRepository(users),
    loginEnv,
    sessions,
    loginAttempts: new MemoryLoginAttemptRepository(),
    ids: uuidV7Ids,
    clock: { now: () => now },
    webReaderSecret: 'web-reader-secret',
    version: '1.2.0',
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
    semanticIndex,
    embeddingServer,
  });

  /** ユーザーを作り、そのユーザーのトークン（Authorization ヘッダーの値）を返す */
  const token = (
    handle: string,
    { role = 'member', scopes = ['notes:write'] }: { role?: UserRole; scopes?: TokenScope[] } = {},
  ) => {
    const userId = users.insert({ handle, displayName: `${handle} さん`, role });
    const secret = `secret-${crypto.randomUUID()}`;
    tokens.insert({ secret, userId, scopes, expiresAt: null, revokedAt: null });
    return `Bearer ${secret}`;
  };

  /** ユーザーを作り、そのユーザーのログインのセッション（Cookie ヘッダーの値）と ID を返す */
  const session = async (handle: string, role: UserRole = 'member') => {
    const id = users.insert({ handle, displayName: `${handle} さん`, role });
    const secret = await sessions.create({
      userId: id,
      expiresAt: new Date(now.getTime() + 7 * 86_400_000),
      confirmedAt: now,
    });
    return { id, cookie: `${SESSION_COOKIE}=${secret}` };
  };

  /** auth が Cookie ならセッション、Bearer ならトークン。body を渡すと JSON の PATCH（method で変えられる）、渡さなければ GET */
  const request = (path: string, auth: string, body?: unknown, method = 'PATCH') =>
    app.request(`/api/v1${path}`, {
      method: body === undefined ? 'GET' : method,
      headers: {
        ...(auth.startsWith('Bearer ') ? { authorization: auth } : { cookie: auth }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** POST /admin/notes/{id}/read（画面と同じく同じオリジンからの要求として送る） */
  const readNote = (id: string, auth: string, site = 'same-origin') =>
    app.request(`/api/v1/admin/notes/${id}/read`, {
      method: 'POST',
      headers: {
        ...(auth.startsWith('Bearer ') ? { authorization: auth } : { cookie: auth }),
        'sec-fetch-site': site,
      },
    });

  const setNow = (at: Date) => {
    now = at;
  };

  /** auth（Bearer）の人のノートを作って公開し、ID を返す */
  const publishedNote = async (auth: string, visibility: Visibility, title = '題') => {
    const post = (path: string, body: unknown, extra: Record<string, string> = {}) =>
      app.request(`/api/v1${path}`, {
        method: 'POST',
        headers: { authorization: auth, 'content-type': 'application/json', ...extra },
        body: JSON.stringify(body),
      });
    const created = await post('/notes', { title, markdown: '本文', visibility });
    const { id } = (await created.json()) as { id: string };
    const target = { visibility, publishedRevision: null };
    expect((await post(`/notes/${id}/publish`, target, { 'if-match': '"0"' })).status).toBe(200);
    return id;
  };

  /** POST /admin/users/{id}/{action}（画面と同じく同じオリジンからの要求として送る） */
  const userAction = (
    action: 'approve' | 'reject' | 'disable' | 'enable' | 'revoke-access',
    id: string,
    auth: string,
  ) =>
    app.request(`/api/v1/admin/users/${id}/${action}`, {
      method: 'POST',
      headers: {
        ...(auth.startsWith('Bearer ') ? { authorization: auth } : { cookie: auth }),
        'sec-fetch-site': 'same-origin',
      },
    });

  const approve = (id: string, auth: string) => userAction('approve', id, auth);

  /** ノートを公開し、全文検索の索引に入れて（ジョブ処理の配信と同じ）、ID を返す */
  const indexedNote = async (auth: string, title: string) => {
    const id = await publishedNote(auth, 'public', title);
    await reindexNote({ notes, attachments, search }, id);
    return id;
  };

  /** ジョブ処理の 1 回分。予約したノートの埋め込みを作る */
  const embed = () => embedPendingNotes({ notes, semantic, embedder, clock: { now: () => now } });

  /** POST /admin/semantic-index/notes/{id}/retry（画面と同じく同じオリジンからの要求として送る） */
  const retryEmbedding = (id: string, auth: string) =>
    app.request(`/api/v1/admin/semantic-index/notes/${id}/retry`, {
      method: 'POST',
      headers: {
        ...(auth.startsWith('Bearer ') ? { authorization: auth } : { cookie: auth }),
        'sec-fetch-site': 'same-origin',
      },
    });

  /** POST /admin/deliveries/{id}/retry（画面と同じく同じオリジンからの要求として送る） */
  const retryDelivery = (id: string, auth: string) =>
    app.request(`/api/v1/admin/deliveries/${id}/retry`, {
      method: 'POST',
      headers: {
        ...(auth.startsWith('Bearer ') ? { authorization: auth } : { cookie: auth }),
        'sec-fetch-site': 'same-origin',
      },
    });

  /** /admin/webhooks を変える要求（画面と同じく同じオリジンからの要求として送る）。path はその下のパス */
  const webhookRequest = (method: 'POST' | 'DELETE', path: string, auth: string, body?: unknown) =>
    app.request(`/api/v1/admin/webhooks${path}`, {
      method,
      headers: {
        ...(auth.startsWith('Bearer ') ? { authorization: auth } : { cookie: auth }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        'sec-fetch-site': 'same-origin',
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  return {
    app,
    attachments,
    users,
    sessions,
    token,
    session,
    request,
    readNote,
    setNow,
    publishedNote,
    approve,
    userAction,
    mailer,
    mailServer,
    ssoServer,
    embeddingServer,
    events,
    outbox,
    jobs: { lastCompletedAt: async () => null },
    retryDelivery,
    indexedNote,
    embed,
    embedded,
    rejectEmbeddingOf: (...texts: string[]) => {
      rejected = texts;
    },
    retryEmbedding,
    webhooks,
    webhookRequest,
  };
}

describe('管理（/admin）', () => {
  it('管理者のセッションはユーザーの一覧をユーザー名の順に読め、limit を超えれば nextCursor で続きを読める', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    await s.session('carol');
    await s.session('bob');
    const first = await s.request('/admin/users?limit=2', admin.cookie);
    expect(first.status).toBe(200);
    const page = await first.json();
    expect(page.users.map((u: { handle: string }) => u.handle)).toEqual(['admin', 'bob']);
    expect(page.users[0]).toEqual({
      id: admin.id,
      handle: 'admin',
      displayName: 'admin さん',
      email: 'admin@example.com',
      disabled: false,
      role: 'admin',
      pending: false,
      lastLoginAt: null,
    });
    const next = await (
      await s.request(`/admin/users?limit=2&cursor=${page.nextCursor}`, admin.cookie)
    ).json();
    expect(next).toEqual({
      users: [expect.objectContaining({ handle: 'carol' })],
      nextCursor: null,
    });
  });

  it('q と filter でユーザーの一覧を絞れ、続きも同じ条件で読める', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    for (const n of [1, 2, 3]) {
      s.users.insert({ handle: `left${n}`, email: `left${n}@old.example.com`, disabled: true });
    }
    s.users.insert({ handle: 'left-active' });
    const list = async (query: string) =>
      (await s.request(`/admin/users?${query}`, admin.cookie)).json();
    const handles = (page: { users: { handle: string }[] }) => page.users.map((u) => u.handle);
    expect(handles(await list('q=%EF%BC%A0OLD.example'))).toEqual(['left1', 'left2', 'left3']);
    expect(handles(await list('filter=admin'))).toEqual(['admin']);
    const first = await list('q=left&filter=disabled&limit=2');
    expect(handles(first)).toEqual(['left1', 'left2']);
    const rest = await list(`q=left&filter=disabled&limit=2&cursor=${first.nextCursor}`);
    expect(handles(rest)).toEqual(['left3']);
    expect(rest.nextCursor).toBeNull();
    expect((await s.request('/admin/users?filter=unknown', admin.cookie)).status).toBe(400);
  });

  it('承認待ちの人は、ユーザーが何人いても一覧の先頭に出て、続きは残りの人を抜けも重なりもなく返す', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const members = Array.from({ length: 1000 }, (_, n) => `m${String(n).padStart(4, '0')}`);
    for (const handle of members) s.users.insert({ handle });
    for (const handle of ['zoe', 'zack']) s.users.insert({ handle, pending: true });
    const pages: string[][] = [];
    let cursor: string | null = null;
    do {
      const query: string = cursor === null ? '' : `&cursor=${cursor}`;
      const page = await (await s.request(`/admin/users?limit=100${query}`, admin.cookie)).json();
      pages.push(page.users.map((u: { handle: string }) => u.handle));
      cursor = page.nextCursor;
    } while (cursor !== null);
    expect(pages[0]?.slice(0, 3)).toEqual(['zack', 'zoe', 'admin']);
    expect(pages.flat()).toEqual(['zack', 'zoe', 'admin', ...members]);
    // 承認待ちの人の途中でページが切れても同じ
    const first = await (await s.request('/admin/users?limit=1', admin.cookie)).json();
    const rest = await (
      await s.request(`/admin/users?limit=2&cursor=${first.nextCursor}`, admin.cookie)
    ).json();
    expect(rest.users.map((u: { handle: string }) => u.handle)).toEqual(['zoe', 'admin']);
  });

  it('承認待ちの人を承認すると、有効になったユーザーを返し、監査ログに残して本人にメールで知らせる。2 度目は何もしない', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const id = s.users.insert({ handle: 'newbie', pending: true });
    expect((await (await s.request('/admin/users', admin.cookie)).json()).users).toContainEqual(
      expect.objectContaining({ handle: 'newbie', pending: true }),
    );
    const res = await s.approve(id, admin.cookie);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id,
      handle: 'newbie',
      displayName: 'newbie',
      email: 'newbie@example.com',
      disabled: false,
      role: 'member',
      pending: false,
    });
    expect(s.mailer.sent.map((m) => [m.to, m.subject])).toEqual([
      ['newbie@example.com', '[Knowledge] ログインできるようになりました'],
    ]);
    const logs = (await (await s.request('/admin/audit-logs', admin.cookie)).json()).logs;
    expect(logs[0]).toMatchObject({ action: 'user.approved', targetId: id, detail: null });
    expect((await s.approve(id, admin.cookie)).status).toBe(200);
    expect(s.mailer.sent).toHaveLength(1);
  });

  it('承認は、一般の人のセッションと管理者のトークンは 403、いない人は 404 USER_NOT_FOUND', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const member = await s.session('member');
    const id = s.users.insert({ handle: 'newbie', pending: true });
    for (const auth of [member.cookie, s.token('boss', { role: 'admin' })]) {
      expect((await s.approve(id, auth)).status).toBe(403);
    }
    const missing = await s.approve(crypto.randomUUID(), admin.cookie);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'USER_NOT_FOUND' });
    expect((await s.users.findById(id))?.pending).toBe(true);
  });

  describe('無効化', () => {
    it('無効にすると、画面のセッションもトークンもすぐ使えなくなる。戻すとトークンは使え、前のセッションは使えない', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const auth = s.token('bob');
      const { id } = (await (await s.request('/me', auth)).json()) as { id: string };
      const secret = await s.sessions.create({
        userId: id,
        expiresAt: new Date(now.getTime() + 86_400_000),
      });
      const cookie = `${SESSION_COOKIE}=${secret}`;
      const statuses = async () => [
        (await s.request('/me', auth)).status,
        (await s.request('/me', cookie)).status,
      ];
      expect(await statuses()).toEqual([200, 200]);

      const disabled = await s.userAction('disable', id, admin.cookie);
      expect(disabled.status).toBe(200);
      expect(await disabled.json()).toMatchObject({ id, disabled: true, pending: false });
      expect(await statuses()).toEqual([401, 401]);

      const enabled = await s.userAction('enable', id, admin.cookie);
      expect(await enabled.json()).toMatchObject({ id, disabled: false });
      expect(await statuses()).toEqual([200, 401]);

      const { logs } = await (await s.request('/admin/audit-logs', admin.cookie)).json();
      expect(logs.map((l: { action: string }) => l.action).sort()).toEqual([
        'user.disabled',
        'user.enabled',
      ]);
    });

    it('一括失効は、無効にして有効に戻した人の前のトークンも使えなくする。管理者の画面からだけでき、監査ログに残る', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const auth = s.token('bob');
      const { id } = (await (await s.request('/me', auth)).json()) as { id: string };
      const status = async () => (await s.request('/me', auth)).status;
      for (const other of [auth, s.token('boss', { role: 'admin' })]) {
        expect((await s.userAction('revoke-access', id, other)).status).toBe(403);
      }
      expect(await status()).toBe(200);

      await s.userAction('disable', id, admin.cookie);
      const revoked = await s.userAction('revoke-access', id, admin.cookie);
      expect(revoked.status).toBe(200);
      expect(await revoked.json()).toMatchObject({ id, disabled: true });
      await s.userAction('enable', id, admin.cookie);
      expect(await status()).toBe(401);

      const { logs } = await (await s.request('/admin/audit-logs', admin.cookie)).json();
      expect(logs).toContainEqual(
        expect.objectContaining({ action: 'user.access_revoked', targetId: id, detail: null }),
      );
      const missing = await s.userAction('revoke-access', crypto.randomUUID(), admin.cookie);
      expect(missing.status).toBe(404);
    });

    it('非公開の章を含む公開の本があるときは、後任に章の情報を渡さず移管全体を止める', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const bob = s.token('bob');
      const alice = s.token('alice');
      const open = await s.publishedNote(bob, 'public');
      const hidden = await s.publishedNote(bob, 'private');
      const book = await (
        await s.request(
          '/books',
          bob,
          { title: '本', visibility: 'public', noteIds: [open, hidden] },
          'POST',
        )
      ).json();
      const { id } = await (await s.request('/me', bob)).json();
      await s.userAction('disable', id, admin.cookie);
      const response = await s.request(
        `/admin/users/${id}/transfer-notes`,
        admin.cookie,
        { to: 'alice', expected: { count: 1, changed: 0, books: 1 } },
        'POST',
      );
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: 'BOOK_TRANSFER_DENIED' });
      const read = await (await s.request(`/books/${book.id}`, alice)).json();
      expect(read).toMatchObject({ author: { handle: 'bob' }, notes: [{ id: open }] });
      expect(JSON.stringify(read)).not.toContain(hidden);
      expect(await (await s.request(`/notes/${open}`, alice)).json()).toMatchObject({
        author: { handle: 'bob' },
      });
    });

    it('確認した番号だけを移し、同じ要求を再送しても別のノートは移らない', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const bob = s.token('bob');
      const alice = s.token('alice');
      const first = await s.publishedNote(bob, 'public', '同じ題');
      await s.publishedNote(bob, 'public', '同じ題');
      const { id } = await (await s.request('/me', bob)).json();
      await s.userAction('disable', id, admin.cookie);
      const url = `/admin/users/${id}`;
      const preview = async () => (await s.request(`${url}/transfer-preview`, admin.cookie)).json();
      const { notes } = await preview();
      const move = () =>
        s.request(
          `${url}/transfer-notes`,
          admin.cookie,
          {
            to: 'alice',
            expected: {
              count: 1,
              changed: 0,
              books: 0,
              selection: {
                noteNumbers: [notes[0].number],
                bookIds: [],
                totalNotes: 2,
                totalBooks: 0,
              },
            },
          },
          'POST',
        );
      expect(await (await move()).json()).toEqual({ count: 1, books: 0 });
      expect((await move()).status).toBe(409);
      expect(await preview()).toMatchObject({ count: 1, notes: [notes[1]] });
      expect(await (await s.request('/me/notes', alice)).json()).toMatchObject({
        notes: [{ id: first }],
      });
    });

    it('事前確認したノートと公開の本だけを移し、移管後も本の目次と読者の公開範囲を保つ', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const bob = s.token('bob');
      const alice = s.token('alice');
      const id = await s.publishedNote(bob, 'public');
      await s.publishedNote(bob, 'private');
      const edit = await s.app.request(`/api/v1/notes/${id}`, {
        method: 'PATCH',
        headers: { authorization: bob, 'content-type': 'application/json', 'if-match': '"0"' },
        body: JSON.stringify({ markdown: '未公開の変更' }),
      });
      expect(edit.status).toBe(200);
      const createBook = async (visibility: string) =>
        (
          await (
            await s.request('/books', bob, { title: '引き継ぎ', visibility, noteIds: [id] }, 'POST')
          ).json()
        ).id;
      const bookId = await createBook('public');
      const privateBook = await createBook('private');
      const { id: owner } = await (await s.request('/me', bob)).json();
      await s.userAction('disable', owner, admin.cookie);
      const url = `/admin/users/${owner}`;
      expect((await s.request(`${url}/transfer-preview`, alice)).status).toBe(403);
      const expected = await (await s.request(`${url}/transfer-preview`, admin.cookie)).json();
      expect(expected).toMatchObject({
        count: 1,
        changed: 1,
        books: 1,
        notes: [{ title: '題', changed: true }],
        publicBooks: [{ id: bookId, title: '引き継ぎ' }],
      });
      const transfer = (plan: unknown) =>
        s.request(`${url}/transfer-notes`, admin.cookie, { to: 'alice', expected: plan }, 'POST');
      expect((await transfer({ ...expected, changed: 0 })).status).toBe(409);
      expect((await transfer({ ...expected, books: 0 })).status).toBe(409);
      expect(await (await transfer(expected)).json()).toEqual({ count: 1, books: 1 });
      expect(await (await s.request(`/books/${bookId}`, alice)).json()).toMatchObject({
        author: { handle: 'alice' },
        version: 2,
        notes: [{ id }],
      });
      const changeChapters = await s.app.request(`/api/v1/books/${bookId}`, {
        method: 'PATCH',
        headers: { authorization: alice, 'content-type': 'application/json', 'if-match': '2' },
        body: JSON.stringify({ noteIds: [] }),
      });
      expect(changeChapters.status).toBe(200);
      expect(await (await s.request(`/books/${bookId}`, admin.cookie)).json()).toMatchObject({
        notes: [],
      });
      expect((await s.request(`/books/${privateBook}`, alice)).status).toBe(404);
      expect(
        await (await s.request(`/notes/${id}?format=markdown`, admin.cookie)).json(),
      ).toMatchObject({
        markdown: '本文',
        inherited: true,
        visibility: 'public',
      });
      expect(await (await s.request('/me/notes', alice)).json()).toMatchObject({
        notes: [{ id, inherited: true, hasUnpublishedChanges: false }],
      });
      // 引き継ぐ前に読めなかった変更は、自分に引き継いでも読めない。元の持ち主は、有効に戻れば続きを書ける
      expect(await (await s.request(`/notes/${id}/draft`, alice)).json()).toMatchObject({
        markdown: '本文',
      });
      await s.userAction('enable', owner, admin.cookie);
      const kept = (await (await s.request('/me/notes', bob)).json()).notes.find(
        (note: { visibility: string }) => note.visibility === 'public',
      );
      expect(await (await s.request(`/notes/${kept?.id}/draft`, bob)).json()).toMatchObject({
        markdown: '未公開の変更',
      });
    });

    it('無効にした人のノートを引き継ぐと、引き継いだ人のノートになって編集できる。非公開のノートは引き継がない。監査ログに残る', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const bob = s.token('bob');
      const alice = s.token('alice');
      const id = await s.publishedNote(bob, 'public');
      const hidden = await s.publishedNote(bob, 'private');
      const { id: bobId } = await (await s.request('/me', bob)).json();
      const transfer = (auth: string, to = 'alice', from = bobId) =>
        s.request(`/admin/users/${from}/transfer-notes`, auth, { to }, 'POST');

      const active = await transfer(admin.cookie);
      expect(active.status).toBe(409);
      expect(await active.json()).toMatchObject({ code: 'USER_NOT_DISABLED' });
      await s.userAction('disable', bobId, admin.cookie);
      for (const auth of [alice, s.token('boss', { role: 'admin' })]) {
        expect((await transfer(auth)).status).toBe(403);
      }
      const nobody = await transfer(admin.cookie, 'nobody');
      expect(nobody.status).toBe(422);
      expect(await nobody.json()).toMatchObject({ code: 'NEW_OWNER_NOT_FOUND' });
      expect((await transfer(admin.cookie, 'alice', crypto.randomUUID())).status).toBe(404);

      const done = await transfer(admin.cookie);
      expect(done.status).toBe(200);
      expect(await done.json()).toEqual({ count: 1 });
      expect(await (await s.request(`/notes/${id}`, alice)).json()).toMatchObject({
        author: { handle: 'alice' },
        permissions: { edit: true, manage: true },
      });
      expect((await s.request(`/notes/${hidden}`, alice)).status).toBe(404);
      expect(
        (await (await s.request('/admin/audit-logs', admin.cookie)).json()).logs,
      ).toContainEqual(
        expect.objectContaining({
          action: 'user.notes_transferred',
          targetUser: expect.objectContaining({ handle: 'bob' }),
          detail: JSON.stringify({ to: 'alice', count: 1, noteIds: [id] }),
        }),
      );
      const search = async (params: string) =>
        (await (await s.request(`/admin/audit-logs?${params}`, admin.cookie)).json()).logs;
      expect(await search('action=user.notes_transferred&handle=alice')).toHaveLength(1);
      expect(await search('action=user.notes_transferred&handle=nobody')).toEqual([]);
      expect(await search('action=user.notes_transferred&to=1970-01-01')).toEqual([]);
      // 送り直しても、もう引き継ぐノートがないだけ
      expect(await (await transfer(admin.cookie)).json()).toEqual({ count: 0 });
    });

    it('有効な人を「有効に戻す」にしても、ログアウトさせず、監査ログにも残さない', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const bob = await s.session('bob');
      expect((await s.userAction('enable', bob.id, admin.cookie)).status).toBe(200);
      expect((await s.request('/me', bob.cookie)).status).toBe(200);
      expect((await (await s.request('/admin/audit-logs', admin.cookie)).json()).logs).toEqual([]);
    });

    it('却下した人は、承認しても有効にならない。もう承認した人は、却下しても 409 USER_ALREADY_APPROVED で止まらない', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const id = s.users.insert({ handle: 'newbie', pending: true });
      expect(await (await s.userAction('reject', id, admin.cookie)).json()).toMatchObject({
        disabled: true,
        pending: false,
      });
      const approved = await s.approve(id, admin.cookie);
      expect(approved.status).toBe(409);
      expect(await approved.json()).toMatchObject({ code: 'USER_DISABLED' });
      expect(s.mailer.sent).toEqual([]);

      const bob = await s.session('bob');
      const rejected = await s.userAction('reject', bob.id, admin.cookie);
      expect(rejected.status).toBe(409);
      expect(await rejected.json()).toMatchObject({ code: 'USER_ALREADY_APPROVED' });
      expect((await s.request('/me', bob.cookie)).status).toBe(200);
    });

    it('自分は 409 OWN_ACCOUNT、いない人は 404 USER_NOT_FOUND、一般の人と管理者のトークンは 403', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const member = await s.session('member');
      const own = await s.userAction('disable', admin.id, admin.cookie);
      expect(own.status).toBe(409);
      expect(await own.json()).toMatchObject({ code: 'OWN_ACCOUNT' });
      const boss = s.token('boss', { role: 'admin' });
      for (const action of ['reject', 'disable', 'enable'] as const) {
        const missing = await s.userAction(action, crypto.randomUUID(), admin.cookie);
        expect(missing.status).toBe(404);
        expect(await missing.json()).toMatchObject({ code: 'USER_NOT_FOUND' });
        for (const auth of [member.cookie, boss]) {
          expect((await s.userAction(action, admin.id, auth)).status).toBe(403);
        }
      }
      expect((await s.request('/me', admin.cookie)).status).toBe(200);
    });
  });

  it('一般の人のセッションと、管理者のトークンは 403', async () => {
    const s = setup();
    const member = await s.session('member');
    const adminToken = s.token('admin', { role: 'admin' });
    for (const auth of [member.cookie, adminToken]) {
      for (const path of ['/admin/users', '/admin/audit-logs']) {
        expect((await s.request(path, auth)).status).toBe(403);
      }
    }
  });

  it('監査ログの開始日と終了日は日本時間の 0 時から翌日の 0 時の直前までを含む', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const audit = new MemoryAuditLogRepository(s.users);
    for (const at of [
      '2026-12-14T14:59:59.999Z',
      '2026-12-14T15:00:00.000Z',
      '2026-12-15T14:59:59.999Z',
      '2026-12-15T15:00:00.000Z',
    ]) {
      await audit.add({
        action: 'settings.changed',
        actorId: null,
        targetId: null,
        at: new Date(at),
        detail: at,
      });
    }
    const response = await s.request(
      '/admin/audit-logs?action=settings.changed&from=2026-12-15&to=2026-12-15',
      admin.cookie,
    );
    expect((await response.json()).logs).toMatchObject([
      { detail: '2026-12-15T14:59:59.999Z' },
      { detail: '2026-12-14T15:00:00.000Z' },
    ]);
  });

  it('時間帯を変えると、GET /me に出て、監査ログの期間もその時間帯の日で絞る。時計を進める日は 23 時間', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const change = (timeZone: unknown, base: string) =>
      s.request('/admin/settings', admin.cookie, {
        ...{ ...initialSettings, timeZone },
        base: { ...initialSettings, timeZone: base },
      });
    for (const wrong of ['+09:00', 'Mars/Olympus', 'asia/tokyo', '', null])
      expect((await change(wrong, 'Asia/Tokyo')).status).toBe(400);
    expect((await change('America/New_York', 'Asia/Tokyo')).status).toBe(200);
    const me = await (await s.request('/me', admin.cookie)).json();
    expect(me.timeZone).toBe('America/New_York');

    const audit = new MemoryAuditLogRepository(s.users);
    const day = [
      '2027-03-14T04:59:59.999Z',
      '2027-03-14T05:00:00.000Z',
      '2027-03-15T03:59:59.999Z',
    ];
    for (const at of [...day, '2027-03-15T04:00:00.000Z']) {
      await audit.add({
        action: 'settings.changed',
        actorId: null,
        targetId: null,
        at: new Date(at),
        detail: at,
      });
    }
    const response = await s.request(
      '/admin/audit-logs?action=settings.changed&from=2027-03-14&to=2027-03-14',
      admin.cookie,
    );
    expect((await response.json()).logs).toMatchObject([{ detail: day[2] }, { detail: day[1] }]);
  });

  it('地域の前の名前は、いまの名前に直して保存する', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const response = await s.request('/admin/settings', admin.cookie, {
      ...initialSettings,
      timeZone: 'Asia/Calcutta',
      base: initialSettings,
    });
    expect((await response.json()).timeZone).toBe('Asia/Kolkata');
  });

  it('役割を変えると、変えたユーザーを返して監査ログに残す。監査ログは新しい順', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const bob = await s.session('bob');
    const res = await s.request(`/admin/users/${bob.id}`, admin.cookie, { role: 'admin' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: bob.id,
      handle: 'bob',
      displayName: 'bob さん',
      email: 'bob@example.com',
      disabled: false,
      role: 'admin',
      pending: false,
    });
    s.setNow(new Date('2026-12-15T10:10:00+09:00'));
    await s.request(`/admin/users/${bob.id}`, admin.cookie, { role: 'member' });
    const logs = await (await s.request('/admin/audit-logs?limit=1', admin.cookie)).json();
    const ref = (id: string, handle: string) => ({
      id,
      handle,
      displayName: `${handle} さん`,
      disabled: false,
    });
    expect(logs.logs).toEqual([
      {
        id: expect.any(String),
        action: 'user.role_changed',
        actor: ref(admin.id, 'admin'),
        targetId: bob.id,
        targetUser: ref(bob.id, 'bob'),
        detail: 'member',
        at: '2026-12-15T01:10:00.000Z',
      },
    ]);
    const older = await (
      await s.request(`/admin/audit-logs?limit=1&cursor=${logs.nextCursor}`, admin.cookie)
    ).json();
    expect(older.logs.map((l: { detail: string }) => l.detail)).toEqual(['admin']);
    expect(older.nextCursor).toBeNull();
    // ID が UUID の形でないカーソルは 400
    const bad = Buffer.from(JSON.stringify({ at: '2026-01-01T00:00:00.000Z', id: 'x' })).toString(
      'base64url',
    );
    expect((await s.request(`/admin/audit-logs?cursor=${bad}`, admin.cookie)).status).toBe(400);
  });

  it('自分の役割は 409 OWN_ROLE、いない人は 404 USER_NOT_FOUND、一般の人は 403 で、何も変えない', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const member = await s.session('member');
    const own = await s.request(`/admin/users/${admin.id}`, admin.cookie, { role: 'member' });
    expect(own.status).toBe(409);
    expect(await own.json()).toMatchObject({ code: 'OWN_ROLE' });
    const missing = '0190d000-0000-7000-8000-000000000000';
    const res = await s.request(`/admin/users/${missing}`, admin.cookie, { role: 'admin' });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'USER_NOT_FOUND' });
    expect(
      (await s.request(`/admin/users/${member.id}`, member.cookie, { role: 'admin' })).status,
    ).toBe(403);
    expect((await s.users.findById(member.id))?.role).toBe('member');
    expect((await (await s.request('/admin/audit-logs', admin.cookie)).json()).logs).toEqual([]);
  });

  it('管理者は、自分が指定されていない指定した人だけのノートも監査ログを残して読める。指定されていれば残さず、いいねもできる', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const bob = s.token('bob');
    const id = await s.publishedNote(bob, 'restricted');
    const read = await s.readNote(id, admin.cookie);
    expect(read.status).toBe(200);
    expect((await read.json()).permissions.like).toBe(false);
    const logs = async () =>
      (await (await s.request('/admin/audit-logs', admin.cookie)).json()).logs as unknown[];
    expect(await logs()).toEqual([
      expect.objectContaining({ action: 'note.read_by_admin', targetId: id }),
    ]);

    const added = await s.app.request(`/api/v1/notes/${id}/readers/admin`, {
      method: 'PUT',
      headers: { authorization: bob, 'content-type': 'application/json' },
      body: JSON.stringify({ publishedRevision: 1 }),
    });
    expect(added.status).toBe(200);
    expect((await (await s.readNote(id, admin.cookie)).json()).permissions.like).toBe(true);
    expect(await logs()).toHaveLength(1);
  });

  it('管理者のセッションはほかの人の非公開ノートを読め、読んだことが監査ログに残る。公開ノートは残さない', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const bob = s.token('bob');
    const privateId = await s.publishedNote(bob, 'private');
    const publicId = await s.publishedNote(bob, 'public');

    const read = await s.readNote(privateId, admin.cookie);
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({
      id: privateId,
      title: '題',
      markdown: '本文',
      html: '<p>本文</p>',
      visibility: 'private',
      // ふつうの手続きでは見つからないノートなので、いいねはできない
      permissions: expect.objectContaining({ like: false }),
    });
    const pub = await s.readNote(publicId, admin.cookie);
    expect(pub.status).toBe(200);
    expect((await pub.json()).permissions.like).toBe(true);

    const { logs } = await (await s.request('/admin/audit-logs', admin.cookie)).json();
    expect(logs).toEqual([
      expect.objectContaining({
        action: 'note.read_by_admin',
        actor: expect.objectContaining({ id: admin.id }),
        targetId: privateId,
        targetUser: null,
        detail: null,
      }),
    ]);
  });

  it('管理者がほかの人の非公開ノートを読んでも、代わりに読む新しいノートは、管理者がふつうに読めるものだけ出る', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const bob = s.token('bob');
    const old = await s.publishedNote(bob, 'private');
    const successorSeen = async (visibility: Visibility) => {
      const successorId = await s.publishedNote(bob, visibility, '新しい題');
      const chosen = await s.request(
        `/notes/${old}/status`,
        bob,
        { status: 'outdated', successorId },
        'PUT',
      );
      expect(await chosen.json()).toMatchObject({ successor: { id: successorId } });
      const read = await s.readNote(old, admin.cookie);
      const { successor } = (await read.json()) as { successor: { title: string } | null };
      return successor?.title ?? null;
    };
    expect(await successorSeen('private')).toBeNull();
    expect(await successorSeen('public')).toBe('新しい題');
  });

  it('ノートを読むのも、一般の人のセッションと管理者のトークンは 403。ないノートは 404。ほかのサイトからと GET では読めない', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const member = await s.session('member');
    const adminToken = s.token('root', { role: 'admin' });
    const id = await s.publishedNote(s.token('bob'), 'private');
    for (const auth of [member.cookie, adminToken]) {
      expect((await s.readNote(id, auth)).status).toBe(403);
    }
    expect((await s.readNote(crypto.randomUUID(), admin.cookie)).status).toBe(404);
    // ほかのサイトからの POST（CSRF）と、画像やリンクが送る GET では読めず、監査ログにも残らない
    expect((await s.readNote(id, admin.cookie, 'cross-site')).status).toBe(403);
    expect((await s.request(`/admin/notes/${id}/read`, admin.cookie)).status).toBe(404);
    expect((await s.request(`/admin/notes/${id}`, admin.cookie)).status).toBe(404);
    const { logs } = await (await s.request('/admin/audit-logs', admin.cookie)).json();
    expect(logs).toEqual([]);
  });

  const initialSettings = {
    defaultEditorMode: 'live',
    searchParaphrases: [],
    fileMaxMib: 100,
    uploadQuotaGib: null,
    showProfileEmail: false,
    linkCards: true,
    linkCardExcludedHosts: [],
    timeZone: 'Asia/Tokyo',
  };

  it('画面とトークンでメールアドレスの公開を切り替える。無効な人のメールアドレスと自己紹介は常に隠す', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const member = await s.session('member');
    const reader = s.token('reader', { scopes: ['notes:read'] });
    const adminToken = s.token('owner', { role: 'admin' });
    const email = async (auth: string) => {
      const res = await s.request('/users/member', auth);
      expect(res.status).toBe(200);
      return (await res.json()).email;
    };
    const address = 'member@example.com';
    expect(await email(member.cookie)).toBe(address);
    expect(await email(admin.cookie)).toBe(address);
    expect(await email(adminToken)).toBeNull();
    expect(await email(reader)).toBeNull();
    const own = await s.request('/users/reader', reader);
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({ email: 'reader@example.com' });
    const other = await s.session('other');
    const id = s.users.insert({ handle: 'left', disabled: true });
    await s.users.updateProfile(id, {
      introduction: { affiliation: '開発部', bio: 'DB の係', interests: [], savedAt: now },
    });
    const shared = { ...initialSettings, showProfileEmail: true };
    for (const [base, next] of [
      [initialSettings, shared],
      [shared, initialSettings],
    ] as const) {
      const res = await s.request('/admin/settings', admin.cookie, { ...next, base });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(next);
      for (const auth of [other.cookie, reader, adminToken]) {
        expect(await email(auth)).toBe(next.showProfileEmail ? address : null);
      }
      expect(await email(admin.cookie)).toBe(address);
      expect(await email(member.cookie)).toBe(address);
      for (const auth of [admin.cookie, other.cookie, reader, adminToken]) {
        const profile = await s.request('/users/left', auth);
        expect(profile.status).toBe(200);
        expect(await profile.json()).toMatchObject({
          disabled: true,
          email: null,
          introduction: null,
        });
      }
    }
  });

  it('人・タグ・ノートのミュートは本人だけに見え、相手・第三者・管理者に見えない', async () => {
    const s = setup();
    const alice = s.token('alice');
    const bob = s.token('bob');
    const other = await s.session('other');
    const admin = await s.session('admin', 'admin');
    const id = await s.publishedNote(bob, 'public');
    for (const path of ['users/bob', 'tags/csv', `notes/${id}`]) {
      const res = await s.app.request(`/api/v1/${path}/mute`, {
        method: 'PUT',
        headers: { authorization: alice },
      });
      expect(res.status).toBe(200);
    }
    const read = async (path: string, auth: string) => {
      const res = await s.request(path, auth);
      expect(res.status).toBe(200);
      return res.json();
    };
    expect(await read('/me/follows', alice)).toMatchObject({
      mutedAuthors: [{ handle: 'bob' }],
      mutedTags: [{ name: 'csv' }],
      mutedNotes: [{ id }],
    });
    expect(await read(`/notes/${id}`, alice)).toMatchObject({ muted: true });
    for (const auth of [bob, other.cookie, admin.cookie]) {
      expect(await read('/me/follows', auth)).toMatchObject({
        mutedAuthors: [],
        mutedTags: [],
        mutedNotes: [],
      });
      expect(await read(`/notes/${id}`, auth)).toMatchObject({ muted: false });
      expect(await read('/users/alice', auth)).toEqual({
        id: expect.any(String),
        handle: 'alice',
        displayName: 'alice さん',
        disabled: false,
        email: auth === admin.cookie ? 'alice@example.com' : null,
        introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
        pickedNotes: [],
      });
    }
  });

  it('管理者は全体設定を読んで変えられ、変えたエディタの既定値は GET /me の defaultEditorMode に出る。変えたことは監査ログに残る', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const member = await s.session('member');
    expect(await (await s.request('/admin/settings', admin.cookie)).json()).toEqual(
      initialSettings,
    );
    const changed = await s.request('/admin/settings', admin.cookie, {
      defaultEditorMode: 'source',
      searchParaphrases: [],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
      base: initialSettings,
    });
    expect(changed.status).toBe(200);
    expect(await changed.json()).toEqual({
      defaultEditorMode: 'source',
      searchParaphrases: [],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    });
    expect(await (await s.request('/me', member.cookie)).json()).toMatchObject({
      editorMode: null,
      locale: null,
      defaultEditorMode: 'source',
    });
    const { logs } = await (await s.request('/admin/audit-logs', admin.cookie)).json();
    expect(logs).toEqual([
      expect.objectContaining({
        action: 'settings.changed',
        actor: expect.objectContaining({ id: admin.id }),
        targetId: null,
        targetUser: null,
        detail:
          '{"timeZone":"Asia/Tokyo","defaultEditorMode":"source","searchParaphrases":[],"fileMaxMib":100,"uploadQuotaGib":null,"showProfileEmail":false,"linkCards":true,"linkCardExcludedHosts":[]}',
      }),
    ]);
  });

  it('管理者が保存した言い換えの辞書は、すぐにほかの人の検索（GET /search の paraphrases）に効く。言い方の前後の空白は除く', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const reader = s.token('reader', { scopes: ['notes:read'] });
    const changed = await s.request('/admin/settings', admin.cookie, {
      defaultEditorMode: 'live',
      searchParaphrases: [[' 先頭の0が消える ', '先頭ゼロが落ちる']],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
      base: initialSettings,
    });
    expect(await changed.json()).toEqual({
      defaultEditorMode: 'live',
      searchParaphrases: [['先頭の0が消える', '先頭ゼロが落ちる']],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    });
    const search = await s.request(
      `/search?${new URLSearchParams({ q: 'CSV 先頭の0が消える' })}`,
      reader,
    );
    expect((await search.json()).paraphrases).toEqual([
      { from: '先頭の0が消える', to: '先頭ゼロが落ちる', q: 'CSV 先頭ゼロが落ちる' },
    ]);
  });

  it('言い換えの組は言い方が 2〜10 個で、言い方に改行と区切り（, ， 、）は使えない（400、保存しない）', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const ten = Array.from({ length: 10 }, (_, i) => `言い方${i}`);
    for (const group of [
      ['ひとつだけ'],
      [...ten, '十一'],
      ['a、b', 'c'],
      ['a,b', 'c'],
      ['改\n行', 'c'],
      ['', 'c'],
    ]) {
      const res = await s.request('/admin/settings', admin.cookie, {
        defaultEditorMode: 'live',
        searchParaphrases: [group],
        fileMaxMib: 100,
        uploadQuotaGib: null,
        showProfileEmail: false,
        linkCards: true,
        linkCardExcludedHosts: [],
        timeZone: 'Asia/Tokyo',
        base: initialSettings,
      });
      expect(res.status).toBe(400);
    }
    expect(
      (
        await s.request('/admin/settings', admin.cookie, {
          defaultEditorMode: 'live',
          searchParaphrases: [ten],
          fileMaxMib: 100,
          uploadQuotaGib: null,
          showProfileEmail: false,
          linkCards: true,
          linkCardExcludedHosts: [],
          timeZone: 'Asia/Tokyo',
          base: initialSettings,
        })
      ).status,
    ).toBe(200);
    expect(await (await s.request('/admin/settings', admin.cookie)).json()).toEqual({
      defaultEditorMode: 'live',
      searchParaphrases: [ten],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    });
  });

  it('カードにしないサイトは、URL を貼ってもホストだけにそろえ、重なりを除いて保存する。保存した設定をもとに、続けて変えられる', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const change = (linkCardExcludedHosts: unknown, base: object = initialSettings) =>
      s.request('/admin/settings', admin.cookie, { ...base, linkCardExcludedHosts, base });
    const saved = await (
      await change([' https://WWW.Example.com:8080/a?b#c ', 'www.example.com.', '例え.jp'])
    ).json();
    expect(saved.linkCardExcludedHosts).toEqual(['www.example.com', 'xn--r8jz45g.jp']);
    expect((await change([], saved)).status).toBe(200);
  });

  it('カードにしないサイトは 100 件まで。ホストとして読めないもの、項目の省略は 400（保存しない）', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const change = (linkCardExcludedHosts: unknown) =>
      s.request('/admin/settings', admin.cookie, {
        ...initialSettings,
        linkCardExcludedHosts,
        base: initialSettings,
      });
    const hosts = Array.from({ length: 101 }, (_, i) => `${i}.example`);
    for (const invalid of [undefined, null, 'example.com', [''], ['*.example.com'], hosts]) {
      expect((await change(invalid)).status).toBe(400);
    }
    expect(await (await s.request('/admin/settings', admin.cookie)).json()).toEqual(
      initialSettings,
    );
    // 重なりは件数に入れない
    expect((await change([...hosts.slice(0, 100), 'https://0.example/'])).status).toBe(200);
  });

  describe('ログインの設定', () => {
    const initial = { emailDomains: [], requireApproval: false, emailGuide: '' };

    it('管理者が変えると、次のログインからすぐ効き、監査ログに残る。ドメインの大文字・全角・先頭の @・重なりはまとめる', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const requestCode = (email: string) =>
        s.app.request('/api/v1/auth/code', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email }),
        });
      expect(await (await s.request('/admin/settings/login', admin.cookie)).json()).toEqual({
        ...initial,
        managedByEnv: [],
      });
      expect((await requestCode('new@example.com')).status).toBe(422);
      const next = {
        emailDomains: ['example.com', 'b.example'],
        requireApproval: true,
        emailGuide: '',
      };
      const changed = await s.request('/admin/settings/login', admin.cookie, {
        emailDomains: [' ＠Example.com ', 'b.example', 'example.com'],
        requireApproval: true,
        emailGuide: '',
        base: initial,
      });
      expect(await changed.json()).toEqual({ ...next, managedByEnv: [] });
      expect((await requestCode('new@example.com')).status).toBe(204);
      const { logs } = await (await s.request('/admin/audit-logs', admin.cookie)).json();
      expect(logs).toEqual([
        expect.objectContaining({
          action: 'settings.login_changed',
          actor: expect.objectContaining({ id: admin.id }),
          targetId: null,
          detail: JSON.stringify(next),
        }),
      ]);
    });

    it('ほかの管理者が先に変えていたら 409 でいまの設定を返す。自分が入れなくなるドメインは 422、ドメインの形でなければ 400', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const save = (emailDomains: string[], base = initial) =>
        s.request('/admin/settings/login', admin.cookie, {
          emailDomains,
          requireApproval: false,
          emailGuide: '',
          base,
        });
      const blocked = await save(['b.example']);
      expect(blocked.status).toBe(422);
      expect(await blocked.json()).toMatchObject({ code: 'OWN_LOGIN_BLOCKED' });
      for (const domain of ['localhost', 'a@b.example', 'a.example,b.example', '']) {
        expect((await save([domain])).status).toBe(400);
      }
      expect((await save(['example.com'])).status).toBe(200);
      const conflicted = await save(['example.com', 'b.example']);
      expect(conflicted.status).toBe(409);
      expect(await conflicted.json()).toMatchObject({
        code: 'CONFLICT',
        data: {
          current: {
            emailDomains: ['example.com'],
            requireApproval: false,
            emailGuide: '',
            managedByEnv: [],
          },
        },
      });
    });

    it('断るときの案内は、書き方をそろえて保存し、次に断られた人からすぐに見える', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const refused = async () => {
        const res = await s.app.request('/api/v1/auth/code', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ email: 'new@example.org' }),
        });
        return [res.status, (await res.json()).data];
      };
      expect(await refused()).toEqual([422, { guide: '' }]);
      const save = (emailGuide: string) =>
        s.request('/admin/settings/login', admin.cookie, { ...initial, emailGuide, base: initial });
      expect((await save('あ'.repeat(501))).status).toBe(400);
      const saved = await save(' @example.com を使う\r\n困ったら総務へ \r\n');
      expect(await saved.json()).toMatchObject({
        emailGuide: '@example.com を使う\n困ったら総務へ',
      });
      expect(await refused()).toEqual([422, { guide: '@example.com を使う\n困ったら総務へ' }]);
    });

    it('環境変数で決めた項目は managedByEnv に並び、変えようとすると 409', async () => {
      const s = setup({ loginEnv: { requireApproval: true } });
      const admin = await s.session('admin', 'admin');
      const base = { emailDomains: [], requireApproval: true, emailGuide: '' };
      expect(await (await s.request('/admin/settings/login', admin.cookie)).json()).toEqual({
        ...base,
        managedByEnv: ['requireApproval'],
      });
      const res = await s.request('/admin/settings/login', admin.cookie, {
        emailDomains: ['example.com'],
        requireApproval: false,
        emailGuide: '',
        base,
      });
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({ code: 'SETTING_MANAGED_BY_ENV' });
    });

    it('一般の人のセッションと管理者のトークンには読めず変えられない（403）', async () => {
      const s = setup();
      const member = await s.session('member');
      for (const auth of [member.cookie, s.token('root', { role: 'admin' })]) {
        expect((await s.request('/admin/settings/login', auth)).status).toBe(403);
        const body = { ...initial, base: initial };
        expect((await s.request('/admin/settings/login', auth, body)).status).toBe(403);
      }
    });
  });

  describe('メールの文面', () => {
    const path = '/admin/settings/mail-templates';
    const listed = async (s: ReturnType<typeof setup>, cookie: string) =>
      ((await (await s.request(path, cookie)).json()) as { templates: MailTemplateView[] })
        .templates;

    it('管理者が変えると、次に送るメールから使う。監査ログに残り、プレビューでは保存しない', async () => {
      const s = setup({ loginEnv: { emailDomains: ['example.com'] } });
      const admin = await s.session('admin', 'admin');
      const before = (await listed(s, admin.cookie)).find((t) => t.kind === 'login_code');
      if (!before) throw new Error('login_code がない');
      const base = { ja: before.ja, en: before.en };
      const next = { ...base, ja: { subject: 'コードです', text: '番号は {{code}}\r\n以上\r\n' } };
      const preview = `${path}/login_code/preview`;
      expect(await (await s.request(preview, admin.cookie, next, 'POST')).json()).toMatchObject({
        ja: { subject: 'コードです', text: '番号は 123456\n以上\n' },
      });
      expect(await listed(s, admin.cookie)).toContainEqual(before);

      const saved = await s.request(`${path}/login_code`, admin.cookie, { ...next, base });
      expect(await saved.json()).toEqual({
        ...before,
        customized: true,
        ja: { subject: 'コードです', text: '番号は {{code}}\n以上' },
      });
      const logs = await (await s.request('/admin/audit-logs', admin.cookie)).text();
      expect(logs).toContain('settings.mail_template_changed');

      await s.app.request('/api/v1/auth/code', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'new@example.com' }),
      });
      expect(s.mailer.sent).toMatchObject([
        { subject: 'コードです', text: expect.stringMatching(/^番号は \d{6}\n以上\n$/) },
      ]);

      const stale = await s.request(`${path}/login_code`, admin.cookie, { ...base, base });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({
        code: 'CONFLICT',
        data: { current: { ja: { subject: 'コードです' } } },
      });
    });

    it('使えない項目は、どこの何かを添えて 422。件名の改行と空の本文は 400', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const text = { subject: '件名', text: '{{code}}' };
      const send = (en: object) =>
        s.request(`${path}/login_code/preview`, admin.cookie, { ja: text, en }, 'POST');
      const refused = await send({ subject: '{{code}}', text: '{{code}}' });
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({
        code: 'MAIL_TEMPLATE_INVALID',
        data: { locale: 'en', reason: 'text_only_variable', name: 'code' },
      });
      expect((await send({ ...text, subject: 'a\nb' })).status).toBe(400);
      expect((await send({ ...text, text: ' \n' })).status).toBe(400);
    });

    it('一般の人と、管理者のトークンでは使えない', async () => {
      const s = setup();
      const texts = { ja: { subject: 'a', text: 'b' }, en: { subject: 'a', text: 'b' } };
      const member = await s.session('member');
      for (const auth of [member.cookie, s.token('root', { role: 'admin' })]) {
        const responses = [
          await s.request(path, auth),
          await s.request(`${path}/approved`, auth, { ...texts, base: texts }),
          await s.request(`${path}/approved/preview`, auth, texts, 'POST'),
        ];
        expect(responses.map((r) => r.status)).toEqual([403, 403, 403]);
      }
    });
  });

  describe('メールの設定', () => {
    const initial = {
      host: '',
      port: 587,
      security: 'starttls',
      username: '',
      fromAddress: '',
      fromName: '',
    };
    const next = {
      host: 'mail.example.com',
      port: 465,
      security: 'tls',
      username: 'knowledge',
      fromAddress: 'knowledge@example.com',
      fromName: 'Knowledge',
    };

    it('管理者が変えられ、パスワードは応答にも監査ログにも出ない。確認のメールは自分に届く', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      expect(await (await s.request('/admin/settings/mail', admin.cookie)).json()).toEqual({
        ...initial,
        hasPassword: false,
        managedByEnv: false,
      });
      const test = (body: object) =>
        s.request('/admin/settings/mail/test', admin.cookie, body, 'POST');
      expect(await (await test({})).json()).toMatchObject({ code: 'MAIL_NOT_CONFIGURED' });

      const body = { ...next, base: initial };
      const refused = await s.request('/admin/settings/mail', admin.cookie, body);
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({ code: 'MAIL_PASSWORD_REQUIRED' });
      const saved = await s.request('/admin/settings/mail', admin.cookie, {
        ...body,
        password: 'himitsu',
      });
      expect(await saved.json()).toEqual({ ...next, hasPassword: true, managedByEnv: false });
      const logs = await (await s.request('/admin/audit-logs', admin.cookie)).text();
      expect(logs).toContain('settings.mail_changed');
      expect(logs).not.toContain('himitsu');

      expect(await (await test({})).json()).toEqual({ to: 'admin@example.com', failure: null });
      expect(s.mailServer.sender.sent).toMatchObject([
        {
          connection: { url: 'smtps://knowledge:himitsu@mail.example.com:465' },
          mail: { to: 'admin@example.com' },
        },
      ]);
      s.mailServer.sender.failure = ['auth', '535 だめ', null];
      expect(await (await test({ settings: { ...next, password: 'x' } })).json()).toEqual({
        to: 'admin@example.com',
        failure: { reason: 'auth', response: '535 だめ' },
      });
    });

    it('SSO を設定していないのにメールをやめると、わけを添えて 422', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const saved = { ...next, username: '' };
      const save = (settings: object, base: object) =>
        s.request('/admin/settings/mail', admin.cookie, { ...settings, base });
      expect((await save(saved, initial)).status).toBe(200);

      const refused = await save(initial, saved);
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({ code: 'SSO_REQUIRED' });
      const kept = await s.request('/admin/settings/mail', admin.cookie);
      expect(await kept.json()).toMatchObject(saved);
    });

    it('ほかの管理者が先に変えていたら 409。URL に混ざる記号を含むサーバーの名前と、差出人のアドレスのない設定は 400', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const save = (changes: object, base: object = initial) =>
        s.request('/admin/settings/mail', admin.cookie, {
          ...next,
          username: '',
          ...changes,
          base,
        });
      for (const changes of [
        { host: 'evil.example/?x=' },
        { host: 'user@evil.example' },
        { host: 'mail.example.com:25' },
        { port: 0 },
        { fromAddress: '' },
        { fromAddress: 'knowledge' },
        { fromName: 'a\nBcc: x@example.com' },
      ]) {
        expect((await save(changes)).status).toBe(400);
      }
      expect((await save({})).status).toBe(200);
      const conflicted = await save({ host: 'other.example' });
      expect(conflicted.status).toBe(409);
      expect(await conflicted.json()).toMatchObject({
        code: 'CONFLICT',
        data: { current: { host: 'mail.example.com' } },
      });
    });

    it('一般の人のセッションと管理者のトークンには使えない（403）', async () => {
      const s = setup();
      const member = await s.session('member');
      for (const auth of [member.cookie, s.token('root', { role: 'admin' })]) {
        const statuses = [
          await s.request('/admin/settings/mail', auth),
          await s.request('/admin/settings/mail', auth, { ...initial, base: initial }),
          await s.request('/admin/settings/mail/test', auth, {}, 'POST'),
        ].map((res) => res.status);
        expect(statuses).toEqual([403, 403, 403]);
      }
    });
  });

  describe('SSO の設定', () => {
    const initial = { issuer: '', clientId: '', trustEmail: false };
    const next = {
      issuer: 'https://idp.example.com/tenant',
      clientId: 'knowledge',
      trustEmail: true,
    };
    const redirectUri = 'https://knowledge.example.com/api/v1/auth/oidc/callback';

    it('管理者が変えるとログインの画面にすぐ出る。シークレットは応答にも監査ログにも出ない', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      expect(await (await s.request('/admin/settings/sso', admin.cookie)).json()).toEqual({
        ...initial,
        hasSecret: false,
        redirectUri,
        managedByEnv: false,
      });
      const check = (body: object) =>
        s.request('/admin/settings/sso/check', admin.cookie, body, 'POST');
      expect(await (await check({})).json()).toMatchObject({ code: 'SSO_NOT_CONFIGURED' });

      const body = { ...next, base: initial };
      const refused = await s.request('/admin/settings/sso', admin.cookie, body);
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({ code: 'SSO_SECRET_REQUIRED' });
      const saved = await s.request('/admin/settings/sso', admin.cookie, {
        ...body,
        clientSecret: 'himitsu',
      });
      expect(await saved.json()).toEqual({
        ...next,
        hasSecret: true,
        redirectUri,
        managedByEnv: false,
      });
      // 許すドメインがないので、メールのコードではログインできなくなる
      const methods = await s.request('/auth/methods', admin.cookie);
      expect(await methods.json()).toMatchObject({ sso: true, code: false });
      const logs = await (await s.request('/admin/audit-logs', admin.cookie)).text();
      expect(logs).toContain('settings.sso_changed');
      expect(logs).not.toContain('himitsu');

      expect(await (await check({})).json()).toEqual({ failure: null });
      const { issuer, clientId } = next;
      expect(s.ssoServer.connector.connected).toEqual([
        { issuer, clientId, clientSecret: 'himitsu' },
      ]);
      s.ssoServer.connector.failure = ['client', 'だめ'];
      expect(await (await check({ settings: { ...next, clientSecret: 'x' } })).json()).toEqual({
        failure: { reason: 'client', actualIssuer: null },
      });
    });

    it('ほかの管理者が先に変えていたら 409。発行者にならない URL と、クライアント ID のない設定は 400', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const save = (changes: object) =>
        s.request('/admin/settings/sso', admin.cookie, {
          ...next,
          clientSecret: 'himitsu',
          ...changes,
          base: initial,
        });
      for (const changes of [
        { issuer: 'idp.example.com' },
        { issuer: 'file:///etc/passwd' },
        { issuer: 'https://user:pass@idp.example.com' },
        { issuer: 'https://idp.example.com/?a=1' },
        { clientId: ' ' },
        { clientSecret: ' ' },
      ]) {
        expect((await save(changes)).status).toBe(400);
      }
      expect((await save({})).status).toBe(200);
      const conflicted = await save({ clientId: 'other' });
      expect(conflicted.status).toBe(409);
      expect(await conflicted.json()).toMatchObject({
        code: 'CONFLICT',
        data: { current: { clientId: 'knowledge' } },
      });
    });

    it('一般の人のセッションと管理者のトークンには使えない（403）', async () => {
      const s = setup();
      const member = await s.session('member');
      for (const auth of [member.cookie, s.token('root', { role: 'admin' })]) {
        const statuses = [
          await s.request('/admin/settings/sso', auth),
          await s.request('/admin/settings/sso', auth, { ...initial, base: initial }),
          await s.request('/admin/settings/sso/check', auth, {}, 'POST'),
        ].map((res) => res.status);
        expect(statuses).toEqual([403, 403, 403]);
      }
    });
  });

  describe('意味検索の設定', () => {
    const path = '/admin/settings/semantic-search';
    const next = {
      url: 'http://tei.example.com:8080',
      model: 'm',
      revision: 'r',
      minSimilarity: 0.5,
    };

    it('管理者が変えると、索引の状態にすぐ効き、監査ログに残る。確かめた結果とわけを返す', async () => {
      const s = setup({ semanticSearch: false });
      const admin = await s.session('admin', 'admin');
      const initial = (await (await s.request(path, admin.cookie)).json()) as object;
      expect(initial).toMatchObject({ url: '', managedByEnv: false });
      const check = async (body: object) =>
        (await s.request(`${path}/check`, admin.cookie, body, 'POST')).json();
      expect(await check({})).toMatchObject({ code: 'SEMANTIC_SEARCH_NOT_CONFIGURED' });

      const saved = await s.request(path, admin.cookie, { ...next, base: initial });
      expect(await saved.json()).toEqual({ ...next, managedByEnv: false });
      const index = await s.request('/admin/semantic-index', admin.cookie);
      expect(await index.json()).toMatchObject({ configured: true });
      const logs = await (await s.request('/admin/audit-logs', admin.cookie)).text();
      expect(logs).toContain('settings.semantic_search_changed');

      expect(await check({})).toEqual({ failure: null });
      const { minSimilarity: _, ...server } = next;
      expect(s.embeddingServer.connector.checked).toEqual([server]);
      const actual = { model: 'other', revision: null };
      s.embeddingServer.connector.failure = ['model_mismatch', '違う', actual];
      expect(await check({ settings: next })).toEqual({
        failure: { reason: 'model_mismatch', actual },
      });
    });

    it('ほかの管理者が先に変えていたら 409。サーバーの URL の形でないものと、モデルのない設定は 400。環境変数で決めていれば 409', async () => {
      const s = setup({ semanticSearch: false });
      const admin = await s.session('admin', 'admin');
      const base = await (await s.request(path, admin.cookie)).json();
      const save = (changes: object) =>
        s.request(path, admin.cookie, { ...next, ...changes, base });
      for (const changes of [
        { url: 'tei:8080' },
        { url: 'file:///etc/passwd' },
        { url: 'http://user:pass@tei' },
        { url: 'http://tei/?a=1' },
        { model: ' ' },
        { revision: '' },
        { minSimilarity: 1.1 },
      ]) {
        expect((await save(changes)).status).toBe(400);
      }
      expect((await save({})).status).toBe(200);
      const conflicted = await save({ minSimilarity: 0.1 });
      expect(conflicted.status).toBe(409);
      expect(await conflicted.json()).toMatchObject({
        code: 'CONFLICT',
        data: { current: { minSimilarity: 0.5 } },
      });

      const managed = setup();
      const other = await managed.session('admin', 'admin');
      const refused = await managed.request(path, other.cookie, { ...next, base });
      expect(await refused.json()).toMatchObject({ code: 'SETTING_MANAGED_BY_ENV' });
    });

    it('OUTBOUND_ALLOWED_HOSTS にないホストは保存できず（422）、確認でもつながない', async () => {
      const s = setup({ semanticSearch: false, allowedHosts: 'search.example.com' });
      const admin = await s.session('admin', 'admin');
      const base = await (await s.request(path, admin.cookie)).json();
      const refused = await s.request(path, admin.cookie, { ...next, base });
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({ code: 'HOST_NOT_ALLOWED' });
      const check = await s.request(`${path}/check`, admin.cookie, { settings: next }, 'POST');
      expect(await check.json()).toEqual({ failure: { reason: 'host_not_allowed', actual: null } });
      expect(s.embeddingServer.connector.checked).toEqual([]);
    });

    it('一般の人のセッションと管理者のトークンには使えない（403）', async () => {
      const s = setup();
      const member = await s.session('member');
      for (const auth of [member.cookie, s.token('root', { role: 'admin' })]) {
        const statuses = [
          await s.request(path, auth),
          await s.request(path, auth, { ...next, base: next }),
          await s.request(`${path}/check`, auth, {}, 'POST'),
        ].map((res) => res.status);
        expect(statuses).toEqual([403, 403, 403]);
      }
    });
  });

  describe('お知らせ', () => {
    const path = '/admin/settings/announcement';

    it('終了日時だけの変更も照合し、期限からは管理者だけが設定を読める', async ({
      onTestFinished,
    }) => {
      const s = setup();
      const original = now;
      onTestFinished(() => s.setNow(original));
      s.setNow(new Date('2026-12-15T10:00:00+09:00'));
      const admin = await s.session('admin', 'admin');
      const member = await s.session('member');
      const shown = async () => (await s.request('/announcement', member.cookie)).json();
      const settings = { message: '停止予定', expiresAt: '2026-12-15T01:01:00.000Z' };
      const post = (expiresAt: string) =>
        s.request(path, admin.cookie, { ...settings, expiresAt, base: { message: '' } });
      expect((await post('2026-02-30T09:00:00Z')).status).toBe(400);
      expect((await post('2026-12-15T10:00:00+09:00')).status).toBe(400);
      expect(await (await post('2026-12-15T10:01:00+09:00')).json()).toEqual(settings);
      expect(await shown()).toMatchObject({ announcement: settings });
      const stale = await s.request(path, admin.cookie, {
        message: '更新',
        base: { message: settings.message },
      });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({ data: { current: settings } });
      s.setNow(new Date(settings.expiresAt));
      expect(await shown()).toEqual({ announcement: null });
      expect(await (await s.request(path, admin.cookie)).json()).toEqual(settings);
      expect(
        await (
          await s.request(path, admin.cookie, { message: settings.message, base: settings })
        ).json(),
      ).toEqual({ message: settings.message });
      expect(await shown()).toMatchObject({ announcement: { message: settings.message } });
    });

    it('管理者が出すと、ログインしている人が読める。空にするとやめる。先に変わっていれば 409', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const member = await s.session('member');
      const shown = async () => (await s.request('/announcement', member.cookie)).json();
      const save = (message: string, base: string) =>
        s.request(path, admin.cookie, { message, base: { message: base } });
      expect(await shown()).toEqual({ announcement: null });
      expect(await (await save(' 今夜\r\n停止します ', '')).json()).toEqual({
        message: '今夜\n停止します',
      });
      expect(await shown()).toEqual({
        announcement: { id: expect.any(String), message: '今夜\n停止します' },
      });
      expect(await (await s.request(path, admin.cookie)).json()).toEqual({
        message: '今夜\n停止します',
      });
      const conflicted = await save('ほかの文', '');
      expect(conflicted.status).toBe(409);
      expect(await conflicted.json()).toMatchObject({
        data: { current: { message: '今夜\n停止します' } },
      });
      expect((await save('あ'.repeat(501), '今夜\n停止します')).status).toBe(400);
      await save('', '今夜\n停止します');
      expect(await shown()).toEqual({ announcement: null });
    });

    it('変えられるのは管理者のセッションだけ。ログインしていない人とトークンは読めない', async () => {
      const s = setup();
      const member = await s.session('member');
      const token = s.token('root', { role: 'admin' });
      for (const auth of [member.cookie, token]) {
        expect((await s.request(path, auth)).status).toBe(403);
        const body = { message: 'x', base: { message: '' } };
        expect((await s.request(path, auth, body)).status).toBe(403);
      }
      expect((await s.request('/announcement', token)).status).toBe(403);
      expect((await s.request('/announcement', 'Bearer x')).status).toBe(401);
    });
  });

  describe('案内（このサイトについて）', () => {
    const path = '/admin/settings/site-guide';

    it('管理者が変えると、ログインしている人が読める。初期の文面に戻せる。先に変わっていれば 409、空なら 400', async () => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const member = await s.session('member');
      const shown = async (locale: string) =>
        (await s.request(`/site-guide?locale=${locale}`, member.cookie)).json();
      const save = (texts: { ja: string; en: string }, base: { ja: string; en: string }) =>
        s.request(path, admin.cookie, { ...texts, base });
      const { defaults } = await (await s.request(path, admin.cookie)).json();
      expect(await shown('ja')).toMatchObject({ updatedAt: null });
      const written = { ja: '# 決まり\r\n本文', en: defaults.en };
      const saved = { ja: '# 決まり\n本文', en: defaults.en };
      expect(await (await save(written, defaults)).json()).toEqual({ ...saved, defaults });
      expect(await shown('ja')).toEqual({
        html: `<p>${saved.ja}</p>`,
        markdown: saved.ja,
        updatedAt: now.toISOString(),
      });
      expect(await shown('en')).toMatchObject({ updatedAt: null });
      const conflicted = await save({ ja: 'ほか', en: 'x' }, defaults);
      expect(conflicted.status).toBe(409);
      expect(await conflicted.json()).toMatchObject({ data: { current: saved } });
      expect((await save({ ja: ' \n', en: 'x' }, saved)).status).toBe(400);
      expect((await save(defaults, saved)).status).toBe(200);
      expect(await shown('ja')).toMatchObject({ updatedAt: null });
    });

    it('変えられるのは管理者のセッションだけ', async () => {
      const s = setup();
      const member = await s.session('member');
      const token = s.token('root', { role: 'admin' });
      const body = { ja: 'a', en: 'b', base: { ja: 'a', en: 'b' } };
      for (const auth of [member.cookie, token]) {
        expect((await s.request(path, auth)).status).toBe(403);
        expect((await s.request(path, auth, body)).status).toBe(403);
      }
    });
  });

  it('画像でないファイルの上限は 1〜500 MiB の整数で変えられ、GET /me の fileMaxMib に出る。ほかの値は 400 で、保存しない', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const member = await s.session('member');
    const save = (fileMaxMib: unknown) =>
      s.request('/admin/settings', admin.cookie, {
        ...initialSettings,
        fileMaxMib,
        base: initialSettings,
      });
    const limit = async () => (await (await s.request('/me', member.cookie)).json()).fileMaxMib;
    for (const wrong of [0, 501, 1.5, '100', null, undefined]) {
      expect((await save(wrong)).status).toBe(400);
    }
    expect(await limit()).toBe(100);
    expect((await save(500)).status).toBe(200);
    expect(await limit()).toBe(500);
  });

  it('1 人の合計の上限は 1〜10000 GiB の整数か null（上限なし）で変えられる。ほかの値は 400 で、保存しない', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const read = async () => (await s.request('/admin/settings', admin.cookie)).json();
    const save = async (uploadQuotaGib: unknown) => {
      const base = await read();
      return s.request('/admin/settings', admin.cookie, { ...base, uploadQuotaGib, base });
    };
    for (const wrong of [0, 10_001, 1.5, '10', undefined]) {
      expect((await save(wrong)).status).toBe(400);
    }
    expect((await read()).uploadQuotaGib).toBeNull();
    for (const right of [10_000, null]) {
      expect((await save(right)).status).toBe(200);
      expect((await read()).uploadQuotaGib).toBe(right);
    }
  });

  it('管理者だけが、添付ファイルの使用量を、全体と、アップロードした人ごとに読める', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const alice = await s.session('alice');
    for (const [id, size] of [
      ['a-1', 5],
      ['a-2', 7],
    ] as const) {
      await s.attachments.storageCleanups.reserve(id, new Date(0));
      await s.attachments.create({
        id,
        uploaderId: alice.id,
        storageKey: id,
        filename: '図.png',
        contentType: 'image/png',
        size,
        sha256: '',
        imageSize: null,
        createdAt: new Date(0),
      });
    }
    expect(await (await s.request('/admin/attachments/usage', admin.cookie)).json()).toMatchObject({
      files: 2,
      bytes: 12,
      uploaders: [
        { user: { id: alice.id, handle: 'alice', disabled: false }, files: 2, bytes: 12 },
      ],
    });
    for (const auth of [alice.cookie, s.token('root', { role: 'admin' })]) {
      expect((await s.request('/admin/attachments/usage', auth)).status).toBe(403);
    }
  });

  it('管理者だけが、動いているバージョンを読める', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const alice = await s.session('alice');
    expect(await (await s.request('/admin/version', admin.cookie)).json()).toEqual({
      version: '1.2.0',
    });
    for (const auth of [alice.cookie, s.token('root', { role: 'admin' })]) {
      expect((await s.request('/admin/version', auth)).status).toBe(403);
    }
  });

  it('全体設定は、一般の人のセッションと管理者のトークンには読めず変えられない（403）', async () => {
    const s = setup();
    const member = await s.session('member');
    const adminToken = s.token('root', { role: 'admin' });
    for (const auth of [member.cookie, adminToken]) {
      expect((await s.request('/admin/settings', auth)).status).toBe(403);
      expect(
        (
          await s.request('/admin/settings', auth, {
            defaultEditorMode: 'source',
            searchParaphrases: [],
            fileMaxMib: 100,
            uploadQuotaGib: null,
            showProfileEmail: false,
            linkCards: true,
            linkCardExcludedHosts: [],
            timeZone: 'Asia/Tokyo',
            base: initialSettings,
          })
        ).status,
      ).toBe(403);
    }
  });

  it('開いたあとにほかの管理者が全体設定を変えていたら、409 で何も変えず、いまの設定を返す。base を省くと 400', async () => {
    const s = setup();
    const alice = await s.session('alice', 'admin');
    const bob = await s.session('bob', 'admin');
    const save = (cookie: Parameters<typeof s.request>[1], pair: string[], base?: object) =>
      s.request('/admin/settings', cookie, {
        defaultEditorMode: 'live',
        searchParaphrases: [pair],
        fileMaxMib: 100,
        uploadQuotaGib: null,
        showProfileEmail: false,
        linkCards: true,
        linkCardExcludedHosts: [],
        timeZone: 'Asia/Tokyo',
        base,
      });
    expect((await save(bob.cookie, ['稟議', '決裁'], initialSettings)).status).toBe(200);
    const stored = {
      defaultEditorMode: 'live',
      searchParaphrases: [['稟議', '決裁']],
      fileMaxMib: 100,
      uploadQuotaGib: null,
      showProfileEmail: false,
      linkCards: true,
      linkCardExcludedHosts: [],
      timeZone: 'Asia/Tokyo',
    };

    const conflicted = await save(alice.cookie, ['PC', 'パソコン'], initialSettings);
    expect(conflicted.status).toBe(409);
    expect(await conflicted.json()).toMatchObject({ code: 'CONFLICT', data: { current: stored } });
    expect((await save(alice.cookie, ['PC', 'パソコン'])).status).toBe(400);
    expect(await (await s.request('/admin/settings', alice.cookie)).json()).toEqual(stored);

    expect((await save(alice.cookie, ['PC', 'パソコン'], stored)).status).toBe(200);
    const { logs } = await (await s.request('/admin/audit-logs', alice.cookie)).json();
    expect(logs.map((log: { actor: { id: string } }) => log.actor.id)).toEqual([alice.id, bob.id]);
  });

  it('管理者は、イベントの配信の滞留・再試行待ち・隔離の件数と、失敗したイベントの対象・分類・次の時刻を読める。中身は返さない', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const at = new Date('2026-12-15T10:00:00+09:00');
    s.setNow(at);
    expect(await (await s.request('/admin/deliveries', admin.cookie)).json()).toEqual({
      pending: 0,
      retrying: 0,
      quarantined: 0,
      oldestPendingAt: null,
      failed: [],
    });

    s.events.push({ type: 'note.trashed', noteId: 'n-1' });
    await s.outbox.deliver(10, at, async () => {
      throw new TypeError('ノートの本文を含む失敗の文');
    });
    expect(await (await s.request('/admin/deliveries', admin.cookie)).json()).toEqual({
      pending: 1,
      retrying: 1,
      quarantined: 0,
      oldestPendingAt: at.toISOString(),
      failed: [
        {
          id: expect.any(String),
          type: 'note.trashed',
          target: { kind: 'note', id: 'n-1' },
          attempts: 1,
          reason: 'TypeError',
          nextAttemptAt: new Date(at.getTime() + 60_000).toISOString(),
        },
      ],
    });
  });

  it('管理者が隔離したイベントを再実行すると、次の配信で配る。2 度呼んでも同じ', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    s.events.push({ type: 'note.trashed', noteId: 'n-1' });
    let at: Date | null = new Date('2026-12-15T10:00:00+09:00');
    let id = '';
    while (at !== null) {
      const { failed } = await s.outbox.deliver(10, at, async () => {
        throw new Error('失敗');
      });
      id = failed[0]?.id ?? '';
      at = failed[0]?.nextAttemptAt ?? null;
    }
    const status = async () => (await s.request('/admin/deliveries', admin.cookie)).json();
    expect(await status()).toMatchObject({
      pending: 0,
      quarantined: 1,
      failed: [{ id, attempts: 10, nextAttemptAt: null }],
    });

    expect((await s.retryDelivery(id, admin.cookie)).status).toBe(204);
    expect((await s.retryDelivery(id, admin.cookie)).status).toBe(204);
    expect(await status()).toMatchObject({ pending: 1, quarantined: 0, failed: [] });
    const delivered: DomainEvent[] = [];
    await s.outbox.deliver(10, new Date('2026-12-15T10:00:00+09:00'), async (event) => {
      delivered.push(event);
    });
    expect(delivered).toEqual([{ type: 'note.trashed', noteId: 'n-1' }]);
  });

  it('配信の状態と再実行も、一般の人のセッションと管理者のトークンは 403。ないイベントの再実行は 404 EVENT_NOT_FOUND', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const member = await s.session('member');
    const adminToken = s.token('admin2', { role: 'admin' });
    for (const auth of [member.cookie, adminToken]) {
      expect((await s.request('/admin/deliveries', auth)).status).toBe(403);
      expect((await s.retryDelivery(crypto.randomUUID(), auth)).status).toBe(403);
    }
    const missing = await s.retryDelivery(crypto.randomUUID(), admin.cookie);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'EVENT_NOT_FOUND' });
  });

  it('意味検索の設定がなければ、設定されていないことだけを返す。再実行は何もしない', async () => {
    const s = setup({ semanticSearch: false });
    const admin = await s.session('admin', 'admin');
    expect(await (await s.request('/admin/semantic-index', admin.cookie)).json()).toEqual({
      configured: false,
    });
    expect((await s.retryEmbedding(crypto.randomUUID(), admin.cookie)).status).toBe(204);
  });

  it('管理者は、意味検索の世代を作り終えていないわけと、失敗したノートの ID・分類・次の時刻を読める。題・本文・失敗の文は返さない。1 件ずつ再実行すれば、正常なノートを作り直さずに使えるようになる', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const alice = s.token('alice');
    const at = new Date('2026-12-15T10:00:00+09:00');
    const minutesLater = (minutes: number) => new Date(at.getTime() + minutes * 60_000);
    s.setNow(at);
    const status = async () =>
      (await s.request('/admin/semantic-index', admin.cookie)).json() as Promise<unknown>;
    expect(await status()).toEqual({
      configured: true,
      state: 'notStarted',
      initialBuild: { remaining: 0, quarantined: 0, quarantineLimit: 1 },
      pending: 0,
      quarantined: 0,
      oldestPendingAt: null,
      failed: [],
    });

    const broken = [
      await s.indexedNote(alice, '壊れた記事 1'),
      await s.indexedNote(alice, '壊れた記事 2'),
    ];
    await s.indexedNote(alice, '正常な記事');
    s.rejectEmbeddingOf('壊れた記事');
    await s.embed();
    expect(await status()).toEqual({
      configured: true,
      state: 'building',
      initialBuild: { remaining: 2, quarantined: 0, quarantineLimit: 1 },
      pending: 2,
      quarantined: 0,
      oldestPendingAt: at.toISOString(),
      failed: broken.map((noteId) => ({
        noteId,
        attempts: 1,
        reason: 'TypeError',
        nextAttemptAt: minutesLater(1).toISOString(),
      })),
    });

    for (let minute = 1; minute <= 15; minute++) {
      s.setNow(minutesLater(minute));
      await s.embed();
    }
    expect(await status()).toEqual({
      configured: true,
      state: 'tooManyQuarantined',
      initialBuild: { remaining: 0, quarantined: 2, quarantineLimit: 1 },
      pending: 0,
      quarantined: 2,
      oldestPendingAt: null,
      failed: broken.map((noteId) => ({
        noteId,
        attempts: 5,
        reason: 'TypeError',
        nextAttemptAt: null,
      })),
    });

    // 原因を直して 1 件だけ再実行する。2 度呼んでも同じ
    s.rejectEmbeddingOf('壊れた記事 2');
    s.embedded.length = 0;
    expect((await s.retryEmbedding(broken[0] ?? '', admin.cookie)).status).toBe(204);
    expect((await s.retryEmbedding(broken[0] ?? '', admin.cookie)).status).toBe(204);
    expect(await status()).toMatchObject({ state: 'building', pending: 1, quarantined: 1 });
    await s.embed();
    expect(s.embedded).toEqual([['検索文書: 壊れた記事 1\n本文']]);
    expect(await status()).toMatchObject({
      state: 'ready',
      quarantined: 1,
      failed: [{ noteId: broken[1] }],
    });
  });

  it('意味検索の状態と再実行も、一般の人のセッションと管理者のトークンは 403', async () => {
    const s = setup();
    const member = await s.session('member');
    const adminToken = s.token('admin2', { role: 'admin' });
    for (const auth of [member.cookie, adminToken]) {
      expect((await s.request('/admin/semantic-index', auth)).status).toBe(403);
      expect((await s.retryEmbedding(crypto.randomUUID(), auth)).status).toBe(403);
    }
  });

  it('管理者が Webhook の送り先を足すと、署名に使う秘密の値を返すのはその応答だけで、一覧には新しい順に状態だけが並ぶ', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const at = new Date('2026-12-15T10:00:00+09:00');
    s.setNow(at);
    const created = await s.webhookRequest('POST', '', admin.cookie, {
      url: 'https://search.example.com/hooks?key=k1',
    });
    expect(created.status).toBe(201);
    const { webhook, secret } = await created.json();
    expect(webhook).toEqual({
      id: expect.any(String),
      url: 'https://search.example.com/hooks?key=k1',
      createdAt: at.toISOString(),
      lastDeliveredAt: null,
      attempts: 0,
      lastError: null,
      nextAttemptAt: null,
    });
    expect(secret).toMatch(/^whsec_/);
    s.setNow(new Date('2026-12-15T10:01:00+09:00'));
    await s.webhookRequest('POST', '', admin.cookie, { url: 'http://10.0.0.5:8080/hooks' });

    const list = await (await s.request('/admin/webhooks', admin.cookie)).json();
    expect(list.webhooks).toEqual([
      expect.objectContaining({ url: 'http://10.0.0.5:8080/hooks' }),
      webhook,
    ]);
    expect(JSON.stringify(list)).not.toContain('whsec_');
  });

  it('OUTBOUND_ALLOWED_HOSTS にないホストは 422 で、何も足さない', async () => {
    const s = setup({ allowedHosts: 'search.example.com' });
    const admin = await s.session('admin', 'admin');
    const add = (url: string) => s.webhookRequest('POST', '', admin.cookie, { url });
    const refused = await add('https://other.example.com/hooks');
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ code: 'HOST_NOT_ALLOWED' });
    expect(await (await s.request('/admin/webhooks', admin.cookie)).json()).toEqual({
      webhooks: [],
    });
    expect((await add('https://search.example.com/hooks')).status).toBe(201);
  });

  it.each([
    ['http と https のほか', 'ftp://search.example.com/hooks'],
    ['URL でない文字列', 'search'],
    ['ユーザー名とパスワード付き', 'https://user:pass@search.example.com/hooks'],
    ['# 付き', 'https://search.example.com/hooks#top'],
    ['2000 文字を超える', `https://search.example.com/${'a'.repeat(2000)}`],
  ])('Webhook の送り先が%sなら 400 で、足さない', async (_, url) => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    expect((await s.webhookRequest('POST', '', admin.cookie, { url })).status).toBe(400);
    expect(await (await s.request('/admin/webhooks', admin.cookie)).json()).toEqual({
      webhooks: [],
    });
  });

  it('Webhook の送り先は何度消しても 204 で、足したことと消したことが送り先のオリジンだけで監査ログに 1 件ずつ残る', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    s.setNow(new Date('2026-12-15T10:00:00+09:00'));
    const created = await s.webhookRequest('POST', '', admin.cookie, {
      url: 'https://search.example.com/hooks?key=k1',
    });
    const { id } = (await created.json()).webhook;
    s.setNow(new Date('2026-12-15T10:01:00+09:00'));
    expect((await s.webhookRequest('DELETE', `/${id}`, admin.cookie)).status).toBe(204);
    expect((await s.webhookRequest('DELETE', `/${id}`, admin.cookie)).status).toBe(204);
    expect(await (await s.request('/admin/webhooks', admin.cookie)).json()).toEqual({
      webhooks: [],
    });

    const { logs } = await (await s.request('/admin/audit-logs', admin.cookie)).json();
    const common = {
      actor: expect.objectContaining({ id: admin.id }),
      targetId: id,
      targetUser: null,
      detail: 'https://search.example.com',
    };
    expect(logs).toEqual([
      expect.objectContaining({ ...common, action: 'webhook.deleted' }),
      expect.objectContaining({ ...common, action: 'webhook.created' }),
    ]);
  });

  it('失敗して再送を待つ送り先を再送すると、次の時刻がいまになる。続けて失敗した回数と理由は残る。ない送り先は 404 WEBHOOK_NOT_FOUND', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const at = new Date('2026-12-15T10:00:00+09:00');
    s.setNow(at);
    const created = await s.webhookRequest('POST', '', admin.cookie, {
      url: 'https://search.example.com/hooks',
    });
    const { id } = (await created.json()).webhook;
    await s.webhooks.claimDue(0, at, at);
    await s.webhooks.recordFailed({ id, claimedUntil: at }, 0, {
      attempts: 3,
      reason: 'HTTP_500',
      nextAttemptAt: new Date(at.getTime() + 4 * 60_000),
    });
    expect((await s.webhookRequest('POST', `/${id}/retry`, admin.cookie)).status).toBe(204);
    expect((await (await s.request('/admin/webhooks', admin.cookie)).json()).webhooks).toEqual([
      expect.objectContaining({
        id,
        attempts: 3,
        lastError: 'HTTP_500',
        nextAttemptAt: at.toISOString(),
      }),
    ]);

    const missing = await s.webhookRequest('POST', `/${crypto.randomUUID()}/retry`, admin.cookie);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'WEBHOOK_NOT_FOUND' });
  });

  it('署名の値を交換すると、新しい値をその応答でだけ返し、監査ログに残す。ない送り先は 404 WEBHOOK_NOT_FOUND', async () => {
    const s = setup();
    const admin = await s.session('admin', 'admin');
    const url = 'https://search.example.com/hooks?key=k1';
    const created = await (await s.webhookRequest('POST', '', admin.cookie, { url })).json();
    const { id } = created.webhook;
    const rotated = await s.webhookRequest('POST', `/${id}/rotate-secret`, admin.cookie);
    expect(rotated.status).toBe(200);
    const body = await rotated.json();
    expect(body).toEqual({
      webhook: created.webhook,
      secret: expect.stringMatching(/^whsec_/),
      previousUntil: expect.any(String),
    });
    expect(body.secret).not.toBe(created.secret);
    const { logs } = await (await s.request('/admin/audit-logs', admin.cookie)).json();
    expect(logs[0]).toMatchObject({
      action: 'webhook.secret_rotated',
      targetId: id,
      detail: 'https://search.example.com',
    });
    expect(JSON.stringify(logs)).not.toMatch(/whsec_|k1/);

    const path = `/${crypto.randomUUID()}/rotate-secret`;
    const missing = await s.webhookRequest('POST', path, admin.cookie);
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: 'WEBHOOK_NOT_FOUND' });
  });

  it('Webhook の一覧・追加・削除・再送・署名の値の交換も、一般の人のセッションと管理者のトークンは 403', async () => {
    const s = setup();
    const member = await s.session('member');
    const adminToken = s.token('admin2', { role: 'admin' });
    const url = 'https://search.example.com/hooks';
    for (const auth of [member.cookie, adminToken]) {
      expect((await s.request('/admin/webhooks', auth)).status).toBe(403);
      expect((await s.webhookRequest('POST', '', auth, { url })).status).toBe(403);
      expect((await s.webhookRequest('DELETE', `/${crypto.randomUUID()}`, auth)).status).toBe(403);
      for (const action of ['retry', 'rotate-secret']) {
        const path = `/${crypto.randomUUID()}/${action}`;
        expect((await s.webhookRequest('POST', path, auth)).status).toBe(403);
      }
    }
  });
});

describe('管理画面を開いた後に別の管理者が操作した場合', () => {
  it.each(['disable', 'enable', 'revoke-access'] as const)(
    '別の管理者が権限を外したら、前の画面からの %s と権限変更は反映しない',
    async (action) => {
      const s = setup();
      const first = await s.session('first', 'admin');
      const next = await s.session('next', 'admin');
      const target = await s.session('target');
      expect((await s.request('/admin/users', first.cookie)).status).toBe(200);
      if (action === 'enable') {
        expect((await s.userAction('disable', target.id, next.cookie)).status).toBe(200);
      }
      const change = await s.request(`/admin/users/${first.id}`, next.cookie, { role: 'member' });
      expect(change.status).toBe(200);
      expect((await s.userAction(action, target.id, first.cookie)).status).toBe(403);
      const promote = await s.request(`/admin/users/${target.id}`, first.cookie, { role: 'admin' });
      expect(promote.status).toBe(403);
      expect(await s.users.findById(target.id)).toMatchObject({
        role: 'member',
        disabled: action === 'enable',
      });
      expect((await s.request('/me', target.cookie)).status).toBe(action === 'enable' ? 401 : 200);
      expect((await s.userAction(action, target.id, next.cookie)).status).toBe(200);
      expect(await s.users.findById(target.id)).toMatchObject({ disabled: action === 'disable' });
      expect((await s.request('/me', target.cookie)).status).toBe(401);
    },
  );

  it.each(['disable', 'revoke-access'] as const)(
    '別の管理者が %s すると、一覧を開いた後に作ったセッションも止まる',
    async (action) => {
      const s = setup();
      const admin = await s.session('admin', 'admin');
      const other = await s.session('other', 'admin');
      const target = await s.session('target');
      expect((await s.request('/admin/users', admin.cookie)).status).toBe(200);
      const secret = await s.sessions.create({
        userId: target.id,
        expiresAt: new Date(now.getTime() + 86_400_000),
      });
      const later = `${SESSION_COOKIE}=${secret}`;
      expect((await s.request('/me', later)).status).toBe(200);
      expect((await s.userAction(action, target.id, other.cookie)).status).toBe(200);
      for (const cookie of [target.cookie, later])
        expect((await s.request('/me', cookie)).status).toBe(401);
      expect(await s.users.findById(target.id)).toMatchObject({ disabled: action === 'disable' });
    },
  );

  it('同じ時刻に二人が署名の値を交換しても移行期間を保ち、削除後の交換では送り先を復活させない', async () => {
    const s = setup();
    const a = await s.session('first', 'admin');
    const b = await s.session('second', 'admin');
    const created = await (
      await s.webhookRequest('POST', '', a.cookie, { url: 'https://search.example.com/hooks' })
    ).json();
    const path = `/${created.webhook.id}`;
    const rotate = (cookie: string) => s.webhookRequest('POST', `${path}/rotate-secret`, cookie);
    const first = await (await rotate(a.cookie)).json();
    const second = await (await rotate(b.cookie)).json();
    expect(first.previousUntil).toEqual(expect.any(String));
    expect(second.previousUntil).toBe(first.previousUntil);
    expect(new Set([created.secret, first.secret, second.secret]).size).toBe(3);
    const due = async (at: Date) =>
      (await s.webhooks.claimDue(0, at, at)).flatMap((row) => row.secrets);
    const end = new Date(first.previousUntil);
    expect(await due(new Date(end.getTime() - 1))).toEqual([
      second.secret,
      first.secret,
      created.secret,
    ]);
    expect(await due(end)).toEqual([second.secret]);
    expect((await s.webhookRequest('DELETE', path, b.cookie)).status).toBe(204);
    expect((await rotate(a.cookie)).status).toBe(404);
    expect(await s.webhooks.list()).toEqual([]);
  });
});
