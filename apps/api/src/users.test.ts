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
import { SESSION_COOKIE } from './authenticate.js';
import { seenTarget } from './testing.js';

const now = new Date('2026-11-26T10:00:00+09:00');

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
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
    sessions,
    loginAttempts: new MemoryLoginAttemptRepository(),
    ids: uuidV7Ids,
    clock: { now: () => now },
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown, resolve) => ({
        html: `<p>${markdown}</p>`,
        links: await resolve.links(
          [...markdown.matchAll(/\]\(\/notes\/(.+?)\)/g)].map((m) => ({
            kind: 'id',
            id: m[1] ?? '',
          })),
        ),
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
    { role = 'member', scopes = ['notes:write'] }: { role?: UserRole; scopes?: TokenScope[] } = {},
  ) => {
    const userId = users.insert({ handle, displayName: `${handle} さん`, role });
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

  /** ノートを作って公開し、その ID を返す */
  const published = async (authorization: string, body: object) => {
    const { id } = (await (
      await request('/notes', authorization, { title: '題', ...body })
    ).json()) as { id: string };
    const headers = { authorization, 'content-type': 'application/json', 'if-match': '0' };
    const res = await app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers,
      body: await seenTarget(app, id, headers),
    });
    expect(res.status).toBe(200);
    return id;
  };

  /** handle の人としてログインした画面から、JSON を送る */
  const fromScreen = async (handle: string, method: string, path: string, body?: object) => {
    const user = await users.findByHandle(handle);
    if (user === null) throw new Error(`${handle} がいない`);
    const secret = await sessions.create({
      userId: user.id,
      expiresAt: new Date(now.getTime() + 86_400_000),
    });
    return app.request(`/api/v1${path}`, {
      method,
      headers: {
        cookie: `${SESSION_COOKIE}=${secret}`,
        'content-type': 'application/json',
        'sec-fetch-site': 'same-origin',
      },
      ...(body && { body: JSON.stringify(body) }),
    });
  };
  /** 「まず読んでほしいノート」を選ぶ */
  const pick = (handle: string, noteIds: string[], baseNoteIds: string[] = []) =>
    fromScreen(handle, 'PUT', '/me/picked-notes', { noteIds, baseNoteIds });
  /** 人としてコメントする */
  const commentAs = (handle: string, noteId: string) =>
    fromScreen(handle, 'POST', `/notes/${noteId}/comments`, { body: 'コメント' });

  /** 人のページに出る「まず読んでほしいノート」の ID */
  const pickedOf = async (handle: string, authorization: string) => {
    const res = await request(`/users/${handle}`, authorization);
    const { pickedNotes } = (await res.json()) as { pickedNotes: { id: string }[] };
    return pickedNotes.map((note) => note.id);
  };

  return { app, users, token, request, fromScreen, published, pick, commentAs, pickedOf };
}

