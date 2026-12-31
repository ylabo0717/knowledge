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
  MemoryLoginAttemptRepository,
  MemoryLoginCodeRepository,
  MemoryMailer,
  MemoryManualRepository,
  MemoryNoteRepository,
  MemoryNoteViewRepository,
  MemoryNotificationRepository,
  MemoryObjectStorage,
  MemoryOperationRequestRepository,
  MemorySearchIndex,
  MemorySessionRepository,
  MemorySettingGroupRepository,
  MemorySiteSettingsRepository,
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
  OPERATION_REQUEST_INPUT_MAX_KIB,
  OPERATION_REQUESTS_PER_TOKEN,
  requestableOperation,
} from '@knowledge/contract';
import type { UserRole } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { trashDraft } from './testing.js';

const now = new Date('2026-12-31T10:00:00+09:00');
const SESSION_COOKIE = '__Host-knowledge-session';

/** now から ms 進めた時刻 */
const after = (ms: number) => new Date(now.getTime() + ms);
const DAY_MS = 86_400_000;

/** メモリーに持つ依存で API を組み立てる */
function setup() {
  const users = new MemoryUserRepository();
  const sessions = new MemorySessionRepository(users);
  /** いまの時刻。期限切れや最終利用を確かめるテストが進める */
  const clock = { current: now, now: () => clock.current };
  const notes = new MemoryNoteRepository(users);
  const tokens = new MemoryApiTokenRepository(users);
  const operationRequests = new MemoryOperationRequestRepository(tokens);
  const app = createApp({
    notes,
    attachments: new MemoryAttachmentRepository(),
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search: new MemorySearchIndex(users),
    outbox: new MemoryEventOutbox([]),
    jobs: { lastCompletedAt: async () => null },
    feed: new MemoryFeedRepository(),
    likes: new MemoryLikeRepository(),
    bookmarks: new MemoryBookmarkRepository(),
    books: new MemoryBookRepository(users),
    manual: new MemoryManualRepository(),
    follows: new MemoryFollowRepository(users),
    comments: new MemoryCommentRepository(users),
    notifications: new MemoryNotificationRepository(),
    views: new MemoryNoteViewRepository(),
    usage: new MemoryUsageEventRepository(),
    usageStats: new MemoryUsageStatsRepository(),
    tokens,
    operationRequests,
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

  const call = (method: string, path: string, auth: string, body?: unknown, version?: number) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...(auth.startsWith(SESSION_COOKIE) ? { cookie: auth } : { authorization: auth }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(version === undefined ? {} : { 'if-match': `"${version}"` }),
        'sec-fetch-site': 'same-origin',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  const ok = async (sent: Response | Promise<Response>) => {
    const res = await sent;
    if (res.status >= 300) throw new Error(`${res.status} ${await res.text()}`);
    return res.status === 204 ? null : res.json();
  };
  const refused = async (sent: Response | Promise<Response>) => {
    const res = await sent;
    return [res.status, ((await res.json()) as { code: string }).code];
  };
  const signIn = async (userId: string, confirmedAt: Date | null = clock.now()) => {
    const secret = await sessions.create({ userId, expiresAt: after(DAY_MS), confirmedAt });
    return `${SESSION_COOKIE}=${secret}`;
  };
  /** 画面にログインしていて、書き込めるトークン（名前は「エージェント」）で AI をつないでいる人 */
  const user = async (handle: string, role: UserRole = 'member') => {
    const userId = users.insert({ handle, role });
    const secret = `secret-${handle}`;
    const scopes = ['notes:write'];
    const token = {
      secret,
      userId,
      scopes,
      expiresAt: null,
      revokedAt: null,
      name: 'エージェント',
    };
    const tokenId = tokens.insert(token);
    return { userId, cookie: await signIn(userId), ai: `Bearer ${secret}`, tokenId };
  };
  const ask = (auth: string, operation: string, input?: unknown) =>
    call('POST', '/operation-requests', auth, { operation, input });
  const review = (cookie: string, id: string) =>
    ok(call('GET', `/operation-requests/${id}/review`, cookie));
  /** 対象を確かめてから実行する */
  const approve = async (cookie: string, id: string, seen?: string) =>
    call('POST', `/operation-requests/${id}/approve`, cookie, {
      seen: seen ?? (await review(cookie, id)).seen ?? '',
    });
  const read = (auth: string, id: string) => ok(call('GET', `/operation-requests/${id}`, auth));
  return {
    app,
    users,
    tokens,
    operationRequests,
    clock,
    call,
    ok,
    refused,
    signIn,
    user,
    ask,
    review,
    approve,
    read,
  };
}

type Setup = ReturnType<typeof setup>;
type Person = Awaited<ReturnType<Setup['user']>>;

/** alice のノートを作り、下書きを返す */
const createNote = (s: Setup, { ai }: Person, title: string) =>
  s.ok(s.call('POST', '/notes', ai, { title, markdown: '本文' }));

/** ノートを公開して ID を返す */
const publishNote = async (s: Setup, person: Person, title: string) => {
  const { id, version } = await createNote(s, person, title);
  const seen = { visibility: 'public', publishedRevision: null };
  await s.ok(s.call('POST', `/notes/${id}/publish`, person.ai, seen, version));
  return id as string;
};

/** ゴミ箱に移したノートと、確認した世代 */
const trashNote = async (s: Setup, person: Person, title: string) => {
  const { id } = await createNote(s, person, title);
  await trashDraft(s.app, id, { authorization: person.ai });
  const { notes } = await s.ok(s.call('GET', '/trash', person.ai));
  const { trashGeneration } = notes.find((note: { id: string }) => note.id === id);
  return { params: { id }, headers: { 'if-match': `"${trashGeneration}"` } };
};

/** 依頼できる操作ごとの、入力の作り方と、本人に見せる対象、実行したあとに確かめること */
const CASES: Record<
  string,
  (
    s: Setup,
    alice: Person,
  ) => Promise<{
    input?: unknown;
    target?: unknown[];
    current?: unknown;
    result?: unknown;
    secret?: unknown;
    after?: () => Promise<void>;
  }>
> = {
  announcement: async () => ({ result: { announcement: null } }),
  'auth.logout': async (s, { cookie }) => ({
    result: null,
    after: async () => {
      expect(await s.refused(s.call('GET', '/me', cookie))).toEqual([401, 'UNAUTHORIZED']);
    },
  }),
  'me.avatar.delete': async () => ({ input: { headers: { 'if-match': '"none"' } }, result: null }),
  'me.pickNotes': async (s, alice) => {
    const noteId = await publishNote(s, alice, '手順');
    return {
      input: { baseNoteIds: [], noteIds: [noteId] },
      target: [
        { field: 'currentPickedNote', value: null, detail: null },
        { field: 'pickedNote', value: '手順', detail: noteId },
      ],
      result: { pickedNotes: [expect.objectContaining({ id: noteId })] },
    };
  },
  'me.tokens.create': async () => ({
    input: { name: '新しい', scopes: ['notes:read'], expiresInDays: 30 },
    result: expect.objectContaining({ name: '新しい', scopes: ['notes:read'] }),
    secret: expect.any(String),
  }),
  'me.tokens.list': async (_, { tokenId }) => ({
    result: { tokens: [expect.objectContaining({ id: tokenId })], revoked: [] },
  }),
  'me.tokens.revoke': async (s, { tokenId, ai }) => ({
    input: { tokenId },
    target: [{ field: 'token', value: 'エージェント', detail: tokenId }],
    result: null,
    after: async () => {
      expect(await s.refused(s.call('GET', '/me', ai))).toEqual([401, 'UNAUTHORIZED']);
    },
  }),
  'me.tokens.writes': async (s, alice) => {
    const { id } = await createNote(s, alice, '書いた');
    return {
      input: { tokenId: alice.tokenId },
      target: [{ field: 'token', value: 'エージェント', detail: alice.tokenId }],
      result: { tokenName: 'エージェント', notes: [expect.objectContaining({ id })] },
    };
  },
  'me.tokens.revert': async (s, alice) => {
    const { id } = await createNote(s, alice, '戻す');
    await createNote(s, alice, '残す');
    return {
      input: { tokenId: alice.tokenId, since: null, selected: [{ id, revision: 1 }] },
      target: [
        { field: 'token', value: 'エージェント', detail: alice.tokenId },
        { field: 'trashedNote', value: '戻す', detail: expect.stringContaining(`本文 · ${id}`) },
      ],
      result: { notes: [expect.objectContaining({ id, action: 'trash' })] },
    };
  },
  'me.update': async () => ({
    input: {
      displayName: 'アリス',
      baseDisplayName: 'alice',
      introduction: { affiliation: '開発', bio: '', interests: ['API'] },
      baseIntroduction: { affiliation: '', bio: '', interests: [] },
      locale: 'en',
      notificationMails: { like: false },
    },
    current: {
      displayName: 'alice',
      introduction: { affiliation: '', bio: '', interests: [] },
      locale: null,
      notificationMails: { like: true },
    },
    result: expect.objectContaining({ displayName: 'アリス', locale: 'en' }),
  }),
  'notes.purge': async (s, alice) => ({
    input: await trashNote(s, alice, '消す'),
    target: [{ field: 'note', value: '消す', detail: expect.stringContaining('本文 · ') }],
    result: null,
    after: async () => {
      expect(await s.ok(s.call('GET', '/trash', alice.ai))).toEqual({ notes: [] });
    },
  }),
  'notes.takeOver': async (s, alice) => {
    const bob = await s.user('bob');
    const { id } = await createNote(s, alice, '共同');
    const { version } = await s.ok(s.call('PUT', `/notes/${id}/co-editors/bob`, alice.ai, {}));
    const body = { markdown: 'bob の分' };
    const { editing } = await s.ok(s.call('PATCH', `/notes/${id}`, bob.cookie, body, version));
    return {
      input: { params: { id }, body: { sessionGeneration: editing.generation } },
      target: [
        { field: 'note', value: '共同', detail: id },
        { field: 'editing', value: 'bob', detail: '@bob' },
      ],
      result: expect.objectContaining({
        editing: expect.objectContaining({ editor: expect.objectContaining({ handle: 'alice' }) }),
      }),
    };
  },
};

describe('トークンからの依頼（/operation-requests）', () => {
  it('依頼できる操作は、どれも下の試験で確かめる', () => {
    expect(Object.keys(CASES).toSorted()).toEqual(requestableOperation.options.toSorted());
  });

  describe.each(Object.entries(CASES))('%s', (operation, prepare) => {
    it('依頼しただけでは実行せず、本人が画面で実行すると、トークンが結果を受け取る', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const prepared = await prepare(s, alice);
      const { input, target = [], current = null, result, secret = null } = prepared;
      const asked = await s.ok(s.ask(alice.ai, operation, input));
      expect(asked).toEqual({
        id: expect.any(String),
        operation,
        tokenName: 'エージェント',
        state: 'pending',
        url: `https://knowledge.example.com/requests/${asked.id}`,
        createdAt: now.toISOString(),
        expiresAt: after(30 * 60_000).toISOString(),
        input: input ?? {},
        result: null,
        error: null,
      });
      expect(await s.review(alice.cookie, asked.id)).toEqual({
        target,
        current,
        seen: expect.any(String),
        error: null,
      });
      const done = await s.ok(s.approve(alice.cookie, asked.id));
      expect(done).toEqual({ request: { ...asked, state: 'succeeded', result }, secret });
      // 失効とログアウトのあとも、ログインし直した本人が結果を見分けられる
      const again = await s.signIn(alice.userId);
      expect(await s.read(again, asked.id)).toEqual(done.request);
      if (operation !== 'me.tokens.revoke') {
        expect(await s.read(alice.ai, asked.id)).toEqual(done.request);
      }
      await prepared.after?.();
    });

    it('ほかの人とトークンは実行できず、本人が取り消したら実行しない', async () => {
      const s = setup();
      const alice = await s.user('alice');
      const carol = await s.user('carol');
      const { input } = await prepare(s, alice);
      const { id } = await s.ok(s.ask(alice.ai, operation, input));
      const { seen } = await s.review(alice.cookie, id);
      expect(await s.refused(s.approve(carol.cookie, id, seen))).toEqual([
        404,
        'REQUEST_NOT_FOUND',
      ]);
      expect(await s.refused(s.approve(alice.ai, id, seen))).toEqual([403, 'FORBIDDEN']);
      expect(
        (await s.ok(s.call('POST', `/operation-requests/${id}/cancel`, alice.cookie))).state,
      ).toBe('cancelled');
      const done = await s.ok(s.approve(alice.cookie, id, seen));
      expect(done).toMatchObject({ request: { state: 'cancelled', result: null }, secret: null });
    });
  });

  it('依頼できる操作の一覧と、1 つを選んだときの入力の形を返す', async () => {
    const s = setup();
    const { ai } = await s.user('alice');
    const { operations } = await s.ok(s.call('GET', '/requestable-operations', ai));
    expect(operations.map(({ operation }: { operation: string }) => operation)).toEqual(
      requestableOperation.options,
    );
    expect(
      operations.find((o: { operation: string }) => o.operation === 'me.tokens.create'),
    ).toEqual({
      operation: 'me.tokens.create',
      summary: 'API トークンの発行',
      writes: true,
      recentLogin: true,
      description: null,
      inputSchema: null,
    });
    const one = await s.ok(s.call('GET', '/requestable-operations?operation=notes.purge', ai));
    expect(one.operations).toEqual([
      expect.objectContaining({
        operation: 'notes.purge',
        description: expect.stringContaining('元に戻せない'),
        inputSchema: expect.objectContaining({
          properties: { params: expect.anything(), headers: expect.anything() },
        }),
      }),
    ]);
  });

  it('形の違う入力、知らない項目、確認した番号のない依頼は、本人に見せる前に断る', async () => {
    const s = setup();
    const { ai } = await s.user('alice');
    const badRequest = [400, 'BAD_REQUEST'];
    expect(await s.refused(s.ask(ai, 'admin.nothing'))).toEqual(badRequest);
    expect(await s.refused(s.ask(ai, 'me.tokens.revoke', {}))).toEqual(badRequest);
    expect(await s.refused(s.ask(ai, 'me.tokens.revoke', null))).toEqual(badRequest);
    const extra = await s.ask(ai, 'me.tokens.revert', {
      tokenId: 't',
      since: null,
      selected: [{ id: 'n', revision: 1, version: 2 }],
      force: true,
    });
    expect((await extra.json()).title).toBe(
      'me.tokens.revert の input にない項目です: selected[0].version、force',
    );
    const large = { tokenId: 'x'.repeat(OPERATION_REQUEST_INPUT_MAX_KIB * 1024) };
    expect(await s.refused(s.ask(ai, 'me.tokens.writes', large))).toEqual(badRequest);
    expect(await s.refused(s.ask(ai, 'notes.purge', { params: { id: 'n' } }))).toEqual([
      428,
      'PRECONDITION_REQUIRED',
    ]);
  });

  it('依頼を通しても、トークンの権限は広がらない', async () => {
    const s = setup();
    const { userId, cookie, ai } = await s.user('alice', 'admin');
    const scopes = ['notes:read'];
    s.tokens.insert({ secret: 'read', userId, scopes, expiresAt: null, revokedAt: null });
    const forbidden = [403, 'FORBIDDEN'];
    const token = (scope: string) => ({ name: 'x', scopes: [scope], expiresInDays: null });
    // 読むだけのトークンは、書き込む操作も、書けるトークンの発行も依頼できない
    expect(
      await s.refused(
        s.ask('Bearer read', 'me.update', { displayName: 'x', baseDisplayName: 'alice' }),
      ),
    ).toEqual(forbidden);
    expect(await s.refused(s.ask('Bearer read', 'me.tokens.create', token('notes:write')))).toEqual(
      forbidden,
    );
    expect(await s.refused(s.ask(ai, 'me.tokens.create', token('usage:read')))).toEqual(forbidden);
    await s.ok(s.ask('Bearer read', 'me.tokens.list'));
    // 同じ人のほかのトークンには、状態だけを見せる
    const { id } = await s.ok(s.ask(ai, 'me.tokens.list'));
    await s.ok(s.approve(cookie, id));
    expect(await s.read('Bearer read', id)).toMatchObject({
      state: 'succeeded',
      input: null,
      result: null,
    });
    expect(
      await s.refused(s.call('POST', `/operation-requests/${id}/cancel`, 'Bearer read')),
    ).toEqual([404, 'REQUEST_NOT_FOUND']);
    expect(await s.refused(s.ask(cookie, 'me.tokens.list'))).toEqual(forbidden);
  });

  it('続けて 2 回押しても 1 回だけ実行し、終わったあとの押し直しでは秘密の値を返さない', async () => {
    const s = setup();
    const { cookie, ai } = await s.user('alice');
    const input = { name: '新しい', scopes: ['notes:read'], expiresInDays: null };
    const { id } = await s.ok(s.ask(ai, 'me.tokens.create', input));
    const answers = await Promise.all([s.approve(cookie, id), s.approve(cookie, id)]);
    const secrets = (await Promise.all(answers.map(s.ok))).map(({ secret }) => secret);
    expect(secrets.filter((secret) => secret !== null)).toHaveLength(1);
    expect((await s.ok(s.approve(cookie, id))).secret).toBeNull();
    const { tokens } = await s.ok(s.call('GET', '/me/tokens', cookie));
    expect(tokens).toHaveLength(2);
    // 秘密の値は、保存した結果にも残らない
    expect(JSON.stringify(await s.read(ai, id))).not.toContain(
      secrets.find((secret) => secret !== null),
    );
  });

  it('最近ログインしていなければ、依頼を終わらせずにログインを求め、ログインし直すと続けられる', async () => {
    const s = setup();
    const { userId, ai } = await s.user('alice');
    const old = await s.signIn(userId, null);
    const input = { name: '新しい', scopes: ['notes:read'], expiresInDays: null };
    const { id } = await s.ok(s.ask(ai, 'me.tokens.create', input));
    expect(await s.refused(s.approve(old, id))).toEqual([403, 'RECENT_LOGIN_REQUIRED']);
    expect((await s.read(ai, id)).state).toBe('pending');
    const done = await s.ok(s.approve(await s.signIn(userId), id));
    expect(done.request.state).toBe('succeeded');
  });

  it('期限が切れるか、依頼したトークンが失効したら、実行しない', async () => {
    const s = setup();
    const { userId, cookie, ai, tokenId } = await s.user('alice');
    const { id } = await s.ok(
      s.ask(ai, 'me.update', { displayName: 'x', baseDisplayName: 'alice' }),
    );
    const { seen } = await s.review(cookie, id);
    s.clock.current = after(30 * 60_000);
    expect((await s.ok(s.approve(cookie, id, seen))).request.state).toBe('expired');
    const later = await s.ok(
      s.ask(ai, 'me.update', { displayName: 'x', baseDisplayName: 'alice' }),
    );
    expect(later.id).not.toBe(id);
    await s.tokens.revoke(userId, tokenId, s.clock.now());
    expect((await s.ok(s.approve(cookie, later.id, seen))).request.state).toBe('expired');
    expect((await s.ok(s.call('GET', '/me', cookie))).displayName).toBe('alice');
  });

  it('確かめたあとに対象が変わっていれば実行せず、確かめ直すと実行できる', async () => {
    const s = setup();
    const { cookie, ai } = await s.user('alice');
    const { id } = await s.ok(s.ask(ai, 'me.update', { locale: 'en' }));
    const { seen } = await s.review(cookie, id);
    await s.ok(s.call('PATCH', '/me', cookie, { locale: 'ja' }));
    expect(await s.refused(s.approve(cookie, id, seen))).toEqual([409, 'REQUEST_TARGET_CHANGED']);
    expect((await s.review(cookie, id)).current).toEqual({ locale: 'ja' });
    expect((await s.ok(s.approve(cookie, id))).request.state).toBe('succeeded');
  });

  it('まとめて戻すノートは、確かめたあとに書き込みが増えていれば実行しない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    await createNote(s, alice, '1 つ目');
    const { id } = await s.ok(
      s.ask(alice.ai, 'me.tokens.revert', { tokenId: alice.tokenId, since: null }),
    );
    const { seen } = await s.review(alice.cookie, id);
    await createNote(s, alice, '2 つ目');
    expect(await s.refused(s.approve(alice.cookie, id, seen))).toEqual([
      409,
      'REQUEST_TARGET_CHANGED',
    ]);
  });

  it('まとめて戻すとき、確かめてから実行するまでに書き込みが増えても、確かめたノートだけを戻す', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const first = await createNote(s, alice, '1 つ目');
    const input = { tokenId: alice.tokenId, since: null };
    const { id } = await s.ok(s.ask(alice.ai, 'me.tokens.revert', input));
    const { seen } = await s.review(alice.cookie, id);
    // 確かめ直したあと、実行を始めるところで割り込む
    const start = s.operationRequests.start.bind(s.operationRequests);
    s.operationRequests.start = async (...args) => {
      await createNote(s, alice, '2 つ目');
      return start(...args);
    };
    const { request } = await s.ok(s.approve(alice.cookie, id, seen));
    expect(request.result.notes.map((note: { id: string }) => note.id)).toEqual([first.id]);
  });

  it('「まず読んでほしい」を、確かめたあとにほかの画面で変えていれば実行しない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const [a, b] = [await publishNote(s, alice, '同じ題'), await publishNote(s, alice, '同じ題')];
    const input = { baseNoteIds: [], noteIds: [a] };
    const { id } = await s.ok(s.ask(alice.ai, 'me.pickNotes', input));
    const { seen } = await s.review(alice.cookie, id);
    await s.ok(s.call('PUT', '/me/picked-notes', alice.cookie, { baseNoteIds: [], noteIds: [b] }));
    expect(await s.refused(s.approve(alice.cookie, id, seen))).toEqual([
      409,
      'REQUEST_TARGET_CHANGED',
    ]);
    expect((await s.review(alice.cookie, id)).target).toEqual([
      { field: 'currentPickedNote', value: '同じ題', detail: b },
      { field: 'pickedNote', value: '同じ題', detail: a },
    ]);
    // 見せた並びのとおりにする（あとから選んだノートと合わせない）
    const { request } = await s.ok(s.approve(alice.cookie, id));
    expect(request.result.pickedNotes.map((note: { id: string }) => note.id)).toEqual([a]);
  });

  it('1 つのトークンの依頼が多すぎれば断る', async () => {
    const s = setup();
    const { ai } = await s.user('alice');
    for (let i = 0; i < OPERATION_REQUESTS_PER_TOKEN; i++) {
      await s.ok(s.ask(ai, 'me.tokens.writes', { tokenId: `t-${i}` }));
    }
    expect(await s.refused(s.ask(ai, 'me.tokens.writes', { tokenId: 't' }))).toEqual([
      429,
      'TOO_MANY_OPERATION_REQUESTS',
    ]);
  });

  it('まとめて戻すとき、変更しないノートと公開し直すノートも、確かめる画面と結果で知らせる', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const published = await publishNote(s, alice, '公開した');
    const edited = await createNote(s, alice, '本人が直した');
    const mine = { markdown: '本人の分' };
    await s.ok(s.call('PATCH', `/notes/${edited.id}`, alice.cookie, mine, edited.version));
    const input = { tokenId: alice.tokenId, since: null };
    const { id } = await s.ok(s.ask(alice.ai, 'me.tokens.revert', input));
    const { target } = await s.review(alice.cookie, id);
    expect(
      target.map(({ field, value }: { field: string; value: string }) => [field, value]),
    ).toEqual([
      ['token', 'エージェント'],
      ['trashedNote', '公開した'],
      ['keptNote', '本人が直した'],
    ]);
    const { request } = await s.ok(s.approve(alice.cookie, id));
    expect(request.result.notes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: published, action: 'trash' }),
        expect.objectContaining({ id: edited.id, action: 'keep' }),
      ]),
    );
  });

  it('選んだノートが空なら、全件ではなく何も戻さない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    await createNote(s, alice, '残す');
    const input = { tokenId: alice.tokenId, since: null, selected: [] };
    const { id } = await s.ok(s.ask(alice.ai, 'me.tokens.revert', input));
    expect((await s.review(alice.cookie, id)).target[1]).toEqual({
      field: 'restoredNote',
      value: null,
      detail: null,
    });
    expect((await s.ok(s.approve(alice.cookie, id))).request.result).toEqual({ notes: [] });
  });

  it('対象がもうなければ、確かめる画面で分かる。競合した操作は、理由と一緒に「できなかった」になる', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const input = await trashNote(s, alice, '消す');
    const stale = { ...input, headers: { 'if-match': '"99"' } };
    const conflicted = await s.ok(s.ask(alice.ai, 'notes.purge', stale));
    const done = await s.ok(s.approve(alice.cookie, conflicted.id));
    expect(done.request).toMatchObject({ state: 'failed', error: { code: 'CONFLICT' } });
    const gone = await s.ok(s.ask(alice.ai, 'notes.purge', input));
    const { seen } = await s.review(alice.cookie, gone.id);
    const trashGeneration = Number(input.headers['if-match'].slice(1, -1));
    await s.ok(
      s.call('POST', `/notes/${input.params.id}/restore`, alice.cookie, { trashGeneration }),
    );
    expect(await s.review(alice.cookie, gone.id)).toMatchObject({
      target: [],
      seen: null,
      error: { code: 'NOT_FOUND' },
    });
    // 確かめたあとになくなったら、実行していないと伝え、依頼は待っているままにする
    expect(await s.refused(s.approve(alice.cookie, gone.id, seen))).toEqual([
      409,
      'REQUEST_TARGET_CHANGED',
    ]);
    expect((await s.read(alice.ai, gone.id)).state).toBe('pending');
  });
});
