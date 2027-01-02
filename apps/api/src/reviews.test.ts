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
  WorkerMarkdownRenderer,
} from '@knowledge/adapters';
import type { TokenScope } from '@knowledge/core';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';

const SESSION_COOKIE = '__Host-knowledge-session';
const markdown = new WorkerMarkdownRenderer({ threads: 1 });
afterAll(() => markdown.close());

type Auth = Record<string, string>;
type State = { kind: string } & Record<string, unknown>;
interface Review {
  id: string;
  state: State;
}
interface Started {
  review: Review;
  secret: string;
}

/** メモリーに持つ依存と本物の Markdown の変換で API を組み立てる */
function setup() {
  let now = new Date('2026-12-31T10:00:00+09:00');
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const notes = new MemoryNoteRepository(users);
  const views = new MemoryNoteViewRepository();
  const clock = { now: () => now };
  const suggestions = new MemorySuggestionRepository(users, notes);
  const app = createApp({
    notes,
    attachments: new MemoryAttachmentRepository(),
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search: new MemorySearchIndex(users),
    outbox: new MemoryEventOutbox(notes.events),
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
    clock,
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown,
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  const advance = (ms: number) => {
    now = new Date(now.getTime() + ms);
  };
  /** 1 人のユーザー。token は呼ぶたびに別のトークンを作る */
  const user = async (handle: string) => {
    const userId = users.insert({ handle, displayName: `${handle} さん` });
    const expiresAt = new Date(now.getTime() + 7 * 86_400_000);
    const session: Auth = {
      cookie: `${SESSION_COOKIE}=${await sessions.create({ userId, expiresAt, confirmedAt: now })}`,
    };
    const token = (scopes: TokenScope[]): Auth => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId, scopes, expiresAt: null, revokedAt: null });
      return bearer(secret);
    };
    return { userId, session, token };
  };

  const send = async <T = Record<string, unknown>>(
    auth: Auth,
    operation: string,
    body?: unknown,
    version?: number,
  ) => {
    advance(1000);
    const [method, path] = operation.split(' ');
    const res = await app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...auth,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(version === undefined ? {} : { 'if-match': `"${version}"` }),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };

  /** alice のノート。start は、読み直した下書きの version を付けて頼む */
  const note = async (body: string) => {
    const alice = await user('alice');
    const created = await send<{ id: string }>(alice.session, 'POST /notes', {
      title: 'ひみつの題',
      markdown: body,
    });
    const { id } = created.body;
    const draft = async () =>
      (
        await send<{ version: number; markdown: string; trashScope: string }>(
          alice.session,
          `GET /notes/${id}/draft`,
        )
      ).body;
    const write = async (text: string) =>
      send(alice.session, `PATCH /notes/${id}`, { markdown: text }, (await draft()).version);
    const ask = async (over = {}, by = alice.session) =>
      send<Started>(
        by,
        `POST /notes/${id}/reviews`,
        { ...ASKED, ...over },
        (await draft()).version,
      );
    const start = async (over = {}) => {
      const { status, body } = await ask(over);
      expect(status).toBe(201);
      return { ...body, grant: bearer(body.secret) };
    };
    const latest = (by = alice.session) =>
      send<{ review: Review | null }>(by, `GET /notes/${id}/review`);
    const cancel = (reviewId: string, by = alice.session) =>
      send<Review>(by, `POST /notes/${id}/reviews/${reviewId}/cancel`, {});
    const list = async (query = '') =>
      (
        await send<{ suggestions: Record<string, unknown>[] }>(
          alice.session,
          `GET /notes/${id}/edit-suggestions${query}`,
        )
      ).body.suggestions;
    const invite = (handle: string) =>
      send(alice.session, `PUT /notes/${id}/co-editors/${handle}`, {});
    return { id, alice, draft, write, ask, start, latest, cancel, list, invite };
  };
  const manuscript = (auth: Auth, { id }: Review) => send(auth, `GET /reviews/${id}/manuscript`);
  const deliver = (auth: Auth, { id }: Review, result: unknown) =>
    send<Review>(auth, `POST /reviews/${id}/result`, result);
  return { app, users, user, send, advance, note, manuscript, deliver };
}

