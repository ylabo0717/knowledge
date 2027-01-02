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
import type { TokenScope } from '@knowledge/core';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { readZip, seenTarget, trashDraft } from './testing.js';

/** UTC ではまだ 28 日だが、日本時間では 29 日の 0 時 30 分 */
const now = new Date('2026-11-29T00:30:00+09:00');
const today = '2026-11-29';

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

/** 認証の値を要求のヘッダーにする。Cookie（セッション）ならそのまま、それ以外は Authorization（トークン） */
const credential = (auth: string): Record<string, string> =>
  auth.startsWith(`${SESSION_COOKIE}=`) ? { cookie: auth } : { authorization: auth };

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは、テストから直接書く */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const notes = new MemoryNoteRepository(users);
  const views = new MemoryNoteViewRepository();
  let time = now;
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
    clock: { now: () => time },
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
  const user = (
    handle: string,
    { role = 'member', createdAt }: { role?: 'member' | 'admin'; createdAt?: Date } = {},
  ) => {
    const id = users.insert({ handle, displayName: `${handle} さん`, role, createdAt });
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

  const trash = (id: string, auth: string) => trashDraft(app, id, credential(auth));
  const send = (method: string, path: string, auth?: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...(auth === undefined ? {} : credential(auth)),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** 下書きを公開する。version は下書きのバージョン番号 */
  const publish = async (id: string, auth: string, version = '0') => {
    const headers = {
      ...credential(auth),
      'content-type': 'application/json',
      'if-match': version,
    };
    const res = await app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers,
      body: await seenTarget(app, id, headers),
    });
    expect(res.status).toBe(200);
  };

  /** ノートを作って公開し、その ID を返す */
  const createPublished = async (
    auth: string,
    visibility: 'public' | 'restricted' | 'private' = 'public',
  ) => {
    const created = await send('POST', '/notes', auth, {
      title: '題',
      markdown: '本文',
      visibility,
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    await publish(id, auth);
    return id;
  };

  /** 本文を書き直して公開し直す */
  const republish = async (id: string, auth: string) => {
    const res = await app.request(`/api/v1/notes/${id}`, {
      method: 'PATCH',
      headers: { ...credential(auth), 'content-type': 'application/json', 'if-match': '0' },
      body: JSON.stringify({ markdown: '書き直した本文' }),
    });
    expect(res.status).toBe(200);
    await publish(id, auth, '1');
  };

  /** 画面と同じく、本文に空の JSON を付けて閲覧を送る */
  const recordView = (id: string, auth?: string) => send('POST', `/notes/${id}/views`, auth, {});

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

  return {
    user,
    send,
    trash,
    createPublished,
    republish,
    recordView,
    connect,
    recorded: () => views.recorded(),
    /** 時計を 1 秒進め、その時刻を返す */
    advance: () => {
      time = new Date(time.getTime() + 1000);
      return time;
    },
  };
}

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ status, code });
};

describe('POST /notes/{id}/views', () => {
  it('他人の公開ノートを画面のセッションで送ると 204 で、持ち主・日本時間の日・画面の経路で記録する', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const id = await s.createPublished(alice.token().auth);

    const res = await s.recordView(id, await bob.session());
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(s.recorded()).toEqual([
      { noteId: id, ownerId: alice.id, viewerId: bob.id, day: today, channel: 'web' },
    ]);
  });

  it('同じ人が同じ日に何度送っても 204 で、記録は 1 件', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token().auth);
    const bob = await s.user('bob').session();

    for (let i = 0; i < 3; i++) expect((await s.recordView(id, bob)).status).toBe(204);
    expect(s.recorded()).toHaveLength(1);
  });

  it('自分のノートは、公開でも非公開でも 204 で、記録しない', async () => {
    const s = setup();
    const alice = s.user('alice');
    const session = await alice.session();
    const open = await s.createPublished(alice.token().auth);
    const hidden = await s.createPublished(alice.token().auth, 'private');

    expect((await s.recordView(open, session)).status).toBe(204);
    expect((await s.recordView(hidden, session)).status).toBe(204);
    expect(s.recorded()).toEqual([]);
  });

  it('読めないノート（ない、他人の非公開、まだ公開していない、ゴミ箱）は、管理者でも 404 で、記録しない', async () => {
    const s = setup();
    const alice = s.user('alice').token().auth;
    const admin = await s.user('admin', { role: 'admin' }).session();
    const hidden = await s.createPublished(alice, 'private');
    const trashed = await s.createPublished(alice);
    expect((await s.trash(trashed, alice)).status).toBe(204);
    const draft = (await (await s.send('POST', '/notes', alice, { title: '下書き' })).json()) as {
      id: string;
    };

    for (const id of [hidden, trashed, draft.id, crypto.randomUUID(), 'not-a-uuid']) {
      await expectProblem(await s.recordView(id, admin), 404, 'NOT_FOUND');
    }
    expect(s.recorded()).toEqual([]);
  });

  it('トークンからは送れず 403。トークンの取得は自動で記録するので、二重に数えない', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token().auth);

    await expectProblem(await s.recordView(id, s.user('bob').token().auth), 403, 'FORBIDDEN');
    expect(s.recorded()).toEqual([]);
  });

  it('ログインしていなければ 401', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token().auth);
    await expectProblem(await s.recordView(id), 401, 'UNAUTHORIZED');
  });
});

