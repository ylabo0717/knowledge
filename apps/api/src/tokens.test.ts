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
import { REVOKED_TOKEN_LISTED_DAYS, TOKEN_REQUESTS_PER_MINUTE } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { trashDraft } from './testing.js';

const now = new Date('2026-11-28T10:00:00+09:00');
const SESSION_COOKIE = '__Host-knowledge-session';

/** now から ms 進めた時刻 */
const after = (ms: number) => new Date(now.getTime() + ms);
const DAY_MS = 86_400_000;

/** メモリーに持つ依存で API を組み立てる。ログインのセッションは保存の口から直接作る */
function setup() {
  const users = new MemoryUserRepository();
  const sessions = new MemorySessionRepository(users);
  /** いまの時刻。期限切れや最終利用を確かめるテストが進める */
  const clock = { current: now, now: () => clock.current };
  const notes = new MemoryNoteRepository(users);
  const tokens = new MemoryApiTokenRepository(users);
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
    clock,
    webReaderSecret: 'web-reader-secret',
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

  /**
   * auth が Cookie（`__Host-knowledge-session=…`）ならそのまま、ほかは Authorization に付けて送る
   */
  const credential = (auth: string): Record<string, string> =>
    auth.startsWith(SESSION_COOKIE) ? { cookie: auth } : { authorization: auth };
  const trash = (id: string, auth: string) => trashDraft(app, id, credential(auth));
  const call = (method: string, path: string, auth?: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...(auth === undefined ? {} : credential(auth)),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });

  /** ユーザーを作ってログインのセッションを作り、Cookie ヘッダーの値を返す */
  const signIn = async (handle: string) => {
    const userId = users.insert({ handle });
    const secret = await sessions.create({
      userId,
      expiresAt: after(365 * DAY_MS),
      confirmedAt: after(0),
    });
    return `${SESSION_COOKIE}=${secret}`;
  };

  /** セッションでトークンを発行し、応答の本文を返す */
  const issue = async (
    cookie: string,
    body: unknown = { name: 'Claude Code', scopes: ['notes:read'], expiresInDays: 90 },
  ) => {
    const res = await call('POST', '/me/tokens', cookie, body);
    expect(res.status).toBe(201);
    return (await res.json()) as { id: string; secret: string; [key: string]: unknown };
  };

  const list = async (cookie: string) => {
    const res = await call('GET', '/me/tokens', cookie);
    expect(res.status).toBe(200);
    return ((await res.json()) as { tokens: { id: string; [key: string]: unknown }[] }).tokens;
  };

  return { app, notes, users, tokens, call, trash, signIn, issue, list, clock };
}