describe('GET /users', () => {
  /** 候補のユーザー名 */
  const handles = async (s: ReturnType<typeof setup>, authorization: string, query = '') => {
    const res = await s.request(`/users${query}`, authorization);
    expect(res.status).toBe(200);
    return ((await res.json()) as { users: { handle: string }[] }).users.map((u) => u.handle);
  };

  it('ノートを書いていない人も、公開している所属を添えて返す。自分は返さない', async () => {
    const s = setup();
    const alice = s.token('alice', { scopes: ['notes:read'] });
    const id = s.users.insert({ handle: 'bob', displayName: '鈴木 ボブ', role: 'admin' });
    await s.users.updateProfile(id, {
      introduction: { affiliation: '開発部', bio: 'ひとこと', interests: [], savedAt: now },
    });
    const res = await s.request('/users', alice);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      users: [
        { id, handle: 'bob', displayName: '鈴木 ボブ', disabled: false, affiliation: '開発部' },
      ],
    });
    // 自分を除くので、読む人ごとに違う
    expect(res.headers.get('cache-control')).toBe('private, no-store');
  });

  it('q を表示名かユーザー名に含む人を、q で始まる人を先にして返す。先頭の @・全角と半角・大文字と小文字は区別しない', async () => {
    const s = setup();
    const alice = s.token('alice');
    s.users.insert({ handle: 'k-sato', displayName: '佐藤 健' });
    s.users.insert({ handle: 'sato-m', displayName: '佐藤 美紀' });
    s.users.insert({ handle: 'suzuki', displayName: '鈴木 一郎' });
    for (const q of ['sato', '@sato', '＠ＳＡＴＯ']) {
      expect(await handles(s, alice, `?q=${encodeURIComponent(q)}`)).toEqual(['sato-m', 'k-sato']);
    }
    expect(await handles(s, alice, `?q=${encodeURIComponent('一郎')}`)).toEqual(['suzuki']);
    expect(await handles(s, alice, `?q=${encodeURIComponent('@')}`)).toEqual([
      'k-sato',
      'sato-m',
      'suzuki',
    ]);
    expect(await handles(s, alice, '?q=nobody')).toEqual([]);
  });

  it('無効になった人と承認を待っている人は返さない', async () => {
    const s = setup();
    const alice = s.token('alice');
    s.users.insert({ handle: 'retired', disabled: true });
    s.users.insert({ handle: 'waiting', pending: true });
    s.users.insert({ handle: 'bob' });
    expect(await handles(s, alice)).toEqual(['bob']);
  });

  it('limit 人まで返す。省けば 10 人、21 人以上は頼めない', async () => {
    const s = setup();
    const alice = s.token('alice');
    for (let i = 10; i < 25; i++) s.users.insert({ handle: `u${i}` });
    expect(await handles(s, alice, '?limit=2')).toEqual(['u10', 'u11']);
    expect(await handles(s, alice)).toHaveLength(10);
    expect((await s.request('/users?limit=21', alice)).status).toBe(400);
    expect((await s.request('/users?limit=0', alice)).status).toBe(400);
  });

  it('ログインしていなければ 401、スコープのないトークンは 403', async () => {
    const s = setup();
    expect((await s.request('/users')).status).toBe(401);
    expect((await s.request('/users', s.token('bot', { scopes: [] }))).status).toBe(403);
  });
});

describe('GET /users の noteId', () => {
  it('そのノートを読めるかを付ける。自分が読めないノートなら 404', async () => {
    const s = setup();
    const alice = s.token('alice', { scopes: ['notes:read', 'notes:write'] });
    const carol = s.token('carol');
    s.users.insert({ handle: 'bob' });
    const id = await s.published(alice, { title: '人事', visibility: 'restricted' });
    const added = await s.fromScreen('alice', 'PUT', `/notes/${id}/readers/bob`, {
      publishedRevision: 1,
    });
    expect(added.status).toBe(200);
    const res = await s.request(`/users?noteId=${id}`, alice);
    const { users } = (await res.json()) as { users: { handle: string; canRead: boolean }[] };
    expect(users.map(({ handle, canRead }) => [handle, canRead])).toEqual([
      ['bob', true],
      ['carol', false],
    ]);
    expect((await s.request(`/users?noteId=${id}`, carol)).status).toBe(404);
  });
});

describe('POST /users/names', () => {
  it('ユーザー名の人のいまの名前を、無効になった人も含めて返す。いない人は返さない。トークンでは 403', async () => {
    const s = setup();
    const alice = s.token('alice');
    const bob = s.users.insert({ handle: 'bob', displayName: '鈴木', email: 'bob@example.com' });
    const gone = s.users.insert({ handle: 'gone', displayName: '森', disabled: true });
    const handles = ['bob', 'nobody', 'gone'];
    const res = await s.fromScreen('alice', 'POST', '/users/names', { handles });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      users: [
        { id: bob, handle: 'bob', displayName: '鈴木', disabled: false },
        { id: gone, handle: 'gone', displayName: '森', disabled: true },
      ],
    });
    expect((await s.request('/users/names', alice, { handles })).status).toBe(403);
  });
});