const bearer = (secret: string): Auth => ({ authorization: `Bearer ${secret}` });

const BODY = '# 準備\n\n鍵をを用意する。次に回す。\n\n# 手順\n\n鍵をを回す。\n';
const ASKED = { agent: 'claude_code', focus: ['typo'], instruction: null, scope: null };
/** BODY の中の text の範囲 */
const scopeOf = (text: string) => {
  const start = BODY.indexOf(text);
  return { start, end: start + text.length };
};
const reviewed = (...items: object[]) => ({
  kind: 'reviewed',
  items: items.map((item) => ({ original: null, replacement: null, reason: '理由', ...item })),
});
const FIX = { original: 'をを', replacement: 'を' };

describe('編集画面から頼むレビュー（/api/v1/notes/{id}/reviews）', () => {
  it('選んだ範囲を頼むと、秘密の値でその文だけを読め、届けた指摘が、書き手が 1 件ずつ決める案になる。下書きは変わらない', async () => {
    const { note, manuscript, deliver } = setup();
    const n = await note(BODY);
    const before = await n.draft();
    const scope = scopeOf('鍵をを用意する。');
    const asked = { agent: 'codex', focus: ['typo', 'accuracy'], instruction: '敬体で', scope };
    const { review, secret, grant } = await n.start(asked);
    expect(review).toEqual({
      ...asked,
      id: expect.any(String),
      baseVersion: 0,
      createdAt: '2026-12-31T01:00:04.000Z',
      expiresAt: '2026-12-31T01:15:04.000Z',
      state: { kind: 'running' },
    });
    expect(await n.latest()).toEqual({ status: 200, body: { review } });

    // ノートの ID・題・範囲の前後の文は渡さない
    const { agent, focus, instruction } = asked;
    expect(await manuscript(grant, review)).toEqual({
      status: 200,
      body: { agent, focus, instruction, text: '鍵をを用意する。' },
    });

    const about = { reason: '重なっている', category: 'typo', priority: 'high', evidence: '辞書' };
    const delivered = await deliver(
      grant,
      review,
      reviewed({ ...FIX, ...about }, { original: '次に回す。' }, { reason: '全体に短い' }),
    );
    const done = {
      ...review,
      state: { kind: 'done', at: expect.any(String), suggested: 2, refused: 1 },
    };
    expect(delivered).toEqual({ status: 200, body: done });
    expect(await n.latest()).toEqual({ status: 200, body: { review: delivered.body } });
    expect(JSON.stringify([await n.latest(), delivered])).not.toContain(secret);

    const origin = { kind: 'review', agent: 'codex', baseVersion: 0 };
    expect(await n.list()).toEqual([
      expect.objectContaining({
        ...about,
        origin,
        status: 'open',
        state: 'ready',
        own: false,
        at: BODY.indexOf('をを'),
        content: expect.objectContaining({ kind: 'text', headingText: '準備', ...FIX }),
      }),
      expect.objectContaining({
        origin,
        status: 'open',
        state: null,
        at: null,
        reason: '全体に短い',
        content: { kind: 'remark', original: null, replacement: null },
      }),
    ]);
    expect(await n.draft()).toEqual({ ...before, openSuggestions: 2 });
  });

  it('頼む前に下書きが変わっていたら、頼まずに 409 で、いまの下書きを添える。version がなければ 428', async () => {
    const { note, send } = setup();
    const n = await note(BODY);
    const written = `${BODY}\n追記\n`;
    await n.write(written);
    const operation = `POST /notes/${n.id}/reviews`;
    expect(await send(n.alice.session, operation, ASKED, 0)).toMatchObject({
      status: 409,
      body: { code: 'CONFLICT', data: { current: { version: 1, markdown: written } } },
    });
    expect(await send(n.alice.session, operation, ASKED)).toMatchObject({
      status: 428,
      body: { code: 'PRECONDITION_REQUIRED' },
    });
    expect((await n.latest()).body).toEqual({ review: null });
  });

  it.each([
    ['空の範囲', { start: 3, end: 3 }],
    ['逆さの範囲', { start: 4, end: 3 }],
    ['本文の外まである範囲', { start: 0, end: BODY.length + 1 }],
    ['改行だけの範囲', scopeOf('\n\n')],
  ])('%s は 422 で断り、頼まない', async (_, scope) => {
    const { note } = setup();
    const n = await note(BODY);
    expect(await n.ask({ scope })).toMatchObject({
      status: 422,
      body: { code: 'REVIEW_SCOPE_INVALID' },
    });
    expect((await n.latest()).body).toEqual({ review: null });
  });

  it.each([
    // 全文を AI に送ってしまわないよう、送り忘れと、全文（null）を分ける
    ['範囲の送り忘れ', { scope: undefined }],
    ['知らない依頼先', { agent: 'chatgpt' }],
    ['知らない観点', { focus: ['spam'] }],
    ['空白だけの指示', { instruction: ' ' }],
    ['長すぎる指示', { instruction: 'あ'.repeat(1001) }],
    ['負の位置', { scope: { start: -1, end: 3 } }],
  ])('%s は、入力の誤りとして 400 で断る', async (_, over) => {
    const { note } = setup();
    const n = await note(BODY);
    expect((await n.ask(over)).status).toBe(400);
    expect((await n.latest()).body).toEqual({ review: null });
  });

  it('段落を読み取れない本文と、まだ決めていない AI の案が 100 件あるノートは、頼む前に断る', async () => {
    const { note, send } = setup();
    const url = `https://example.com/${'a'.repeat(100_000)}`;
    const heavy = await note(`[a]: ${url}\n\n# ${'[a] '.repeat(400)}\n\n誤字`);
    expect(await heavy.ask()).toMatchObject({
      status: 422,
      body: { code: 'PARAGRAPHS_UNAVAILABLE' },
    });
    const n = await note(BODY);
    const ai = n.alice.token(['notes:suggest']);
    for (let i = 0; i < 100; i++) {
      const suggestion = { original: '用意', replacement: `用意${i}`, reason: '理由' };
      await send(ai, `POST /notes/${n.id}/edit-suggestions`, suggestion, 0);
    }
    expect(await n.ask()).toMatchObject({ status: 422, body: { code: 'TOO_MANY_SUGGESTIONS' } });
  });

  it('頼むのも、様子を見るのも、取り消すのも、画面のログインだけ。どのスコープのトークンも 403', async () => {
    const { note } = setup();
    const n = await note(BODY);
    const { review } = await n.start();
    for (const scopes of [['notes:write', 'notes:suggest'], ['notes:read']] as TokenScope[][]) {
      const token = n.alice.token(scopes);
      for (const res of [
        await n.ask({}, token),
        await n.latest(token),
        await n.cancel(review.id, token),
      ]) {
        expect(res).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
      }
    }
    expect((await n.latest()).body).toEqual({ review });
  });

  it('秘密の値で使えるのは、その依頼の 2 つの口だけ。画面のログインでもトークンでも、その口は使えない', async () => {
    const { app, note, manuscript, deliver } = setup();
    const n = await note(BODY);
    const other = await note(BODY);
    const { review, grant } = await n.start();
    const others = await other.start();

    const refusals = [
      [{}, review, 401],
      [n.alice.session, review, 401],
      [n.alice.token(['notes:write', 'notes:suggest']), review, 401],
      [bearer('knowledge_review_x'), review, 401],
      [grant, others.review, 404],
      [grant, { ...review, id: 'x' }, 404],
    ] as const;
    for (const [auth, target, status] of refusals) {
      expect((await manuscript(auth, target)).status).toBe(status);
      expect((await deliver(auth, target, reviewed(FIX))).status).toBe(status);
    }
    // 文書に載せた操作は openapi.test.ts がすべて確かめるので、載せないものを確かめる
    for (const [method, path] of [
      ['GET', `/api/v1/internal/notes/${n.id}/html`],
      ['POST', '/mcp'],
    ] as const) {
      const headers = { ...grant, 'content-type': 'application/json' };
      const init = method === 'POST' ? { body: '{}' } : {};
      expect((await app.request(path, { method, headers, ...init })).status, path).toBe(401);
    }
    expect([await n.list(), await other.list()]).toEqual([[], []]);
    expect((await manuscript(grant, review)).status).toBe(200);
  });

  it('応答が届かずに頼み直すと、前の依頼は読むことも届けることもできず、新しいほうだけが使える', async () => {
    const { note, manuscript, deliver } = setup();
    const n = await note(BODY);
    const first = await n.start();
    const second = await n.start();
    for (const res of [
      await manuscript(first.grant, first.review),
      await deliver(first.grant, first.review, reviewed(FIX)),
    ]) {
      expect(res).toMatchObject({ status: 409, body: { code: 'REVIEW_CLOSED' } });
    }
    expect((await n.cancel(first.review.id)).body.state.kind).toBe('canceled');
    expect((await n.latest()).body).toEqual({ review: second.review });
    const done = await deliver(second.grant, second.review, { kind: 'failed', failure: 'failed' });
    expect(done.status).toBe(200);
  });

  it('取り消すと、あとから届いた結果を受け取らない。もう終わった依頼を取り消しても、変えずに同じ依頼を返す', async () => {
    const { note, deliver } = setup();
    const n = await note(BODY);
    const { review, grant } = await n.start();
    const canceled = await n.cancel(review.id);
    expect(canceled).toEqual({
      status: 200,
      body: { ...review, state: { kind: 'canceled', at: expect.any(String) } },
    });
    expect(await n.cancel(review.id)).toEqual(canceled);
    expect((await deliver(grant, review, reviewed(FIX))).status).toBe(409);
    expect(await n.list()).toEqual([]);

    const next = await n.start();
    const done = await deliver(next.grant, next.review, reviewed(FIX));
    expect(await n.cancel(next.review.id)).toEqual(done);
    expect(await n.cancel('019b0000-0000-7000-8000-000000000000')).toMatchObject({
      status: 404,
      body: { code: 'REVIEW_NOT_FOUND' },
    });
  });

  it('15 分を過ぎると expired になり、原稿も結果も 409。頼み直せる', async () => {
    const { note, advance, manuscript, deliver } = setup();
    const n = await note(BODY);
    const { review, grant } = await n.start();
    advance(14 * 60_000);
    expect((await manuscript(grant, review)).status).toBe(200);
    advance(60_000);
    const expired = { ...review, state: { kind: 'expired' } };
    expect((await n.latest()).body).toEqual({ review: expired });
    expect((await n.cancel(review.id)).body).toEqual(expired);
    expect((await manuscript(grant, review)).status).toBe(409);
    expect((await deliver(grant, review, reviewed(FIX))).status).toBe(409);
    expect(await n.list()).toEqual([]);
    await n.start();
  });

  it('応答だけが届かずに結果を送り直しても、先の結果を返し、案は増えない', async () => {
    const { note, manuscript, deliver } = setup();
    const n = await note(BODY);
    const { review, grant } = await n.start({ scope: scopeOf('鍵をを回す。') });
    const first = await deliver(grant, review, reviewed(FIX));
    expect(await deliver(grant, review, reviewed(FIX))).toEqual(first);
    const late = { kind: 'failed', failure: 'timed_out' };
    expect(await deliver(grant, review, late)).toEqual(first);
    expect(await n.list()).toHaveLength(1);
    // 終わった依頼の原稿は、もう読ませない
    expect((await manuscript(grant, review)).body).toMatchObject({ code: 'REVIEW_CLOSED' });
  });

  it('失敗は、その種類だけを残し、案は作らない', async () => {
    const { note, deliver } = setup();
    const n = await note(BODY);
    const { review, grant } = await n.start();
    await deliver(grant, review, { kind: 'failed', failure: 'signed_out' });
    expect((await n.latest()).body.review?.state).toEqual({
      kind: 'failed',
      at: expect.any(String),
      failure: 'signed_out',
    });
    expect(await n.list()).toEqual([]);
  });

  it.each([
    ['31 件の指摘', reviewed(...Array.from({ length: 31 }, () => ({})))],
    ['長すぎる文', reviewed({ original: 'あ'.repeat(2001) })],
    ['長すぎる書き直し', reviewed({ replacement: 'あ'.repeat(2001) })],
    ['理由のない指摘', reviewed({ reason: '' })],
    ['文字の向きを変える文字のある理由', reviewed({ reason: '理由\u202e' })],
    ['対になっていないサロゲート', reviewed({ original: '\ud83c' })],
    ['出した側の申告', reviewed({ origin: { kind: 'token' } })],
    ['知らない失敗', { kind: 'failed', failure: 'unknown' }],
    ['指摘の一覧のない結果', { kind: 'reviewed' }],
  ])('%s は 400 で断り、依頼は動いたまま残す', async (_, result) => {
    const { note, deliver } = setup();
    const n = await note(BODY);
    const { review, grant } = await n.start();
    expect((await deliver(grant, review, result)).status).toBe(400);
    expect((await n.latest()).body).toEqual({ review });
  });

  it('待つ間に下書きが進んでも、頼んだときの文で案にする。直す所がなくなっていれば、要確認になる', async () => {
    const { note, manuscript, deliver } = setup();
    const n = await note(BODY);
    const { review, grant } = await n.start({ scope: scopeOf('鍵をを用意する。') });
    await n.write(BODY.replace('鍵をを用意する。', '用意する。'));
    expect((await manuscript(grant, review)).body).toMatchObject({ text: '鍵をを用意する。' });
    expect((await deliver(grant, review, reviewed(FIX))).body.state).toMatchObject({
      suggested: 1,
      refused: 0,
    });
    expect(await n.list()).toMatchObject([{ content: FIX, state: 'needs_review', at: null }]);
  });

  it('ほかの人には、頼めることも、頼んだレビューがあることも伝えない。共同編集者は、自分の分だけを頼める', async () => {
    const { note, user } = setup();
    const n = await note(BODY);
    const mine = await n.start();
    const bob = await user('bob');
    for (const res of [await n.ask({}, bob.session), await n.latest(bob.session)]) {
      expect(res).toMatchObject({ status: 404, body: { code: 'NOT_FOUND' } });
    }
    expect((await n.cancel(mine.review.id, bob.session)).status).toBe(404);

    expect((await n.invite('bob')).status).toBe(200);
    expect((await n.latest(bob.session)).body).toEqual({ review: null });
    expect((await n.cancel(mine.review.id, bob.session)).status).toBe(404);
    expect((await n.ask({}, bob.session)).status).toBe(201);
    // 2 人のレビューは、互いを取り消さない
    expect((await n.latest()).body.review?.state).toEqual({ kind: 'running' });
  });

  it('頼んだあとで共同編集者を外れるか、ノートがゴミ箱に入るか、頼んだ人が無効になると、秘密の値では何もできない', async () => {
    const { app, note, send, user, users, manuscript, deliver } = setup();
    const n = await note(BODY);
    const bob = await user('bob');
    expect((await n.invite('bob')).status).toBe(200);
    const bobs = (await n.ask({}, bob.session)).body;
    const own = await n.start();
    const refused = async (secret: string, review: Review) => [
      (await manuscript(bearer(secret), review)).status,
      (await deliver(bearer(secret), review, reviewed(FIX))).status,
    ];
    await send(n.alice.session, `DELETE /notes/${n.id}/co-editors/bob`);
    expect(await refused(bobs.secret, bobs.review)).toEqual([404, 404]);
    expect((await manuscript(own.grant, own.review)).status).toBe(200);

    const { version, trashScope } = await n.draft();
    const headers = { ...n.alice.session, 'if-match': `"${version}:0:${trashScope}"` };
    const trashed = await app.request(`/api/v1/notes/${n.id}`, { method: 'DELETE', headers });
    expect(trashed.status).toBe(204);
    expect(await refused(own.secret, own.review)).toEqual([404, 404]);

    const other = await note(BODY);
    const asked = await other.start();
    const audit = { actorId: null, targetId: null, detail: null, at: new Date('2027-01-01') };
    await users.setDisabled(other.alice.userId, true, { ...audit, action: 'user.disabled' });
    expect(await refused(asked.secret, asked.review)).toEqual([401, 401]);
  });
});