describe('API トークンの発行（POST /api/v1/me/tokens）', () => {
  it('ログインした人が発行すると、201 で秘密の値を一度だけ返し、一覧には秘密の値なしで出る', async () => {
    const { call, signIn, list } = setup();
    const alice = await signIn('alice');
    const res = await call('POST', '/me/tokens', alice, {
      name: '  Claude Code（自分の PC）  ',
      scopes: ['notes:write'],
      expiresInDays: 90,
    });
    expect(res.status).toBe(201);
    const issued = (await res.json()) as Record<string, unknown>;
    const token = {
      id: expect.any(String),
      name: 'Claude Code（自分の PC）',
      scopes: ['notes:write'],
      createdAt: now.toISOString(),
      lastUsedAt: null,
      expiresAt: after(90 * DAY_MS).toISOString(),
    };
    expect(issued).toEqual({ ...token, secret: expect.any(String) });
    expect(await list(alice)).toEqual([{ ...token, id: issued.id }]);
  });

  it('期限の日数が null なら期限なし。重なったスコープは 1 つにまとめる', async () => {
    const { signIn, issue } = setup();
    const issued = await issue(await signIn('alice'), {
      name: 'スクリプト',
      scopes: ['notes:read', 'notes:read'],
      expiresInDays: null,
    });
    expect(issued).toMatchObject({ scopes: ['notes:read'], expiresAt: null });
  });

  it('発行した秘密の値は Bearer で使え、スコープのとおりに読み書きできる', async () => {
    const { call, signIn, issue } = setup();
    const alice = await signIn('alice');
    const read = await issue(alice, { name: '読む', scopes: ['notes:read'], expiresInDays: 30 });
    const write = await issue(alice, { name: '書く', scopes: ['notes:write'], expiresInDays: 30 });
    expect((await call('GET', '/notes', `Bearer ${read.secret}`)).status).toBe(200);
    expect((await call('POST', '/notes', `Bearer ${read.secret}`, { title: 'x' })).status).toBe(
      403,
    );
    expect((await call('POST', '/notes', `Bearer ${write.secret}`, { title: 'x' })).status).toBe(
      201,
    );
    const me = await call('GET', '/me', `Bearer ${write.secret}`);
    expect(await me.json()).toMatchObject({ handle: 'alice' });
  });

  it('入力の形が正しくなければ 400 で、トークンを作らない', async () => {
    const { call, signIn, list } = setup();
    const alice = await signIn('alice');
    const valid = { name: 'Claude Code', scopes: ['notes:read'], expiresInDays: 90 };
    for (const body of [
      { ...valid, name: '' },
      { ...valid, name: '   ' },
      { ...valid, name: 'あ'.repeat(101) },
      { scopes: valid.scopes, expiresInDays: valid.expiresInDays },
      { ...valid, scopes: [] },
      { ...valid, scopes: ['admin'] },
      { ...valid, scopes: 'notes:read' },
      { name: valid.name, expiresInDays: valid.expiresInDays },
      { ...valid, expiresInDays: 0 },
      { ...valid, expiresInDays: 366 },
      { ...valid, expiresInDays: 1.5 },
      { ...valid, expiresInDays: '30' },
      { name: valid.name, scopes: valid.scopes },
    ]) {
      const res = await call('POST', '/me/tokens', alice, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    expect(await list(alice)).toEqual([]);
  });

  it('発行の途中でセッションが失効したら、401 で断る', async () => {
    const { call, signIn, users, tokens } = setup();
    const alice = await signIn('alice');
    const create = tokens.create.bind(tokens);
    // ログインを確かめたあと、トークンを書く直前に失効が入った順番にする
    tokens.create = (...args) => {
      users.sessions.clear();
      return create(...args);
    };
    const res = await call('POST', '/me/tokens', alice, {
      name: 'Claude Code',
      scopes: ['notes:read'],
      expiresInDays: 90,
    });
    expect(res.status).toBe(401);
    expect(await res.json()).toMatchObject({ code: 'UNAUTHORIZED' });
  });

  it('名前は 100 文字まで、期限は 1 日から 365 日まで受け付ける', async () => {
    const { signIn, issue } = setup();
    const alice = await signIn('alice');
    for (const [name, expiresInDays] of [
      ['あ'.repeat(100), 1],
      ['x', 365],
    ] as const) {
      const issued = await issue(alice, { name, scopes: ['notes:read'], expiresInDays });
      expect(issued).toMatchObject({
        name,
        expiresAt: after(expiresInDays * DAY_MS).toISOString(),
      });
    }
  });
});

describe('API トークンの一覧（GET /api/v1/me/tokens）', () => {
  it('自分の失効していないトークンだけを、作った日時の新しい順に返す', async () => {
    const { call, signIn, issue, list, clock } = setup();
    const alice = await signIn('alice');
    const bob = await signIn('bob');
    const first = await issue(alice);
    clock.current = after(1000);
    const second = await issue(alice);
    clock.current = after(2000);
    const revoked = await issue(alice);
    expect((await call('DELETE', `/me/tokens/${revoked.id}`, alice)).status).toBe(204);
    await issue(bob);
    expect((await list(alice)).map((t) => t.id)).toEqual([second.id, first.id]);
  });

  it('期限の切れたトークンも、確かめて失効させられるよう一覧に出す', async () => {
    const { call, signIn, issue, list, clock } = setup();
    const alice = await signIn('alice');
    const issued = await issue(alice, { name: '短い', scopes: ['notes:read'], expiresInDays: 30 });
    clock.current = after(30 * DAY_MS);
    expect((await call('GET', '/notes', `Bearer ${issued.secret}`)).status).toBe(401);
    expect((await list(alice)).map((t) => t.id)).toEqual([issued.id]);
    expect((await call('DELETE', `/me/tokens/${issued.id}`, alice)).status).toBe(204);
    expect(await list(alice)).toEqual([]);
  });

  it('使ったトークンの最終利用を返す。前の記録から 1 分たつまでは書き直さない', async () => {
    const { call, signIn, issue, list, clock } = setup();
    const alice = await signIn('alice');
    const { secret } = await issue(alice);
    const use = async (at: Date) => {
      clock.current = at;
      expect((await call('GET', '/notes', `Bearer ${secret}`)).status).toBe(200);
    };
    const lastUsedAt = async () => (await list(alice))[0]?.lastUsedAt;

    expect(await lastUsedAt()).toBeNull();
    await use(after(5_000));
    expect(await lastUsedAt()).toBe(after(5_000).toISOString());
    await use(after(64_999));
    expect(await lastUsedAt()).toBe(after(5_000).toISOString());
    await use(after(65_000));
    expect(await lastUsedAt()).toBe(after(65_000).toISOString());
  });
});

describe('API トークンの失効（DELETE /api/v1/me/tokens/{tokenId}）', () => {
  it('失効させると 204 で一覧から消え、その秘密の値は 401 になる。もう一度失効させても 204', async () => {
    const { call, signIn, issue, list } = setup();
    const alice = await signIn('alice');
    const gone = await issue(alice);
    const kept = await issue(alice);
    const res = await call('DELETE', `/me/tokens/${gone.id}`, alice);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect((await call('GET', '/notes', `Bearer ${gone.secret}`)).status).toBe(401);
    expect((await call('GET', '/notes', `Bearer ${kept.secret}`)).status).toBe(200);
    expect((await list(alice)).map((t) => t.id)).toEqual([kept.id]);
    expect((await call('DELETE', `/me/tokens/${gone.id}`, alice)).status).toBe(204);
  });

  it('ほかの人のトークンと、ないトークンは 404 TOKEN_NOT_FOUND で、ほかの人のトークンは使えるまま', async () => {
    const { call, signIn, issue, list } = setup();
    const alice = await signIn('alice');
    const bob = await signIn('bob');
    const bobs = await issue(bob);
    for (const tokenId of [bobs.id, crypto.randomUUID(), 'not-a-uuid']) {
      const res = await call('DELETE', `/me/tokens/${tokenId}`, alice);
      expect(res.status).toBe(404);
      expect(res.headers.get('content-type')).toBe('application/problem+json');
      expect(await res.json()).toMatchObject({ status: 404, code: 'TOKEN_NOT_FOUND' });
    }
    expect((await call('GET', '/notes', `Bearer ${bobs.secret}`)).status).toBe(200);
    expect((await list(bob)).map((t) => t.id)).toEqual([bobs.id]);
  });
});

describe('API トークンの管理の認証', () => {
  it('ログインしていなければ、一覧・発行・失効のどれも 401', async () => {
    const { call, signIn, issue } = setup();
    const { id } = await issue(await signIn('alice'));
    for (const res of [
      await call('GET', '/me/tokens'),
      await call('POST', '/me/tokens', undefined, {
        name: 'x',
        scopes: ['notes:read'],
        expiresInDays: 30,
      }),
      await call('DELETE', `/me/tokens/${id}`),
    ]) {
      expect(res.status).toBe(401);
      expect(await res.json()).toMatchObject({ code: 'UNAUTHORIZED' });
    }
  });

  it('Bearer トークンで来た要求は、書き込みのトークンでも一覧・発行・失効のどれも 403 で、何も変えない', async () => {
    const { call, signIn, issue, list } = setup();
    const alice = await signIn('alice');
    const token = await issue(alice, { name: '書く', scopes: ['notes:write'], expiresInDays: 30 });
    const bearer = `Bearer ${token.secret}`;
    for (const res of [
      await call('GET', '/me/tokens', bearer),
      await call('POST', '/me/tokens', bearer, {
        name: '増やす',
        scopes: ['notes:write'],
        expiresInDays: null,
      }),
      await call('DELETE', `/me/tokens/${token.id}`, bearer),
    ]) {
      expect(res.status).toBe(403);
      expect(await res.json()).toMatchObject({ code: 'FORBIDDEN' });
    }
    expect((await list(alice)).map((t) => t.id)).toEqual([token.id]);
    expect((await call('GET', '/notes', bearer)).status).toBe(200);
  });
});

describe('トークンの書き込みをまとめて戻す（/api/v1/me/tokens/{tokenId}/writes・revert）', () => {
  /** alice のログインと、書き込みのトークン 2 つ */
  async function scene() {
    const s = setup();
    const alice = await s.signIn('alice');
    const body = { name: 'Claude Code', scopes: ['notes:write'], expiresInDays: 90 };
    const agent = await s.issue(alice, body);
    const another = await s.issue(alice, { ...body, name: '別のトークン' });

    const json = async (method: string, path: string, auth: string, sent?: unknown) => {
      const res = await s.call(method, path, auth, sent);
      expect(res.status, `${method} ${path}`).toBeLessThan(300);
      return res.json();
    };
    const create = async (auth: string, title: string, text: string): Promise<string> =>
      (await json('POST', '/notes', auth, { title, markdown: text })).id;
    const draft = (id: string) => json('GET', `/notes/${id}/draft`, alice);
    const write = async (auth: string, id: string, changes: Record<string, unknown>) => {
      const { version } = await draft(id);
      const res = await s.app.request(`/api/v1/notes/${id}`, {
        method: 'PATCH',
        headers: {
          ...(auth === alice ? { cookie: auth } : { authorization: auth }),
          'content-type': 'application/json',
          'if-match': String(version),
        },
        body: JSON.stringify(changes),
      });
      expect(res.status).toBe(200);
    };
    const publish = async (id: string) => {
      const { version, visibility, publishedRevision } = await draft(id);
      const res = await s.app.request(`/api/v1/notes/${id}/publish`, {
        method: 'POST',
        headers: { cookie: alice, 'content-type': 'application/json', 'if-match': String(version) },
        body: JSON.stringify({ visibility, publishedRevision }),
      });
      expect(res.status).toBe(200);
    };
    const later = (ms = 60_000) => {
      s.clock.current = new Date(s.clock.current.getTime() + ms);
    };
    const writes = async (since?: Date, tokenId = agent.id) =>
      (
        await json(
          'GET',
          `/me/tokens/${tokenId}/writes${since ? `?since=${encodeURIComponent(since.toISOString())}` : ''}`,
          alice,
        )
      ).notes as { id: string; title: string; action: string; published: boolean }[];
    const revert = async (
      since: Date | null = null,
      tokenId = agent.id,
      selected?: { id: string; revision: number }[],
    ) =>
      (
        await json('POST', `/me/tokens/${tokenId}/revert`, alice, {
          since: since?.toISOString() ?? null,
          selected,
        })
      ).notes as { id: string; title: string; action: string; published: boolean }[];
    return {
      ...s,
      alice,
      agent,
      ai: `Bearer ${agent.secret}`,
      anotherAi: `Bearer ${another.secret}`,
      create,
      draft,
      write,
      publish,
      later,
      writes,
      revert,
    };
  }

  it('無題の下書きも、取り消し前とゴミ箱で、ほかの一覧と同じ番号と、同じ仮見出しと書き出しを返す', async () => {
    const s = await scene();
    const id = await s.create(s.ai, '', '# 西日本週報\n佐賀');
    const listed = await (await s.call('GET', '/notes', s.alice)).json();
    const { number } = listed.notes[0];
    const preview = { id, number, provisionalTitle: '西日本週報', opening: '佐賀' };
    expect(await s.writes()).toMatchObject([preview]);
    expect(await s.revert()).toMatchObject([{ id, number }]);
    const trash = await s.call('GET', '/trash', s.alice);
    expect(await trash.json()).toMatchObject({ notes: [preview] });
  });

  it('同時刻の同名の下書きから選んだ版だけを戻す。別トークンと確認後に変わった版は残す', async () => {
    const s = await scene();
    const fukuoka = await s.create(s.ai, '西日本週報', '福岡');
    const saga = await s.create(s.ai, '西日本週報', '佐賀');
    const other = await s.create(s.anotherAi, '西日本週報', '長崎');
    const undo = (ids: string[]) =>
      s.revert(
        null,
        s.agent.id,
        ids.map((id) => ({ id, revision: 1 })),
      );
    expect(await s.writes()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: fukuoka, opening: '福岡', revision: 1 }),
        expect.objectContaining({ id: saga, opening: '佐賀', revision: 1 }),
      ]),
    );
    expect(await undo([])).toEqual([]);
    expect(await undo([saga, other])).toMatchObject([{ id: saga, action: 'trash' }]);
    expect(await s.draft(fukuoka)).toMatchObject({ markdown: '福岡' });
    expect(await s.draft(other)).toMatchObject({ markdown: '長崎' });
    await s.write(s.ai, fukuoka, { markdown: '福岡の訂正' });
    expect(await undo([fukuoka])).toMatchObject([{ action: 'keep' }]);
    expect(await s.draft(fukuoka)).toMatchObject({ markdown: '福岡の訂正' });
    const trash = await s.call('GET', '/trash', s.alice);
    expect(await trash.json()).toMatchObject({ notes: [{ id: saga, opening: '佐賀' }] });
  });

  it('共同編集者としてほかの人のノートに書いた分も戻せる。外されたら、一覧にも出ず戻せない', async () => {
    const s = await scene();
    const bob = await s.signIn('bob');
    const made = await s.call('POST', '/notes', bob, { title: '手順', markdown: 'bob の本文' });
    const { id } = await made.json();
    const visibility = { visibility: 'public', publishedRevision: null };
    expect((await s.call('PUT', `/notes/${id}/visibility`, bob, visibility)).status).toBe(200);
    expect((await s.call('PUT', `/notes/${id}/co-editors/alice`, bob, {})).status).toBe(200);
    // 作った直後は bob が編集中なので、引き継いでから書く
    expect(
      (await s.call('POST', `/notes/${id}/takeover`, s.alice, { sessionGeneration: 0 })).status,
    ).toBe(200);
    await s.write(s.ai, id, { markdown: 'AI の本文' });

    const plan = { id, title: '手順', action: 'restore', published: false };
    expect(await s.writes()).toMatchObject([plan]);
    expect((await s.call('DELETE', `/notes/${id}/co-editors/alice`, bob)).status).toBe(200);
    expect(await s.writes()).toEqual([]);
    expect(await s.revert()).toEqual([]);
    expect((await s.call('PUT', `/notes/${id}/co-editors/alice`, bob, {})).status).toBe(200);
    expect(await s.revert()).toMatchObject([plan]);
    expect(await s.draft(id)).toMatchObject({ markdown: 'bob の本文' });
  });

  it('AI が続けて書いた分を、書く前の題・タグ・本文に戻し、AI が作ったノートはゴミ箱に移す。何をするかは先に読める', async () => {
    const s = await scene();
    const mine = await s.create(s.alice, '手順', '人の本文');
    await s.write(s.alice, mine, { tags: ['運用'] });
    s.later();
    await s.write(s.ai, mine, { title: '書き換えた題', tags: ['AI'], markdown: 'AI の本文 1' });
    s.later();
    await s.write(s.ai, mine, { markdown: 'AI の本文 2' });
    s.later();
    const made = await s.create(s.ai, 'AI のノート', 'AI が作った本文');

    const planned = [
      { id: made, title: 'AI のノート', action: 'trash', published: false },
      { id: mine, title: '書き換えた題', action: 'restore', published: false },
    ];
    expect(await s.writes()).toMatchObject(planned);
    expect(await s.draft(mine)).toMatchObject({ markdown: 'AI の本文 2' });

    expect(await s.revert()).toMatchObject([planned[0], { ...planned[1], title: '手順' }]);
    expect(await s.draft(mine)).toMatchObject({
      title: '手順',
      tags: ['運用'],
      markdown: '人の本文',
    });
    expect((await s.call('GET', `/notes/${made}/draft`, s.alice)).status).toBe(404);
    expect(
      (await s.call('POST', `/notes/${made}/restore`, s.alice, { trashGeneration: 1 })).status,
    ).toBe(200);
  });

  it('戻した内容は新しい人の版になり、AI の版も履歴に残る。もう一度戻しても何も起きない', async () => {
    const s = await scene();
    const id = await s.create(s.alice, '手順', '人の本文');
    await s.write(s.ai, id, { markdown: 'AI の本文' });
    await s.revert();
    const history = async () =>
      (await (await s.call('GET', `/notes/${id}/revisions`, s.alice)).json()).revisions.map(
        (r: { authorType: string; trigger: string }) => `${r.authorType} ${r.trigger}`,
      );
    const reverted = ['human restore', 'agent agent', 'human interrupted'];
    expect(await history()).toEqual(reverted);
    expect(await s.writes()).toEqual([]);
    expect(await s.revert()).toEqual([]);
    expect(await history()).toEqual(reverted);
  });

  it('戻したノートに、ほかのトークンが書いたものが残っているときだけ、AI の編集が残っていると返す', async () => {
    const s = await scene();
    const untouched = await s.create(s.alice, '', '');
    await s.write(s.ai, untouched, { markdown: 'AI の本文' });
    const mixed = await s.create(s.alice, '手順', '人の本文');
    await s.write(s.anotherAi, mixed, { markdown: '別の AI の本文' });
    await s.write(s.ai, mixed, { markdown: 'AI の本文' });
    await s.revert();
    expect(await s.draft(untouched)).toMatchObject({
      markdown: '',
      hasUnpublishedAgentEdits: false,
    });
    expect(await s.draft(mixed)).toMatchObject({
      markdown: '別の AI の本文',
      hasUnpublishedAgentEdits: true,
    });
  });

  it('戻したあとに同じトークンがまた書いたら、その分も戻せる', async () => {
    const s = await scene();
    const id = await s.create(s.alice, '手順', '人の本文');
    await s.write(s.ai, id, { markdown: 'AI の本文' });
    await s.revert();
    await s.write(s.ai, id, { markdown: 'また書いた' });
    expect(await s.revert()).toMatchObject([{ id, action: 'restore' }]);
    expect(await s.draft(id)).toMatchObject({ markdown: '人の本文' });
  });

  it('AI が自分で書く前の内容に戻していたノートは、戻すものがないので対象にしない', async () => {
    const s = await scene();
    const id = await s.create(s.alice, '手順', '人の本文');
    await s.write(s.ai, id, { title: '別の題' });
    await s.write(s.ai, id, { title: '手順' });
    const empty = await s.create(s.alice, '', '');
    await s.write(s.ai, empty, { markdown: 'AI の本文' });
    await s.write(s.ai, empty, { markdown: '' });
    expect(await s.writes()).toEqual([]);
    expect(await s.revert()).toEqual([]);
  });

  it('AI が最後に書いたあとに、本人かほかのトークンが書いたノートは変えずに keep とする', async () => {
    const s = await scene();
    const editing = await s.create(s.alice, '人が編集中', '人の本文');
    await s.write(s.ai, editing, { markdown: 'AI の本文' });
    await s.write(s.alice, editing, { markdown: 'AI の本文に人が足した' });
    s.later();
    const byAnother = await s.create(s.alice, 'ほかの AI', '人の本文');
    await s.write(s.ai, byAnother, { markdown: 'AI の本文' });
    await s.write(s.anotherAi, byAnother, { markdown: '別の AI の本文' });

    const kept = [
      { id: byAnother, title: 'ほかの AI', action: 'keep', published: false },
      { id: editing, title: '人が編集中', action: 'keep', published: false },
    ];
    expect(await s.writes()).toMatchObject(kept);
    expect(await s.revert()).toMatchObject(kept);
    expect(await s.draft(editing)).toMatchObject({ markdown: 'AI の本文に人が足した' });
    expect(await s.draft(byAnother)).toMatchObject({ markdown: '別の AI の本文' });
  });

  it('戻すノートを選んだあとに書き込みがあれば、上書きもゴミ箱への移動もせずに keep とする', async () => {
    const s = await scene();
    const mine = await s.create(s.alice, '手順', '人の本文');
    await s.write(s.ai, mine, { markdown: 'AI の本文' });
    s.later();
    const made = await s.create(s.ai, 'AI のノート', 'AI が作った本文');
    const list = s.notes.listTokenWrites.bind(s.notes);
    s.notes.listTokenWrites = async (...args) => {
      const listed = await list(...args);
      await s.write(s.alice, mine, { markdown: '人が直した' });
      await s.write(s.anotherAi, made, { markdown: '別の AI が直した' });
      return listed;
    };
    expect(await s.revert()).toMatchObject([
      { id: made, action: 'keep' },
      { id: mine, action: 'keep' },
    ]);
    expect(await s.draft(mine)).toMatchObject({ markdown: '人が直した' });
    expect(await s.draft(made)).toMatchObject({ markdown: '別の AI が直した' });
  });

  it('since を付けると、その時刻以降に書いた分だけを戻す（それより前にこのトークンが書いた内容は残す）', async () => {
    const s = await scene();
    const old = await s.create(s.ai, '前から', '前の本文');
    const untouched = await s.create(s.ai, '前だけ', '前の本文');
    s.later();
    const since = s.clock.current;
    await s.write(s.ai, old, { markdown: 'あとの本文' });
    expect(await s.writes(since)).toMatchObject([{ id: old, action: 'restore' }]);
    expect(await s.revert(since)).toMatchObject([{ id: old, action: 'restore' }]);
    expect(await s.draft(old)).toMatchObject({ markdown: '前の本文' });
    expect(await s.draft(untouched)).toMatchObject({ markdown: '前の本文' });
  });

  it('公開中の版は変えず、AI の書いた版が公開中なら published で知らせる', async () => {
    const s = await scene();
    const id = await s.create(s.alice, '手順', '人の本文');
    await s.publish(id);
    await s.write(s.ai, id, { markdown: 'AI の本文' });
    expect(await s.writes()).toMatchObject([{ id, action: 'restore', published: false }]);
    await s.publish(id);
    expect(await s.revert()).toMatchObject([{ id, action: 'restore', published: true }]);
    expect(
      await (await s.call('GET', `/notes/${id}?format=markdown`, s.alice)).json(),
    ).toMatchObject({ markdown: 'AI の本文' });
    expect(await s.draft(id)).toMatchObject({ markdown: '人の本文', hasUnpublishedChanges: true });
  });

  it('下書きがもう戻っていても、AI が書いた内容が公開中なら republish と知らせ、公開し直せば対象から外す', async () => {
    const s = await scene();
    const id = await s.create(s.alice, '手順', '人の本文');
    await s.publish(id);
    await s.write(s.ai, id, { markdown: '公開された AI の本文' });
    await s.publish(id);
    await s.write(s.ai, id, { markdown: '人の本文' });
    const left = [{ id, title: '手順', action: 'republish', published: true }];
    expect(await s.writes()).toMatchObject(left);
    expect(await s.revert()).toMatchObject(left);
    await s.publish(id);
    expect(await s.writes()).toEqual([]);
  });

  it('AI の版が公開中でも、内容が書く前と同じなら published は false', async () => {
    const s = await scene();
    const id = await s.create(s.alice, '手順', '人の本文');
    await s.write(s.ai, id, { title: '別の題' });
    await s.write(s.ai, id, { title: '手順' });
    await s.publish(id);
    await s.write(s.ai, id, { markdown: 'AI の本文' });
    expect(await s.writes()).toMatchObject([{ id, action: 'restore', published: false }]);
  });

  it('本人が空のまま作ったノートに AI が書いていれば、ゴミ箱に移さず空に戻す', async () => {
    const s = await scene();
    const id = await s.create(s.alice, '', '');
    await s.write(s.ai, id, { title: 'AI の題', markdown: 'AI の本文' });
    expect(await s.revert()).toMatchObject([{ id, action: 'restore' }]);
    expect(await s.draft(id)).toMatchObject({ title: '', markdown: '' });
  });

  it('ゴミ箱に移したノートは含めない', async () => {
    const s = await scene();
    const id = await s.create(s.ai, 'AI のノート', '本文');
    expect((await s.trash(id, s.alice)).status).toBe(204);
    expect(await s.writes()).toEqual([]);
  });

  it('失効したトークンの書き込みも戻せる。一覧の revoked に、失効して REVOKED_TOKEN_LISTED_DAYS 日以内のものを新しい順に返す', async () => {
    const s = await scene();
    await s.create(s.ai, 'AI のノート', '本文');
    expect((await s.call('DELETE', `/me/tokens/${s.agent.id}`, s.alice)).status).toBe(204);
    const revokedAt = s.clock.current;
    const revoked = async () =>
      (await (await s.call('GET', '/me/tokens', s.alice)).json()).revoked as unknown[];
    expect(await revoked()).toEqual([
      {
        id: s.agent.id,
        name: 'Claude Code',
        scopes: ['notes:write'],
        createdAt: now.toISOString(),
        lastUsedAt: now.toISOString(),
        expiresAt: after(90 * DAY_MS).toISOString(),
        revokedAt: revokedAt.toISOString(),
      },
    ]);
    expect(await s.revert()).toMatchObject([{ action: 'trash' }]);
    s.later(REVOKED_TOKEN_LISTED_DAYS * DAY_MS);
    expect(await revoked()).toHaveLength(1);
    s.later(1);
    expect(await revoked()).toEqual([]);
  });

  it('since が 1970 年より前なら 400 で、何も戻さない', async () => {
    const s = await scene();
    const id = await s.create(s.ai, 'AI のノート', '本文');
    const since = '0000-01-01T00:00:00Z';
    const path = `/me/tokens/${s.agent.id}`;
    expect((await s.call('GET', `${path}/writes?since=${since}`, s.alice)).status).toBe(400);
    expect((await s.call('POST', `${path}/revert`, s.alice, { since })).status).toBe(400);
    expect(await s.draft(id)).toMatchObject({ markdown: '本文' });
  });

  it('ほかの人のトークンとないトークンは 404、トークンからは 403、ログインしていなければ 401 で、何も戻さない', async () => {
    const s = await scene();
    const id = await s.create(s.ai, 'AI のノート', '本文');
    const bob = await s.signIn('bob');
    const status = async (tokenId: string, auth?: string) => [
      (await s.call('GET', `/me/tokens/${tokenId}/writes`, auth)).status,
      (await s.call('POST', `/me/tokens/${tokenId}/revert`, auth, { since: null })).status,
    ];
    expect(await status(s.agent.id, bob)).toEqual([404, 404]);
    expect(await status(crypto.randomUUID(), s.alice)).toEqual([404, 404]);
    expect(await status('not-a-uuid', s.alice)).toEqual([404, 404]);
    expect(await status(s.agent.id, s.ai)).toEqual([403, 403]);
    expect(await status(s.agent.id)).toEqual([401, 401]);
    expect(await s.draft(id)).toMatchObject({ markdown: '本文' });
  });

  it('戻す期間を省いた要求と、時刻でない since は 400（すべて戻すなら null を明示する）', async () => {
    const s = await scene();
    const path = `/me/tokens/${s.agent.id}/revert`;
    expect((await s.call('POST', path, s.alice, {})).status).toBe(400);
    expect((await s.call('POST', path, s.alice, { since: '昨日' })).status).toBe(400);
  });
});