describe('POST /users/match', () => {
  it('並べた名前とメールアドレスに当たる人を、送った順に返す。見つかった人のメールアドレスは返さない', async () => {
    const s = setup();
    s.token('alice');
    const insert = (handle: string, displayName: string) =>
      s.users.insert({ handle, displayName, email: `${handle}@example.com` });
    const suzuki = insert('bob', '鈴木 ボブ');
    const sato = ['sato1', 'sato2'].map((handle) => insert(handle, '佐藤'));
    s.users.insert({ handle: 'retired', disabled: true });
    const entries = ['BOB@example.com', '鈴木ボブ', '佐藤', '高橋', 'alice', 'retired'];
    const res = await s.fromScreen('alice', 'POST', '/users/match', { entries });
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(text.replace('BOB@example.com', '')).not.toContain('example.com');
    const { matches } = JSON.parse(text) as {
      matches: { entry: string; kind: string; users: { id: string }[] }[];
    };
    expect(matches.map(({ entry, kind, users }) => [entry, kind, users.map((u) => u.id)])).toEqual([
      ['BOB@example.com', 'one', [suzuki]],
      ['鈴木ボブ', 'one', [suzuki]],
      ['佐藤', 'some', sato],
      ['高橋', 'none', []],
      ['alice', 'self', []],
      ['retired', 'none', []],
    ]);
  });

  it('無効になった人は、メールアドレスがすべて同じでも返さない', async () => {
    const s = setup();
    s.token('alice');
    s.users.insert({ handle: 'retired', email: 'retired@example.com', disabled: true });
    const entry = 'retired@example.com';
    const res = await s.fromScreen('alice', 'POST', '/users/match', { entries: [entry] });
    expect(await res.json()).toEqual({ matches: [{ entry, kind: 'none', users: [] }] });
  });

  it('1 件もない、51 件以上、空白だけのものが混ざれば 400。トークンでは 403', async () => {
    const s = setup();
    const alice = s.token('alice');
    for (const entries of [[], Array.from({ length: 51 }, () => 'bob'), ['bob', ' ']]) {
      expect((await s.fromScreen('alice', 'POST', '/users/match', { entries })).status).toBe(400);
    }
    expect((await s.request('/users/match', alice, { entries: ['bob'] })).status).toBe(403);
  });
});

describe('GET /me/recent-readers', () => {
  it('「指定した人だけ」に公開した自分のノートの、タイトルと読める人を返す。トークンでは 403', async () => {
    const s = setup();
    const alice = s.token('alice', { scopes: ['notes:read', 'notes:write'] });
    const bob = s.users.insert({ handle: 'bob', displayName: '鈴木' });
    const id = await s.published(alice, { title: '週次の会議', visibility: 'restricted' });
    const added = await s.fromScreen('alice', 'PUT', `/notes/${id}/readers/bob`, {
      publishedRevision: 1,
    });
    expect(added.status).toBe(200);
    const res = await s.fromScreen('alice', 'GET', '/me/recent-readers');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      groups: [
        {
          id,
          title: '週次の会議',
          readers: [{ id: bob, handle: 'bob', displayName: '鈴木', disabled: false }],
        },
      ],
    });
    expect((await s.request('/me/recent-readers', alice)).status).toBe(403);
  });
});

describe('GET /users/{handle}', () => {
  it('初期設定では他人のメールアドレスを返さない', async () => {
    const s = setup();
    const alice = s.token('alice', { scopes: ['notes:read'] });
    s.token('bob');
    const res = await s.request('/users/bob', alice);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id: expect.any(String),
      handle: 'bob',
      displayName: 'bob さん',
      disabled: false,
      email: null,
      introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
      pickedNotes: [],
    });
  });

  it('本人が書いた自己紹介を返す。無効になった人のものは返さない', async () => {
    const s = setup();
    const alice = s.token('alice', { scopes: ['notes:read'] });
    const introduction = { affiliation: '開発部', bio: 'DB の係', interests: ['ベクトル検索'] };
    for (const disabled of [false, true]) {
      const handle = disabled ? 'left' : 'here';
      const id = s.users.insert({ handle, disabled });
      await s.users.updateProfile(id, { introduction: { ...introduction, savedAt: now } });
      expect(await (await s.request(`/users/${handle}`, alice)).json()).toMatchObject({
        introduction: disabled ? null : { ...introduction, interestsUpdatedAt: now.toISOString() },
      });
    }
  });

  it('無効になった人も返し、disabled で知らせる。メールアドレスは返さない', async () => {
    const s = setup();
    const alice = s.token('alice');
    s.users.insert({ handle: 'carol', displayName: 'carol さん', disabled: true });
    expect(await (await s.request('/users/carol', alice)).json()).toMatchObject({
      handle: 'carol',
      disabled: true,
      email: null,
    });
  });

  it('いないユーザー名は 404。大文字と小文字は区別する', async () => {
    const s = setup();
    const alice = s.token('alice');
    const res = await s.request('/users/nobody', alice);
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ code: 'USER_NOT_FOUND' });
    expect((await s.request('/users/ALICE', alice)).status).toBe(404);
  });

  it('スコープのないトークンは 403', async () => {
    const s = setup();
    const res = await s.request('/users/alice', s.token('alice', { scopes: [] }));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('ログインしていなければ 401', async () => {
    const s = setup();
    s.token('alice');
    expect((await s.request('/users/alice')).status).toBe(401);
  });
});