describe('ノートの取得での閲覧の記録', () => {
  it('トークンでの GET /notes/{id} を、API の経路と使ったトークンで記録する', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const id = await s.createPublished(alice.token().auth);
    const { auth, tokenId } = bob.token(['notes:read']);

    expect((await s.send('GET', `/notes/${id}?format=none`, auth)).status).toBe(200);
    expect((await s.send('GET', `/notes/${id}?format=markdown`, auth)).status).toBe(200);
    expect(s.recorded()).toEqual([
      { noteId: id, ownerId: alice.id, viewerId: bob.id, day: today, channel: 'api', tokenId },
    ]);
  });

  it('トークンでの GET /notes/{id}.md も、API の経路と使ったトークンで記録する。セッションでは記録しない', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const id = await s.createPublished(alice.token().auth);
    const { auth, tokenId } = bob.token(['notes:read']);

    expect((await s.send('GET', `/notes/${id}.md`, await s.user('carol').session())).status).toBe(
      200,
    );
    expect((await s.send('GET', `/notes/${id}.md`, auth)).status).toBe(200);
    expect(s.recorded()).toEqual([
      { noteId: id, ownerId: alice.id, viewerId: bob.id, day: today, channel: 'api', tokenId },
    ]);
  });

  it('内部リンクの下見（GET /notes/link-previews）は、トークンでも画面のセッションでも閲覧として記録しない', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token().auth);
    const bob = s.user('bob');

    for (const auth of [bob.token(['notes:read']).auth, await bob.session()]) {
      const res = await s.send('GET', `/notes/link-previews?ids[]=${id}`, auth);
      expect(res.status).toBe(200);
      expect(((await res.json()) as { notes: { id: string }[] }).notes).toMatchObject([{ id }]);
    }
    expect(s.recorded()).toEqual([]);
  });

  it('管理者の公開ノートの一括の書き出し（GET /notes.zip）は閲覧として記録しない', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token().auth);
    const admin = await s.user('admin', { role: 'admin' }).session();
    const res = await s.send('GET', '/notes.zip', admin);
    expect(res.status).toBe(200);
    const [file] = readZip(await res.arrayBuffer()).values();
    expect(file?.text).toContain(id);
    expect(s.recorded()).toEqual([]);
  });

  it('トークンでの版の一覧と版の取得は、閲覧として記録しない', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token().auth);
    const { auth } = s.user('bob').token(['notes:read']);

    expect((await s.send('GET', `/notes/${id}/revisions`, auth)).status).toBe(200);
    expect((await s.send('GET', `/notes/${id}/revisions/1`, auth)).status).toBe(200);
    expect(s.recorded()).toEqual([]);
  });

  it('MCP の get_note を、MCP の経路と使ったトークンで記録する', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const id = await s.createPublished(alice.token().auth);
    const { secret, tokenId } = bob.token(['notes:read']);

    const client = await s.connect(secret);
    const result = await client.callTool({ name: 'get_note', arguments: { id } });
    expect(result.isError ?? false).toBe(false);
    expect(s.recorded()).toEqual([
      { noteId: id, ownerId: alice.id, viewerId: bob.id, day: today, channel: 'mcp', tokenId },
    ]);
  });

  it('画面のセッションでの GET /notes/{id} は記録しない（画面は表示してから POST /notes/{id}/views で送る）', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token().auth);

    expect((await s.send('GET', `/notes/${id}`, await s.user('bob').session())).status).toBe(200);
    expect(s.recorded()).toEqual([]);
  });

  it('持ち主のトークンでの取得は、公開でも非公開でも記録しない', async () => {
    const s = setup();
    const alice = s.user('alice').token().auth;
    const open = await s.createPublished(alice);
    const hidden = await s.createPublished(alice, 'private');

    for (const id of [open, hidden]) {
      expect((await s.send('GET', `/notes/${id}`, alice)).status).toBe(200);
    }
    expect(s.recorded()).toEqual([]);
  });

  it('取得に失敗したとき（読めないノート、見つからない見出し）は記録しない', async () => {
    const s = setup();
    const alice = s.user('alice').token().auth;
    const open = await s.createPublished(alice);
    const hidden = await s.createPublished(alice, 'private');
    const bob = s.user('bob').token(['notes:read']).auth;

    await expectProblem(await s.send('GET', `/notes/${hidden}`, bob), 404, 'NOT_FOUND');
    await expectProblem(
      await s.send('GET', `/notes/${open}?format=markdown&heading=none`, bob),
      404,
      'HEADING_NOT_FOUND',
    );
    expect(s.recorded()).toEqual([]);
  });
});