describe('トークンごとの回数の上限', () => {
  const issueTwo = async () => {
    const world = setup();
    const alice = await world.signIn('alice');
    const first = `Bearer ${(await world.issue(alice)).secret}`;
    const second = `Bearer ${(await world.issue(alice)).secret}`;
    /** auth の要求を times 回送り、最後の応答を返す */
    const repeat = async (auth: string, times: number) => {
      let res = await world.call('GET', '/me', auth);
      for (let sent = 1; sent < times; sent++) res = await world.call('GET', '/me', auth);
      return res;
    };
    return { ...world, alice, first, second, repeat };
  };

  it('1 分の上限を超えると 429 で断り、Retry-After に待つ秒数を返す。次の 1 分からまた使える', async () => {
    const { call, first, repeat, clock } = await issueTwo();
    expect((await repeat(first, TOKEN_REQUESTS_PER_MINUTE)).status).toBe(200);
    const refused = await call('GET', '/me', first);
    expect(refused.status).toBe(429);
    expect(refused.headers.get('content-type')).toBe('application/problem+json');
    expect(await refused.json()).toMatchObject({ code: 'TOO_MANY_REQUESTS' });
    const seconds = Number(refused.headers.get('retry-after'));
    expect(seconds).toBeGreaterThan(0);
    expect(seconds).toBeLessThanOrEqual(60);

    clock.current = new Date(clock.current.getTime() + seconds * 1000);
    expect((await call('GET', '/me', first)).status).toBe(200);
  });

  it('上限はトークンごとに数え、同じ人の画面とほかのトークンは止めない', async () => {
    const { call, alice, first, second, repeat } = await issueTwo();
    expect((await repeat(first, TOKEN_REQUESTS_PER_MINUTE + 1)).status).toBe(429);
    expect((await call('GET', '/me', second)).status).toBe(200);
    expect((await repeat(alice, TOKEN_REQUESTS_PER_MINUTE + 1)).status).toBe(200);
  });

  it('REST と MCP と添付のファイルを合わせて数える', async () => {
    const { app, first, repeat } = await issueTwo();
    await repeat(first, TOKEN_REQUESTS_PER_MINUTE);
    const headers = { authorization: first };
    expect((await app.request('/mcp', { method: 'POST', headers })).status).toBe(429);
    expect((await app.request(`/files/${crypto.randomUUID()}/a.png`, { headers })).status).toBe(
      429,
    );
    const framed = { ...headers, 'sec-fetch-dest': 'iframe' };
    expect((await app.request(`/html/${crypto.randomUUID()}`, { headers: framed })).status).toBe(
      429,
    );
  });

  it('投稿された HTML の表示は、1 回を 1 つと数える', async () => {
    const { app, call, first, repeat } = await issueTwo();
    await repeat(first, TOKEN_REQUESTS_PER_MINUTE - 2);
    const headers = { authorization: first, 'sec-fetch-dest': 'iframe' };
    expect((await app.request(`/html/${crypto.randomUUID()}`, { headers })).status).toBe(404);
    expect((await call('GET', '/me', first)).status).toBe(200);
    expect((await call('GET', '/me', first)).status).toBe(429);
  });

  it('アップロード用の一時 URL への要求も、URL ごとに数える', async () => {
    const { call } = setup();
    const send = (secret: string) => call('POST', `/attachments/uploads/${secret}`);
    for (let sent = 0; sent < TOKEN_REQUESTS_PER_MINUTE; sent++) await send('a');
    expect((await send('a')).status).toBe(429);
    // 末尾の / を足しても、同じ URL として数える
    expect((await send('a/')).status).toBe(429);
    expect((await send('b')).status).toBe(404);
  });

  it('画面サーバーの要求は、読む人みんなの分なので数えない', async () => {
    const { repeat } = await issueTwo();
    // 画面サーバーの秘密の値では /me を読めない（401）。上限の 429 にはならない
    expect((await repeat('Bearer web-reader-secret', TOKEN_REQUESTS_PER_MINUTE + 1)).status).toBe(
      401,
    );
  });
});