describe('PUT /me/picked-notes', () => {
  it('別画面からの追加を残し、古い並びで入れ替えない', async () => {
    const s = setup(),
      owner = s.token('alice'),
      reader = s.token('bob');
    const a = await s.published(owner, { title: 'A' });
    const b = await s.published(owner, { title: 'B' });
    const c = await s.published(owner, { title: 'C' });
    expect((await s.pick('alice', [a])).status).toBe(200);
    expect((await s.pick('alice', [a, b], [a])).status).toBe(200);
    const added = await s.pick('alice', [a, c], [a]);
    expect(added.status).toBe(200);
    expect(await added.json()).toMatchObject({ pickedNotes: [{ id: a }, { id: b }, { id: c }] });
    expect((await s.pick('alice', [c, a], [a, b])).status).toBe(409);
    expect((await s.fromScreen('alice', 'PUT', '/me/picked-notes', { noteIds: [] })).status).toBe(
      400,
    );
    expect(await s.pickedOf('alice', reader)).toEqual([a, b, c]);
    expect((await s.pick('alice', [c, a], [a, b, c])).status).toBe(200);
    expect(await s.pickedOf('alice', reader)).toEqual([c, a]);
  });

  it('選んだ順に返し、人のページにも同じ順で出る。選び直すと置き換わる', async () => {
    const s = setup();
    const [alice, bob] = [s.token('alice'), s.token('bob')];
    const a = await s.published(alice, { title: 'あ' });
    const b = await s.published(alice, { title: 'い' });
    const res = await s.pick('alice', [b, a]);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ pickedNotes: [{ id: b, likeCount: 0 }, { id: a }] });
    expect(await s.pickedOf('alice', bob)).toEqual([b, a]);
    await s.pick('alice', [], [b, a]);
    expect(await s.pickedOf('alice', bob)).toEqual([]);
  });

  it('非公開のノートは本人にだけ返す', async () => {
    const s = setup();
    const [alice, bob] = [s.token('alice'), s.token('bob')];
    const id = await s.published(alice, { visibility: 'private' });
    expect((await s.pick('alice', [id])).status).toBe(200);
    expect(await s.pickedOf('alice', alice)).toEqual([id]);
    expect(await s.pickedOf('alice', bob)).toEqual([]);
  });

  it('選んだあとで無効になった人のものは返さない', async () => {
    const s = setup();
    const bob = s.token('bob');
    const noteId = await s.published(bob, {});
    // 無効にする API はないので、選んだあとの状態を直接書く
    for (const disabled of [false, true]) {
      const handle = disabled ? 'left' : 'here';
      const id = s.users.insert({ handle, disabled });
      await s.users.updateProfile(id, { pickedNoteIds: [noteId] });
      expect(await s.pickedOf(handle, bob)).toEqual(disabled ? [] : [noteId]);
    }
  });

  it('ほかの人のノートか、まだ公開していないノートが混ざれば 404 で、何も変えない', async () => {
    const s = setup();
    const [alice, bob] = [s.token('alice'), s.token('bob')];
    const own = await s.published(alice, {});
    const theirs = await s.published(bob, {});
    const draft = (await (await s.request('/notes', alice, {})).json()) as { id: string };
    expect((await s.pick('alice', [own])).status).toBe(200);
    for (const id of [theirs, draft.id, crypto.randomUUID()]) {
      expect((await s.pick('alice', [own, id], [own])).status).toBe(404);
    }
    expect(await s.pickedOf('alice', alice)).toEqual([own]);
  });

  it('4 つ以上と、同じノートの重なりは 400', async () => {
    const s = setup();
    const alice = s.token('alice');
    const id = await s.published(alice, {});
    const many = Array.from({ length: 4 }, () => crypto.randomUUID());
    expect((await s.pick('alice', many)).status).toBe(400);
    expect((await s.pick('alice', [id, id])).status).toBe(400);
  });

  it('トークンからは選べない', async () => {
    const s = setup();
    const authorization = s.token('alice');
    const res = await s.app.request('/api/v1/me/picked-notes', {
      method: 'PUT',
      headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ baseNoteIds: [], noteIds: [] }),
    });
    expect(res.status).toBe(403);
  });
});