describe('GET /notes?unread=only', () => {
  /** alice が書き、bob が読む。unread は、その認証での未読のノートの ID を並びのまま返す */
  const withReader = async () => {
    const s = setup();
    const alice = s.user('alice').token().auth;
    const bob = s.user('bob');
    const session = await bob.session();
    const list = async (auth: string, query = '') => {
      const res = await s.send('GET', `/notes?unread=only${query}`, auth);
      expect(res.status).toBe(200);
      const page = (await res.json()) as { notes: { id: string }[]; nextCursor: string | null };
      return { ids: page.notes.map((n) => n.id), nextCursor: page.nextCursor };
    };
    const unread = async (auth: string, query?: string) => (await list(auth, query)).ids;
    const count = async (auth: string) =>
      ((await (await s.send('GET', '/me/unread-count', auth)).json()) as { count: number }).count;
    return { ...s, alice, bob, session, list, unread, count };
  };

  it('ほかの人のまだ読んでいないノートを新しい順に返し、画面で読むと除く。2 回読んでも、ほかの人が読んでも変わらない', async () => {
    const s = await withReader();
    const [first, second] = [await s.createPublished(s.alice), await s.createPublished(s.alice)];
    const own = await s.createPublished(s.session);
    expect(await s.unread(s.session)).toEqual([second, first]);
    expect((await s.recordView(first, s.session)).status).toBe(204);
    expect((await s.recordView(first, s.session)).status).toBe(204);
    expect(await s.unread(s.session)).toEqual([second]);
    // 同じ人のトークンでも、画面で読んだかで決まる
    expect(await s.unread(s.bob.token(['notes:read']).auth)).toEqual([second]);
    expect(await s.unread(await s.user('carol').session())).toEqual([own, second, first]);

    await s.recordView(second, s.session);
    expect(await s.list(s.session)).toEqual({ ids: [], nextCursor: null });
    // 指定しない一覧からは除かない
    const all = await s.send('GET', '/notes', s.session);
    expect(((await all.json()) as { notes: unknown[] }).notes).toHaveLength(3);
  });

  it('トークンで取得しただけのノートは、未読のまま', async () => {
    const s = await withReader();
    const id = await s.createPublished(s.alice);
    const token = s.bob.token(['notes:read']).auth;
    expect((await s.send('GET', `/notes/${id}`, token)).status).toBe(200);
    expect(await s.unread(s.session)).toEqual([id]);
  });

  it('一度読めば、公開し直しても未読に戻らない', async () => {
    const s = await withReader();
    const id = await s.createPublished(s.alice);
    await s.recordView(id, s.session);
    await s.republish(id, s.alice);
    expect(await s.unread(s.session)).toEqual([]);
    const all = await s.send('GET', '/notes?state=published', s.session);
    expect(await all.json()).toMatchObject({ notes: [{ id, publishedRevision: 2 }] });
  });

  it('「指定した人だけ」のノートは、選ばれた人の未読に並び、読むと除く。選ばれていない人には出ない', async () => {
    const s = await withReader();
    const id = await s.createPublished(s.alice, 'restricted');
    expect(await s.unread(s.session)).toEqual([]);
    const add = { publishedRevision: 1 };
    expect((await s.send('PUT', `/notes/${id}/readers/bob`, s.alice, add)).status).toBe(200);
    expect(await s.unread(s.session)).toEqual([id]);
    expect(await s.unread(await s.user('carol').session())).toEqual([]);

    expect((await s.recordView(id, s.session)).status).toBe(204);
    expect(await s.unread(s.session)).toEqual([]);
    // 持ち主に読んだことが伝わらないよう、閲覧の記録には残さない
    expect(s.recorded()).toEqual([]);
  });

  it('非公開・ゴミ箱・まだ公開していないノートと、muted=hide ならミュートしたノートは出ない', async () => {
    const s = await withReader();
    const shown = await s.createPublished(s.alice);
    const muted = await s.createPublished(s.alice);
    await s.createPublished(s.alice, 'private');
    const trashed = await s.createPublished(s.alice);
    expect((await s.trash(trashed, s.alice)).status).toBe(204);
    for (const auth of [s.alice, s.session])
      await s.send('POST', '/notes', auth, { title: '下書き' });
    expect((await s.send('PUT', `/notes/${muted}/mute`, s.bob.token().auth)).status).toBe(200);

    expect(await s.unread(s.session)).toEqual([muted, shown]);
    expect(await s.unread(s.session, '&muted=hide')).toEqual([shown]);
  });

  it('続きのページは、前のページを読んだあとでも、残りを抜かさず重ねずに返す', async () => {
    const s = await withReader();
    const ids = [];
    for (let i = 0; i < 3; i++) ids.unshift(await s.createPublished(s.alice));
    const first = await s.list(s.session, '&limit=2');
    expect(first.ids).toEqual(ids.slice(0, 2));
    for (const id of first.ids) await s.recordView(id, s.session);
    const cursor = encodeURIComponent(first.nextCursor ?? '');
    expect(await s.list(s.session, `&limit=2&cursor=${cursor}`)).toEqual({
      ids: ids.slice(2),
      nextCursor: null,
    });
  });

  it('使い始める前に公開したきりのノートは出ない。使い始めたあとに更新されると出る', async () => {
    const s = await withReader();
    const old = await s.createPublished(s.alice);
    const dave = await s.user('dave', { createdAt: s.advance() }).session();
    expect(await s.unread(dave)).toEqual([]);
    expect(await s.unread(s.session)).toEqual([old]);
    const fresh = await s.createPublished(s.alice);
    expect(await s.unread(dave)).toEqual([fresh]);
    s.advance();
    await s.republish(old, s.alice);
    expect(await s.unread(dave)).toEqual([old, fresh]);
  });

  it('数は一覧と合い、100 で止まる。ミュートしたノートは数えない', async () => {
    const s = await withReader();
    expect(await s.count(s.session)).toBe(0);
    const ids = [];
    for (let i = 0; i < 101; i++) ids.push(await s.createPublished(s.alice));
    expect(await s.count(s.session)).toBe(100);
    for (const id of ids.slice(3)) await s.recordView(id, s.session);
    expect(await s.count(s.session)).toBe(3);
    await s.send('PUT', `/notes/${ids[0]}/mute`, s.bob.token().auth);
    expect(await s.count(s.session)).toBe(2);
    expect(await s.unread(s.session, '&muted=hide')).toHaveLength(2);
  });

  it('まとめて既読にすると、一覧を開くまでのノートが既読になり、あとから公開されたノートは残る。送り直しても同じで、戻せる', async () => {
    const s = await withReader();
    const [a, b] = [await s.createPublished(s.alice), await s.createPublished(s.alice)];
    const openedAt = now.toISOString();
    s.advance();
    const fresh = await s.createPublished(s.alice);
    const batch = `/me/read-batches/${crypto.randomUUID()}`;
    for (let i = 0; i < 2; i++) {
      const res = await s.send('PUT', batch, s.session, { openedAt });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ count: 2 });
    }
    expect(await s.unread(s.session)).toEqual([fresh]);
    expect(s.recorded()).toEqual([]);

    await s.recordView(a, s.session);
    expect((await s.send('DELETE', batch, s.session)).status).toBe(204);
    expect(await s.unread(s.session)).toEqual([fresh, b]);
  });

  it('ほかの人のまとまりは戻せない。トークンでは数も読めず、既読にもできない', async () => {
    const s = await withReader();
    await s.createPublished(s.alice);
    const batch = `/me/read-batches/${crypto.randomUUID()}`;
    await s.send('PUT', batch, s.session, { openedAt: now.toISOString() });
    await s.send('DELETE', batch, await s.user('carol').session());
    expect(await s.unread(s.session)).toEqual([]);

    const token = s.bob.token().auth;
    expect((await s.send('GET', '/me/unread-count', token)).status).toBe(403);
    expect((await s.send('PUT', batch, token, { openedAt: now.toISOString() })).status).toBe(403);
    expect((await s.send('DELETE', batch, token)).status).toBe(403);
  });

  it('only のほかの値は 400', async () => {
    const s = await withReader();
    const res = await s.send('GET', '/notes?unread=true', s.session);
    expect(res.status).toBe(400);
  });
});