describe('GET /users/{handle}/common-ground', () => {
  /** viewer から見た handle との接点 */
  const common = async (s: ReturnType<typeof setup>, handle: string, viewer: string) => {
    const res = await s.request(`/users/${handle}/common-ground`, viewer);
    expect(res.status).toBe(200);
    return ((await res.json()) as { items: { kind: string }[] }).items;
  };
  const interests = async (s: ReturnType<typeof setup>, handle: string, written: string[]) => {
    const id = (await s.users.findByHandle(handle))?.id ?? '';
    const introduction = { affiliation: '', bio: '', interests: written, savedAt: now };
    await s.users.updateProfile(id, { introduction });
  };

  it('同じ最近の興味を、表記の違いによらず見つける', async () => {
    const s = setup();
    const [alice] = [s.token('alice'), s.token('bob')];
    await interests(s, 'alice', ['pdf', '菓子']);
    await interests(s, 'bob', ['ＰＤＦ', '登山']);
    expect(await common(s, 'bob', alice)).toEqual([{ kind: 'interests', interests: ['ＰＤＦ'] }]);
  });

  it('2 人とも公開ノートに付けたタグを、どちらも多く書いている順に 3 つまで、それぞれのノートとともに返す', async () => {
    const s = setup();
    const [alice, bob] = [s.token('alice'), s.token('bob')];
    const mine = await s.published(alice, {
      title: 'a',
      tags: ['ア', 'イ', 'ウ', 'GitHub Copilot'],
    });
    await s.published(bob, { title: 'b', tags: ['ア', 'イ', 'ウ', 'github copilot', 'オ'] });
    await s.published(alice, { title: 'a2', tags: ['GitHub Copilot'] });
    const theirs = await s.published(bob, { title: 'b2', tags: ['github copilot'] });
    const items = await common(s, 'bob', alice);
    expect(items).toMatchObject([
      { kind: 'tag', tag: 'GitHub Copilot', theirs: { id: theirs, title: 'b2' } },
      { kind: 'tag', tag: 'ア', mine: { id: mine, title: 'a' } },
      { kind: 'tag', tag: 'イ' },
    ]);
    expect(items).toHaveLength(3);
  });

  it('非公開のノートは、自分のものも相手のものも使わない', async () => {
    const s = setup();
    const [alice, bob] = [s.token('alice'), s.token('bob')];
    await s.published(alice, { tags: ['人事', '設計'] });
    await s.published(bob, { tags: ['人事'], visibility: 'private' });
    await s.published(alice, { tags: ['評価'], visibility: 'private' });
    await s.published(bob, { tags: ['評価'] });
    expect(await common(s, 'bob', alice)).toEqual([]);
    expect(await common(s, 'alice', bob)).toEqual([]);
  });

  it('指定した人だけが読めるノートは、2 人とも読めても使わない（この画面を人に見せながら開くと、あることが伝わる）', async () => {
    const s = setup();
    const [alice, bob] = [s.token('alice'), s.token('bob')];
    const restricted = async (owner: string, author: string, reader: string) => {
      const id = await s.published(author, { tags: ['人事'], visibility: 'restricted' });
      const path = `/notes/${id}/readers/${reader}`;
      const added = await s.fromScreen(owner, 'PUT', path, { publishedRevision: 1 });
      expect(added.status).toBe(200);
      return id;
    };
    const mine = await s.published(alice, { tags: ['人事'] });
    const theirs = await restricted('bob', bob, 'alice');
    expect((await s.commentAs('alice', theirs)).status).toBe(201);
    expect(await common(s, 'bob', alice)).toEqual([]);
    await restricted('alice', alice, 'bob');
    await s.published(bob, { tags: ['人事'] });
    expect(await common(s, 'bob', alice)).toMatchObject([{ kind: 'tag', mine: { id: mine } }]);
  });

  it('タグの表記は、2 人の公開ノートのものから選ぶ（ほかのノートの表記を出すと、そのノートがあることが伝わる）', async () => {
    const s = setup();
    const [alice, bob, carol] = [s.token('alice'), s.token('bob'), s.token('carol')];
    for (let i = 0; i < 4; i += 1) await s.published(alice, { tags: ['hr'] });
    for (let i = 0; i < 3; i += 1) await s.published(alice, { tags: ['HR'] });
    await s.published(bob, { tags: ['hr'] });
    for (const visibility of ['private', 'restricted']) {
      await s.published(alice, { tags: ['HR'], visibility });
    }
    for (let i = 0; i < 2; i += 1) {
      const id = await s.published(carol, { tags: ['HR'], visibility: 'restricted' });
      const path = `/notes/${id}/readers/alice`;
      expect((await s.fromScreen('carol', 'PUT', path, { publishedRevision: 1 })).status).toBe(200);
    }
    expect(await common(s, 'bob', alice)).toMatchObject([{ kind: 'tag', tag: 'hr' }]);
    // 表記ごとの数は 2 人を合わせて比べる（1 人分では alice の hr が 4 件で最多、合わせると hr が 5 件、HR が 6 件）
    for (let i = 0; i < 3; i += 1) await s.published(bob, { tags: ['HR'] });
    expect(await common(s, 'bob', alice)).toMatchObject([{ kind: 'tag', tag: 'HR' }]);
  });

  it('コメントは向きを分けて返す。AI（トークン）のコメントは使わない', async () => {
    const s = setup();
    const [alice, bob] = [s.token('alice'), s.token('bob')];
    const theirs = await s.published(bob, { title: 'b' });
    await s.request(`/notes/${theirs}/comments`, alice, { body: 'AI から' });
    expect(await common(s, 'bob', alice)).toEqual([]);
    expect((await s.commentAs('alice', theirs)).status).toBe(201);
    const note = { id: theirs, title: 'b' };
    expect(await common(s, 'bob', alice)).toEqual([{ kind: 'comment', by: 'me', note }]);
    expect(await common(s, 'alice', bob)).toEqual([{ kind: 'comment', by: 'them', note }]);
  });

  it('コメント、リンク、最近の興味、タグの順に、コメントとリンクは相手からのものを先に返す', async () => {
    const s = setup();
    const [alice, bob] = [s.token('alice'), s.token('bob')];
    const mine = await s.published(alice, { title: 'a', tags: ['設計'] });
    const theirs = await s.published(bob, { title: 'b', tags: ['設計'] });
    const myLink = await s.published(alice, { title: 'a から', markdown: `[b](/notes/${theirs})` });
    const theirLink = await s.published(bob, { title: 'b から', markdown: `[a](/notes/${mine})` });
    await interests(s, 'alice', ['pdf']);
    await interests(s, 'bob', ['pdf']);
    await s.commentAs('alice', theirs);
    await s.commentAs('bob', mine);
    const [a, b] = [
      { id: mine, title: 'a' },
      { id: theirs, title: 'b' },
    ];
    expect(await common(s, 'bob', alice)).toEqual([
      { kind: 'comment', by: 'them', note: a },
      { kind: 'comment', by: 'me', note: b },
      { kind: 'link', by: 'them', from: { id: theirLink, title: 'b から' }, to: a },
      { kind: 'link', by: 'me', from: { id: myLink, title: 'a から' }, to: b },
      { kind: 'interests', interests: ['pdf'] },
      { kind: 'tag', tag: '設計', mine: a, theirs: b },
    ]);
  });

  it('自分と、無効になった人は空。いない人は 404', async () => {
    const s = setup();
    const alice = s.token('alice');
    await interests(s, 'alice', ['pdf']);
    s.users.insert({ handle: 'left', disabled: true });
    await interests(s, 'left', ['pdf']);
    expect(await common(s, 'alice', alice)).toEqual([]);
    expect(await common(s, 'left', alice)).toEqual([]);
    expect((await s.request('/users/nobody/common-ground', alice)).status).toBe(404);
  });
});
