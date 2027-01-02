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
import { PEER_REVIEWERS_MAX, PEER_REVIEWS_MAX } from '@knowledge/contract';
import { deliverEvents, type TokenScope, type UserRole } from '@knowledge/core';
import { afterAll, describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { readZip, seenTarget, trashDraft } from './testing.js';

const SESSION_COOKIE = '__Host-knowledge-session';
const markdown = new WorkerMarkdownRenderer({ threads: 1 });
afterAll(() => markdown.close());

type Auth = Record<string, string>;
type Json = Record<string, unknown>;
interface Review extends Json {
  id: string;
  version: number;
  state: { kind: string } & Json;
}
interface Draft extends Json {
  version: number;
}

/** メモリーに持つ依存と本物の Markdown の変換で API を組み立てる */
function setup() {
  let now = new Date('2026-12-31T10:00:00+09:00');
  const clock = { now: () => now };
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const notes = new MemoryNoteRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes);
  const attachments = new MemoryAttachmentRepository([], users.storageCleanups);
  const storage = new MemoryObjectStorage();
  const shared = {
    ...{ notes, suggestions, attachments, users, ids: uuidV7Ids, clock },
    reviews: new MemoryReviewRepository(users, notes, suggestions),
    peerReviews: new MemoryPeerReviewRepository(users, notes, suggestions),
    outbox: new MemoryEventOutbox(notes.events),
    search: new MemorySearchIndex(users),
    feed: new MemoryFeedRepository(),
    likes: new MemoryLikeRepository(),
    bookmarks: new MemoryBookmarkRepository(),
    follows: new MemoryFollowRepository(users),
    comments: new MemoryCommentRepository(users),
    notifications: new MemoryNotificationRepository(),
    views: new MemoryNoteViewRepository(),
    webOrigin: 'https://knowledge.example.com',
  };
  const app = createApp({
    ...shared,
    storage,
    storageCleanups: users.storageCleanups,
    jobs: { lastCompletedAt: async () => null },
    linkCards: new MemoryLinkCardRepository(),
    books: new MemoryBookRepository(users),
    manual: new MemoryManualRepository(),
    usage: new MemoryUsageEventRepository(),
    usageStats: new MemoryUsageStatsRepository(),
    tokens,
    operationRequests: new MemoryOperationRequestRepository(tokens),
    loginCodes: new MemoryLoginCodeRepository(),
    mailer: new MemoryMailer(),
    mailServer: memoryMailServer(),
    ...memorySemanticSearch(),
    ssoServer: memorySsoServer(),
    auditLogs: new MemoryAuditLogRepository(users),
    webhooks: new MemoryWebhookRepository(users),
    siteSettings: new MemorySiteSettingsRepository(users),
    adminEmails: new Set<string>(),
    settingGroups: new MemorySettingGroupRepository(users),
    loginEnv: {},
    sessions,
    loginAttempts: new MemoryLoginAttemptRepository(),
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    markdown,
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  /** ジョブ処理の配信と同じく、たまったイベントを配る */
  const deliver = () =>
    deliverEvents({
      ...shared,
      semantic: { reserve: async () => {} },
      linkCards: { replaceNote: async () => {} },
    });

  /** 1 人のユーザー。token は呼ぶたびに別のトークンを作る */
  const user = async (handle: string, options: { role?: UserRole; disabled?: boolean } = {}) => {
    const userId = users.insert({ handle, displayName: `${handle} さん`, ...options });
    const expiresAt = new Date(now.getTime() + 7 * 86_400_000);
    const session: Auth = {
      cookie: `${SESSION_COOKIE}=${await sessions.create({ userId, expiresAt, confirmedAt: now })}`,
      'sec-fetch-site': 'same-origin',
    };
    const token = (scopes: TokenScope[]): Auth => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId, scopes, expiresAt: null, revokedAt: null });
      return { authorization: `Bearer ${secret}` };
    };
    return { userId, session, token };
  };

  const send = async <T = Json>(auth: Auth, operation: string, body?: unknown, tag?: unknown) => {
    now = new Date(now.getTime() + 1000);
    const [method, path] = operation.split(' ');
    const res = await app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...auth,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(tag === undefined ? {} : { 'if-match': `"${tag}"` }),
      },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as T };
  };

  /** alice のノート。書く・頼む・取り消すときは、読み直した下書きの version を付ける */
  const note = async (body: string, over: Json = {}) => {
    const alice = await user('alice');
    const created = await send<{ id: string }>(alice.session, 'POST /notes', {
      ...{ title: '環境構築', markdown: body },
      ...over,
    });
    const { id } = created.body;
    const draft = async () => (await send<Draft>(alice.session, `GET /notes/${id}/draft`)).body;
    const write = async (changed: Json) => {
      const { version } = await draft();
      const { status } = await send(alice.session, `PATCH /notes/${id}`, changed, version);
      expect(status).toBe(200);
    };
    const ask = async (reviewers: string[], more: Json = {}, by = alice.session) =>
      send<{ reviews: Review[] }>(
        by,
        `POST /notes/${id}/peer-reviews`,
        { reviewers, ...more },
        (await draft()).version,
      );
    /** 1 人に頼み、その依頼の ID を返す */
    const askOne = async (handle: string) => {
      const { status, body } = await ask([handle]);
      expect(status).toBe(201);
      return body.reviews[0]?.id ?? '';
    };
    const listed = async (by = alice.session) =>
      (await send<{ reviews: Review[] }>(by, `GET /notes/${id}/peer-reviews`)).body.reviews;
    const cancel = (reviewId: string, by = alice.session) =>
      send<Review>(by, `POST /notes/${id}/peer-reviews/${reviewId}/cancel`, {});
    const suggested = async (query = '') =>
      (
        await send<{ suggestions: Json[] }>(
          alice.session,
          `GET /notes/${id}/edit-suggestions${query}`,
        )
      ).body.suggestions;
    const invite = (handle: string) =>
      send(alice.session, `PUT /notes/${id}/co-editors/${handle}`, {});
    const publish = async () => {
      const res = await app.request(`/api/v1/notes/${id}/publish`, {
        method: 'POST',
        headers: {
          ...alice.session,
          'content-type': 'application/json',
          'if-match': `"${(await draft()).version}"`,
        },
        body: await seenTarget(app, id, alice.session),
      });
      expect(res.status).toBe(200);
    };
    const trash = async () => expect((await trashDraft(app, id, alice.session)).status).toBe(204);
    const restore = () => send(alice.session, `POST /notes/${id}/restore`, { trashGeneration: 1 });
    return {
      ...{ id, alice, draft, write, ask, askOne, listed, cancel, suggested, invite },
      ...{ publish, trash, restore },
    };
  };

  /** alice を無効にして、管理者が alice のノートをすべて to に引き継ぐ */
  const transfer = async (from: { userId: string }, to: string) => {
    const admin = await user(`admin-${to}`, { role: 'admin' });
    const url = `/admin/users/${from.userId}`;
    expect((await send(admin.session, `POST ${url}/disable`, {})).status).toBe(200);
    const preview = (await send(admin.session, `GET ${url}/transfer-preview`)).body;
    const { count, changed, books } = preview;
    const moved = await send(admin.session, `POST ${url}/transfer-notes`, {
      ...{ to, expected: { count, changed, books } },
    });
    expect(moved).toMatchObject({ status: 200, body: { count: 1 } });
  };

  const read = (auth: Auth, id: string) =>
    send<Review & { markdown: string; html: string; others: Json[]; suggestions: Json[] }>(
      auth,
      `GET /peer-reviews/${id}`,
    );
  const received = async (auth: Auth) =>
    (await send<{ reviews: Review[] }>(auth, 'GET /peer-reviews')).body.reviews;
  const suggest = (auth: Auth, id: string, body: Json) =>
    send<{ id: string } & Json>(auth, `POST /peer-reviews/${id}/suggestions`, body);
  const withdraw = (auth: Auth, id: string, suggestionId: string) =>
    send(auth, `POST /peer-reviews/${id}/suggestions/${suggestionId}/withdraw`, {});
  const confirm = (auth: Auth, id: string) =>
    send<Review>(auth, `POST /peer-reviews/${id}/confirm`, {});
  return {
    ...{ app, user, send, note, transfer, deliver, storage, attachments, shared },
    ...{ read, received, suggest, withdraw, confirm },
  };
}

const BODY = `# 準備

**Node.js** の 20 を入れます。

\`\`\`sh
npm install -g pnpm@8
\`\`\`
`;
const NOBODY = '019b0000-0000-7000-8000-000000000000';
const person = (handle: string) => ({
  ...{ id: expect.any(String), handle, displayName: `${handle} さん`, disabled: false },
});
const time = expect.stringMatching(/^2026-12-31T/);

describe('原稿の確認を頼む（/api/v1/notes/{id}/peer-reviews）', () => {
  it('選んだ人だけが、頼んだときの原稿を、題・本文・変換した HTML・依頼文とともに読める。下書きは変わらず、公開もされない', async () => {
    const { user, note, read, received, send } = setup();
    const [bob, carol, dave] = [await user('bob'), await user('carol'), await user('dave')];
    const n = await note(BODY);
    const before = await n.draft();

    const asked = await n.ask(['bob', 'carol', 'bob'], { message: '手順どおりに動くか' });
    const request = (handle: string) => ({
      ...{ id: expect.any(String), version: 0, reviewer: person(handle), createdAt: time },
      ...{ message: '手順どおりに動くか', state: { kind: 'requested' } },
    });
    expect(asked).toEqual({
      status: 201,
      body: { reviews: [request('bob'), request('carol')] },
    });
    expect(await n.draft()).toEqual(before);
    expect(await n.listed()).toEqual(
      [...asked.body.reviews]
        .reverse()
        .map((review) => ({ ...review, changed: false, openSuggestions: 0 })),
    );

    const id = asked.body.reviews[0]?.id ?? '';
    const mine = {
      ...{ id, requester: person('alice'), version: 0, createdAt: time, title: '環境構築' },
      state: { kind: 'requested' },
    };
    expect(await received(bob.session)).toEqual([mine]);
    const { status, body } = await read(bob.session, id);
    expect({ status, body }).toEqual({
      status: 200,
      body: {
        ...mine,
        ...{ message: '手順どおりに動くか', markdown: BODY, html: expect.any(String) },
        ...{ others: [], suggestions: [] },
      },
    });
    expect(body.html).toContain('<strong>Node.js</strong>');

    expect((await received(carol.session)).map((review) => review.id)).toEqual([
      asked.body.reviews[1]?.id,
    ]);
    expect(await received(dave.session)).toEqual([]);
    // 頼まれても、ノートと下書きは読めないまま
    for (const path of ['', '/draft', '/revisions', '/peer-reviews', '/edit-suggestions']) {
      expect((await send(bob.session, `GET /notes/${n.id}${path}`)).status, path).toBe(404);
    }
  });

  it('頼まれた人の一覧は、確認を待っている依頼を、あとで頼まれた確認済みの依頼より先に返す', async () => {
    const { user, note, received, confirm } = setup();
    const bob = await user('bob');
    const n = await note(BODY);
    const waiting = await n.askOne('bob');
    await n.write({ markdown: '直した本文' });
    const confirmed = await n.askOne('bob');
    await confirm(bob.session, confirmed);
    expect(await received(bob.session)).toMatchObject([
      { id: waiting, state: { kind: 'requested' } },
      { id: confirmed, state: { kind: 'confirmed' } },
    ]);
  });

  it('頼む前に下書きが変わっていたら、だれにも頼まずに 409 で、いまの下書きを添える。version がなければ 428', async () => {
    const { user, note, received, send } = setup();
    const bob = await user('bob');
    const n = await note(BODY);
    await n.write({ markdown: `${BODY}\n追記\n` });
    const operation = `POST /notes/${n.id}/peer-reviews`;
    expect(await send(n.alice.session, operation, { reviewers: ['bob'] }, 0)).toMatchObject({
      status: 409,
      body: { code: 'CONFLICT', data: { current: { version: 1, markdown: `${BODY}\n追記\n` } } },
    });
    expect(await send(n.alice.session, operation, { reviewers: ['bob'] })).toMatchObject({
      status: 428,
      body: { code: 'PRECONDITION_REQUIRED' },
    });
    expect([await n.listed(), await received(bob.session)]).toEqual([[], []]);
  });

  it('応答が届かずに送り直しても、下書きが進んでいても、依頼は増えずに同じものを返す。足した人の分だけが増える', async () => {
    const { user, note, send, confirm } = setup();
    const [bob] = [await user('bob'), await user('carol')];
    const n = await note(BODY);
    const first = await n.ask(['bob']);
    const id = first.body.reviews[0]?.id ?? '';
    expect(await n.ask(['bob'])).toEqual(first);
    const both = await n.ask(['carol', 'bob']);
    expect(both.body.reviews.map((review) => review.id)).toEqual([expect.any(String), id]);

    // 確認済みの人に同じ版を頼み直しても、確認済みのまま
    await confirm(bob.session, id);
    await n.write({ title: '新しい題' });
    const again = { reviewers: ['bob', 'carol'] };
    const resent = await send<{ reviews: Review[] }>(
      n.alice.session,
      `POST /notes/${n.id}/peer-reviews`,
      again,
      0,
    );
    expect(resent.status).toBe(201);
    expect(resent.body.reviews).toMatchObject([
      { id, state: { kind: 'confirmed' } },
      { id: both.body.reviews[0]?.id, state: { kind: 'requested' } },
    ]);
    expect(await n.listed()).toHaveLength(2);
  });

  it('いない人・無効になった人・自分が 1 人でもいれば、だれにも頼まずに 422 で、そのユーザー名を返す', async () => {
    const { user, note, received } = setup();
    const bob = await user('bob');
    await user('left', { disabled: true });
    const n = await note(BODY);
    expect(await n.ask(['bob', 'alice', 'left', 'nobody', 'nobody'])).toMatchObject({
      status: 422,
      body: { code: 'PEER_REVIEWERS_NOT_FOUND', data: { handles: ['alice', 'left', 'nobody'] } },
    });
    expect([await n.listed(), await received(bob.session)]).toEqual([[], []]);
  });

  it.each([
    ['だれも選ばない', { reviewers: [] }],
    ['人が多すぎる', { reviewers: Array.from({ length: PEER_REVIEWERS_MAX + 1 }, () => 'bob') }],
    ['空白だけの依頼文', { reviewers: ['bob'], message: ' \u200b' }],
    ['長すぎる依頼文', { reviewers: ['bob'], message: 'あ'.repeat(1001) }],
    ['知らない項目', { reviewers: ['bob'], note: 'x' }],
  ])('%s は、入力の誤りとして 400 で断る', async (_, { reviewers, ...more }) => {
    const { user, note } = setup();
    await user('bob');
    const n = await note(BODY);
    expect((await n.ask(reviewers, more)).status).toBe(400);
    expect(await n.listed()).toEqual([]);
  });

  it(`取り消していない依頼は、1 つのノートで ${PEER_REVIEWS_MAX} 件まで。取り消せば、また頼める`, async () => {
    const { user, note } = setup();
    const people = Array.from({ length: PEER_REVIEWERS_MAX }, (_, i) => `user-${i}`);
    for (const handle of people) await user(handle);
    const n = await note(BODY);
    for (let i = 0; i < PEER_REVIEWS_MAX / PEER_REVIEWERS_MAX; i++) {
      if (i > 0) await n.write({ markdown: `${i} 回目` });
      expect((await n.ask(people)).status).toBe(201);
    }
    await n.write({ markdown: '最後' });
    expect(await n.ask(['user-0'])).toMatchObject({
      status: 422,
      body: { code: 'TOO_MANY_PEER_REVIEWS' },
    });
    const all = await n.listed();
    expect(all).toHaveLength(PEER_REVIEWS_MAX);
    await n.cancel(all[0]?.id ?? '');
    expect((await n.ask(['user-0'])).status).toBe(201);
  });

  it('変換しきれない本文は、頼む前に断る', async () => {
    const { user, note } = setup();
    await user('bob');
    const url = `https://example.com/${'a'.repeat(100_000)}`;
    const n = await note(`[a]: ${url}\n\n# ${'[a] '.repeat(400)}`);
    expect(await n.ask(['bob'])).toMatchObject({
      status: 422,
      body: { code: 'BODY_TOO_COMPLEX' },
    });
    expect(await n.listed()).toEqual([]);
  });

  it('頼めるのも取り消せるのも持ち主だけ。共同編集者は一覧と差分を読め、ほかの人には、ないノートと同じに答える', async () => {
    const { user, note, send } = setup();
    const [, carol, dave] = [await user('bob'), await user('carol'), await user('dave')];
    const n = await note(BODY);
    await n.invite('carol');
    const id = await n.askOne('bob');

    expect(await n.ask(['bob'], {}, carol.session)).toMatchObject({
      status: 403,
      body: { code: 'FORBIDDEN' },
    });
    expect(await n.cancel(id, carol.session)).toMatchObject({
      status: 403,
      body: { code: 'FORBIDDEN' },
    });
    expect(await n.listed(carol.session)).toMatchObject([{ id, state: { kind: 'requested' } }]);
    const diff = `/peer-reviews/${id}/diff`;
    expect((await send(carol.session, `GET /notes/${n.id}${diff}`)).status).toBe(200);

    const answers = async (noteId: string) => [
      await send(dave.session, `POST /notes/${noteId}/peer-reviews`, { reviewers: ['bob'] }, 0),
      await send(dave.session, `GET /notes/${noteId}/peer-reviews`),
      await send(dave.session, `GET /notes/${noteId}${diff}`),
      await send(dave.session, `POST /notes/${noteId}/peer-reviews/${id}/cancel`, {}),
    ];
    const refused = await answers(n.id);
    expect(refused.map(({ status }) => status)).toEqual([404, 404, 404, 404]);
    expect(refused).toEqual(await answers(NOBODY));
    expect(await n.listed()).toMatchObject([{ id, state: { kind: 'requested' } }]);
  });

  it('どのスコープのトークンでも、頼む・取り消す・確認済みにすることはできない', async () => {
    const { user, note, confirm } = setup();
    const bob = await user('bob');
    const n = await note(BODY);
    const id = await n.askOne('bob');
    for (const scopes of [['notes:write', 'notes:suggest'], ['notes:read']] as TokenScope[][]) {
      for (const res of [
        await n.ask(['bob'], {}, n.alice.token(scopes)),
        await n.cancel(id, n.alice.token(scopes)),
        await confirm(bob.token(scopes), id),
      ]) {
        expect(res).toMatchObject({ status: 403, body: { code: 'FORBIDDEN' } });
      }
    }
    expect(await n.listed()).toMatchObject([{ id, state: { kind: 'requested' } }]);
  });
});

describe('頼まれた人の側（/api/v1/peer-reviews）', () => {
  it('頼んだあとで下書きの題・本文・公開の状態が変わっても、頼まれた人への応答はどれも変わらない。書き手の一覧は changed になり、差分を読める', async () => {
    const { user, note, read, received, send, suggest } = setup();
    const bob = await user('bob');
    const n = await note(BODY);
    const id = await n.askOne('bob');
    await suggest(bob.session, id, { original: 'の 20 を', replacement: 'の 22 を' });
    const seen = async () => [
      await read(bob.session, id),
      await received(bob.session),
      await send(bob.session, `GET /peer-reviews/${id}/diff?from=${id}`),
    ];
    const before = await seen();

    await n.write({ title: 'ひみつの題', markdown: 'ひみつの文' });
    await n.write({ markdown: 'ひみつの 2 つめの文' });
    expect(await seen()).toEqual(before);
    expect(JSON.stringify(before)).not.toContain(n.id);

    expect(await n.listed()).toMatchObject([{ id, version: 0, changed: true, openSuggestions: 1 }]);
    const diff = await send<{ lines: Json[] }>(
      n.alice.session,
      `GET /notes/${n.id}/peer-reviews/${id}/diff`,
    );
    expect(diff).toMatchObject({
      status: 200,
      body: {
        from: { version: 0, title: '環境構築' },
        to: { version: 2, title: 'ひみつの題' },
      },
    });
    expect(diff.body.lines).toContainEqual(
      expect.objectContaining({ op: 'insert', text: 'ひみつの 2 つめの文' }),
    );

    // 内容を変えずに元へ戻したら、変更なしに戻る
    await n.write({ title: '環境構築', markdown: BODY });
    expect(await n.listed()).toMatchObject([{ id, version: 0, changed: false }]);
  });

  it('頼み直すと、前の原稿と今度の原稿のどちらも読め、間の変わった所を比べられる。確認済みは、確認した原稿にだけ付く', async () => {
    const { user, note, read, send, confirm } = setup();
    const [bob, carol] = [await user('bob'), await user('carol')];
    const n = await note('一行目\n\n二行目\n');
    const first = await n.askOne('bob');
    const confirmed = await confirm(bob.session, first);
    expect(confirmed).toEqual({
      status: 200,
      body: {
        ...{ id: first, requester: person('alice'), version: 0, createdAt: time },
        state: { kind: 'confirmed', at: time },
      },
    });
    expect(await confirm(bob.session, first)).toEqual(confirmed);

    await n.write({ markdown: '一行目\n\n直した二行目\n' });
    const second = await n.askOne('bob');
    const others = await n.askOne('carol');
    expect(second).not.toBe(first);
    expect(await n.listed()).toMatchObject([
      { id: others, state: { kind: 'requested' } },
      { id: second, version: 1, state: { kind: 'requested' }, changed: false },
      { id: first, version: 0, state: confirmed.body.state, changed: true },
    ]);
    expect((await read(bob.session, second)).body).toMatchObject({
      markdown: '一行目\n\n直した二行目\n',
      others: [{ id: first, version: 0, title: '環境構築', state: { kind: 'confirmed' } }],
    });
    const between = (auth: Auth, to: string, from: string) =>
      send<{ lines: Json[] }>(auth, `GET /peer-reviews/${to}/diff?from=${from}`);
    const diff = await between(bob.session, second, first);
    expect(diff.body).toMatchObject({ from: { version: 0 }, to: { version: 1 } });
    expect(diff.body.lines.map(({ op, text }) => [op, text])).toEqual([
      ['equal', '一行目'],
      ['equal', ''],
      ['delete', '二行目'],
      ['insert', '直した二行目'],
      ['equal', ''],
    ]);

    // 片方でも自分のものでなければ、ない依頼と同じ
    const unknown = await between(bob.session, second, NOBODY);
    expect(unknown).toMatchObject({ status: 404, body: { code: 'PEER_REVIEW_NOT_FOUND' } });
    for (const [auth, to, from] of [
      [bob.session, second, others],
      [bob.session, others, second],
      [carol.session, others, first],
    ] as const) {
      expect(await between(auth, to, from)).toEqual(unknown);
    }
  });

  it('頼まれた本人でない人・取り消した・ゴミ箱・持ち主が代わった依頼は、どの操作でも、ない依頼・形の違う ID とまったく同じ 404', async () => {
    const { user, note, send, received, suggest, transfer } = setup();
    const [bob, carol] = [await user('bob'), await user('carol')];
    const admin = await user('admin', { role: 'admin' });
    await user('erin');
    /** 頼まれた人のすべての操作。案は、bob が先に返したもの */
    const answers = async (auth: Auth, id: string, suggestionId: string) => [
      await send(auth, `GET /peer-reviews/${id}`),
      await send(auth, `GET /peer-reviews/${id}/diff?from=${id}`),
      await send(auth, `POST /peer-reviews/${id}/suggestions`, { reason: '別の人' }),
      await send(auth, `POST /peer-reviews/${id}/suggestions`, { original: 'どこにもない' }),
      await send(auth, `POST /peer-reviews/${id}/suggestions/${suggestionId}/withdraw`, {}),
      await send(auth, `POST /peer-reviews/${id}/confirm`, {}),
    ];
    const refusals = await answers(bob.session, NOBODY, NOBODY);
    expect(refusals.map(({ status, body }) => [status, body.code])).toEqual([
      ...Array.from({ length: 3 }, () => [404, 'PEER_REVIEW_NOT_FOUND']),
      [400, 'BAD_REQUEST'],
      [404, 'SUGGESTION_NOT_FOUND'],
      [404, 'PEER_REVIEW_NOT_FOUND'],
    ]);
    expect(await answers(bob.session, 'x', 'x')).toEqual(refusals);

    const n = await note(BODY);
    await n.publish();
    await n.invite('carol');
    const id = await n.askOne('bob');
    const { body: own } = await suggest(bob.session, id, { reason: '返した案' });
    for (const auth of [carol.session, admin.session, n.alice.session]) {
      expect(await answers(auth, id, own.id)).toEqual(refusals);
      expect(await received(auth)).toEqual([]);
    }
    expect((await answers(bob.session, id, NOBODY)).map(({ status }) => status)).toEqual([
      200, 200, 201, 400, 404, 200,
    ]);

    await n.trash();
    expect(await answers(bob.session, id, own.id)).toEqual(refusals);
    expect(await received(bob.session)).toEqual([]);
    await n.restore();
    expect(await received(bob.session)).toMatchObject([{ id }]);

    const canceled = await n.askOne('carol');
    await n.cancel(canceled);
    expect(await answers(carol.session, canceled, NOBODY)).toEqual(refusals);
    expect(await received(carol.session)).toEqual([]);

    await transfer(n.alice, 'erin');
    expect(await answers(bob.session, id, own.id)).toEqual(refusals);
    expect(await received(bob.session)).toEqual([]);
  });

  it.each([
    [
      '公開していない変更のあるノート',
      async (n: { write: (to: Json) => Promise<void> }) => n.write({ markdown: '続き' }),
    ],
    ['公開したままのノート', async () => {}],
  ])('引き継いだ人には、前の持ち主が頼んだ依頼があることも見せない: %s', async (_, prepare) => {
    const { user, note, transfer, send } = setup();
    const [, erin] = [await user('bob'), await user('erin')];
    const n = await note(BODY);
    await n.publish();
    const id = await n.askOne('bob');
    await prepare(n);
    await transfer(n.alice, 'erin');
    const notes = (await send<{ notes: { id: string }[] }>(erin.session, 'GET /me/notes')).body;
    for (const noteId of [n.id, ...notes.notes.map((one) => one.id)]) {
      const listed = await send(erin.session, `GET /notes/${noteId}/peer-reviews`);
      expect([JSON.stringify(listed.body).includes(id), listed.body.reviews ?? []]).toEqual([
        false,
        [],
      ]);
      expect(
        (await send(erin.session, `GET /notes/${noteId}/peer-reviews/${id}/diff`)).body,
      ).toEqual(
        (await send(erin.session, `GET /notes/${noteId}/peer-reviews/${NOBODY}/diff`)).body,
      );
    }
  });

  it('取り消しは何度送っても同じ結果で、確認した日時と、返ってきた案は残る。書き手は取り消したあとも差分を読める', async () => {
    const { user, note, confirm, suggest, read, send } = setup();
    const bob = await user('bob');
    const n = await note(BODY);
    const id = await n.askOne('bob');
    await suggest(bob.session, id, { reason: '22 が要る' });
    const confirmed = await confirm(bob.session, id);
    const canceled = await n.cancel(id);
    expect(canceled).toMatchObject({
      status: 200,
      body: { id, state: { kind: 'canceled', at: time, confirmedAt: confirmed.body.state.at } },
    });
    expect(await n.cancel(id)).toEqual(canceled);
    expect((await read(bob.session, id)).status).toBe(404);
    expect(await n.listed()).toMatchObject([{ id, openSuggestions: 1 }]);
    expect(await n.suggested()).toMatchObject([{ reason: '22 が要る', status: 'open' }]);
    expect((await send(n.alice.session, `GET /notes/${n.id}/peer-reviews/${id}/diff`)).status).toBe(
      200,
    );
    // 頼み直せば、新しい依頼になる
    expect(await n.askOne('bob')).not.toBe(id);
  });
});

describe('原稿へのコメントと修正提案（/api/v1/peer-reviews/{reviewId}/suggestions）', () => {
  it('コメントと修正提案は、確認を頼んだ人の案として書き手の一覧に並ぶ。コードの中は読むだけの指摘になり、文字だけの所は下書きに入れられる。非公開のノートでも入れられる', async () => {
    const { user, note, suggest, send, read } = setup();
    const bob = await user('bob');
    const n = await note(BODY, { visibility: 'private' });
    const id = await n.askOne('bob');
    const around = { prefix: 'Node.js', suffix: '入れます' };
    const sent = [
      { original: 'の 20 を', around, replacement: 'の 22 を' },
      { original: 'pnpm@8', replacement: 'pnpm@10', reason: '8 では動かない' },
      { original: '準備', reason: '何の準備か分からない' },
      { reason: '全体に分かりやすい' },
    ];
    const returned = [];
    for (const one of sent) {
      const { status, body } = await suggest(bob.session, id, one);
      expect({ status, body }).toEqual({
        status: 201,
        body: {
          ...{ id: expect.any(String), status: 'open', original: one.original ?? null },
          ...{ replacement: one.replacement ?? null, reason: one.reason ?? null },
          ...{ byAgent: false, createdAt: time, closedAt: null, reply: null },
        },
      });
      returned.push(body);
    }
    expect((await read(bob.session, id)).body.suggestions).toEqual(returned);

    const origin = {
      ...{ kind: 'peer', displayName: 'bob さん', reviewId: id, baseVersion: 0, byAgent: false },
    };
    const list = await n.suggested();
    expect(list).toMatchObject([
      { origin, state: 'ready', own: false, content: { kind: 'text', headingText: '準備' } },
      { origin, state: null, content: { kind: 'remark', replacement: 'pnpm@10' } },
      { origin, state: null, content: { kind: 'remark', original: '準備', replacement: null } },
      { origin, state: null, content: { kind: 'remark', original: null, replacement: null } },
    ]);

    const decide = (i: number, action: string, body: Json) =>
      send(
        n.alice.session,
        `POST /notes/${n.id}/edit-suggestions/${list[i]?.id}/${action}`,
        body,
        action === 'apply' ? 0 : undefined,
      );
    expect(await decide(0, 'apply', {})).toMatchObject({
      status: 200,
      body: { draft: { version: 1, markdown: BODY.replace('20', '22') } },
    });
    expect((await decide(1, 'close', { outcome: 'handled' })).status).toBe(200);
    expect((await decide(2, 'close', { outcome: 'declined', reply: '題で分かる' })).status).toBe(
      200,
    );

    // 送った人に返すのは、自分の書いた内容と結果と返事だけ。入れた下書きの version などは返さない
    const { body } = await read(bob.session, id);
    expect(body.suggestions.map(({ status, reply }) => [status, reply])).toEqual([
      ['open', null],
      ['declined', '題で分かる'],
      ['handled', null],
      ['applied', null],
    ]);
    for (const one of body.suggestions) {
      expect(Object.keys(one).toSorted()).toEqual(Object.keys(returned[0] ?? {}).toSorted());
    }
  });

  it('応答が届かずに送り直しても増えない。見送られた案は同じものを返し、取り下げた案はまた送れる。決まった案は取り下げられない', async () => {
    const { user, note, suggest, withdraw, send } = setup();
    const bob = await user('bob');
    const n = await note(BODY);
    const id = await n.askOne('bob');
    const first = await suggest(bob.session, id, { reason: '22 が要る' });
    expect(await suggest(bob.session, id, { reason: '22 が要る' })).toEqual(first);

    const withdrawn = await withdraw(bob.session, id, first.body.id);
    expect(withdrawn).toMatchObject({
      status: 200,
      body: { id: first.body.id, status: 'withdrawn', closedAt: time },
    });
    expect(await withdraw(bob.session, id, first.body.id)).toEqual(withdrawn);
    const second = await suggest(bob.session, id, { reason: '22 が要る' });
    expect(second.body.id).not.toBe(first.body.id);

    const url = `POST /notes/${n.id}/edit-suggestions/${second.body.id}/close`;
    await send(n.alice.session, url, { outcome: 'declined', reply: '20 でよい' });
    const declined = { id: second.body.id, status: 'declined', reply: '20 でよい' };
    expect(await suggest(bob.session, id, { reason: '22 が要る' })).toMatchObject({
      status: 201,
      body: declined,
    });
    expect(await withdraw(bob.session, id, second.body.id)).toMatchObject({
      status: 409,
      body: { code: 'SUGGESTION_CLOSED', data: { suggestion: declined } },
    });
    expect(await n.suggested()).toEqual([]);
  });

  it.each([
    ['何も書かない', {}],
    ['文を指すだけ', { original: '準備' }],
    ['直す文を指さない', { replacement: '22' }],
    ['指す文がないのに前後を付ける', { around: { prefix: '', suffix: '' }, reason: '理由' }],
    ['同じ文に直す', { original: '準備', replacement: '準備' }],
    ['見えない字だけの文', { original: '\u200b', reason: '理由' }],
    ['見えない字だけに直す', { original: '準備', replacement: ' ' }],
    ['向きを変える字を入れる', { original: '準備', replacement: '準\u202e備' }],
    ['長すぎる文', { original: 'あ'.repeat(2001), reason: '理由' }],
    ['長すぎるコメント', { reason: 'あ'.repeat(2001) }],
    ['知らない項目', { reason: '理由', status: 'applied' }],
  ])('%s は、入力の誤りとして 400 で断る', async (_, body) => {
    const { user, note, suggest } = setup();
    const bob = await user('bob');
    const n = await note(BODY);
    expect((await suggest(bob.session, await n.askOne('bob'), body)).status).toBe(400);
    expect(await n.suggested()).toEqual([]);
  });

  it('原稿のどこにもない文は 422。いまの下書きにあっても、下書きにあることは教えない', async () => {
    const { user, note, suggest } = setup();
    const bob = await user('bob');
    const n = await note('原稿の文');
    const id = await n.askOne('bob');
    await n.write({ markdown: 'ひみつの文' });
    for (const original of ['ひみつの文', 'どこにもない文']) {
      for (const around of [null, { prefix: '', suffix: '' }]) {
        expect(await suggest(bob.session, id, { original, around, reason: '理由' })).toMatchObject({
          status: 422,
          body: { code: 'TEXT_NOT_FOUND' },
        });
      }
    }
    expect(await n.suggested()).toEqual([]);
  });

  it('トークンは、読むのに notes:read、案を返すのと取り下げるのに notes:suggest が要り、返した案は AI からのものと示す', async () => {
    const { user, note, read, received, suggest, withdraw } = setup();
    const bob = await user('bob');
    const n = await note(BODY);
    const id = await n.askOne('bob');
    const [reader, sender] = [bob.token(['notes:read']), bob.token(['notes:suggest'])];
    expect((await read(reader, id)).status).toBe(200);
    expect(await received(reader)).toHaveLength(1);
    expect((await suggest(reader, id, { reason: '理由' })).status).toBe(403);
    const { status, body } = await suggest(sender, id, { reason: 'AI の理由' });
    expect([status, body.byAgent]).toEqual([201, true]);
    expect((await withdraw(reader, id, body.id)).status).toBe(403);
    expect(await n.suggested()).toMatchObject([{ origin: { kind: 'peer', byAgent: true } }]);
    // 本人が手で返した案を、AI は取り下げられない
    const byHand = await suggest(bob.session, id, { reason: '手の理由' });
    expect((await withdraw(sender, id, byHand.body.id)).status).toBe(404);
    expect((await withdraw(sender, id, body.id)).status).toBe(200);
    // 案を返しても、確認済みにはならない
    expect(await n.listed()).toMatchObject([{ id, state: { kind: 'requested' } }]);
  });

  it('頼まれた共同編集者は、自分の返した案を、画面のログインでも自分では決められない', async () => {
    const { user, note, suggest, send } = setup();
    const bob = await user('bob');
    const n = await note(BODY);
    await n.invite('bob');
    const id = await n.askOne('bob');
    for (const auth of [bob.session, bob.token(['notes:suggest'])]) {
      const text = `の ${Object.keys(auth)[0]} を`;
      const { body } = await suggest(auth, id, { original: 'の 20 を', replacement: text });
      const url = `POST /notes/${n.id}/edit-suggestions/${body.id}`;
      expect((await send(bob.session, `${url}/apply`, {}, 0)).status).toBe(403);
      expect((await send(bob.session, `${url}/close`, { outcome: 'declined' })).status).toBe(403);
    }
    const list = await send<{ suggestions: Json[] }>(
      bob.session,
      `GET /notes/${n.id}/edit-suggestions`,
    );
    expect(list.body.suggestions.map(({ own }) => own)).toEqual([true, true]);
    expect((await n.draft()).version).toBe(0);
  });
});

describe('原稿の添付ファイル', () => {
  /** 1×1 の PNG */
  const PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
    'base64',
  );

  /** alice が上げた画像・PDF・HTML を本文に書いたノートと、それぞれの、小さくした写真・表紙・枠まで含めた開き方 */
  async function shared() {
    const s = setup();
    const { app, storage, attachments, shared } = s;
    const upload = async (auth: Auth, name: string, type: string, content: BlobPart) => {
      const form = new FormData();
      form.append('file', new File([content], name, { type }));
      const res = await app.request('/api/v1/attachments', {
        ...{ method: 'POST', headers: auth, body: form },
      });
      expect(res.status).toBe(201);
      return (await res.json()) as { id: string; url: string };
    };
    const n = await s.note('まだ');
    await n.publish();
    const image = await upload(n.alice.session, 'a.png', 'image/png', PNG);
    const pdf = await upload(n.alice.session, 'b.pdf', 'application/pdf', '%PDF-1.7\n');
    const html = await upload(n.alice.session, 'c.html', 'text/html', '<!doctype html><p>本文</p>');
    const contentType = 'image/webp' as const;
    const cover = { storageKey: 'cover.webp', contentType, width: 1, height: 1 };
    await storage.put(cover.storageKey, Uint8Array.from([1]), cover.contentType);
    const at = shared.clock.now();
    await attachments.saveContent(
      pdf.id,
      { status: 'read', text: '中身', pdf: { pageCount: 1, cover } },
      at,
    );
    await attachments.storageCleanups.reserve('small.webp', at);
    await storage.put('small.webp', Uint8Array.from([2]), 'image/webp');
    await attachments.saveSmallImage(image.id, { ...cover, storageKey: 'small.webp' }, at);
    const paths = [
      image.url,
      `${image.url}?variant=small`,
      `/api/v1/attachments/${image.id}`,
      pdf.url,
      `${pdf.url}?variant=cover`,
      `/api/v1/attachments/${pdf.id}/text`,
      html.url,
      `/html/${html.id}`,
    ];
    /** 開けなかったもの */
    const refused = async (auth: Auth) => {
      const failed = [];
      for (const path of paths) {
        const res = await app.request(path, { headers: { ...auth, 'sec-fetch-dest': 'iframe' } });
        await res.arrayBuffer();
        if (res.status !== 200) failed.push([path, res.status]);
      }
      return failed;
    };
    const none = paths.map((path) => [path, 404]);
    await n.write({ markdown: `![](${image.url})\n\n[b](${pdf.url})\n\n[c](${html.url})\n` });
    return { ...s, n, upload, refused, none };
  }

  it('頼まれた人だけが、本体・小さくした写真・表紙・取り出した文字・HTML の枠まで開ける。取り消すと、どれもすぐに開けなくなる', async () => {
    const { user, n, refused, none, send, app } = await shared();
    const [bob, carol] = [await user('bob'), await user('carol')];
    const admin = await user('admin', { role: 'admin' });
    expect(await refused(bob.session)).toEqual(none);
    const id = await n.askOne('bob');
    expect(await refused(bob.session)).toEqual([]);
    expect(await refused(carol.session)).toEqual(none);
    expect(await refused(admin.session)).toEqual(none);

    // 読めるうちに作ったダウンロード用の一時 URL も、取り消したら使えない
    const ai = bob.token(['notes:read']);
    const { url } = (await send<{ url: string }>(ai, 'POST /download-urls', { path: none[0]?.[0] }))
      .body;
    const download = async () => {
      const res = await app.request(new URL(url).pathname);
      await res.arrayBuffer();
      return res.status;
    };
    expect(await download()).toBe(200);
    await n.cancel(id);
    expect(await refused(bob.session)).toEqual(none);
    expect(await download()).toBe(404);
  });

  it('ゴミ箱に移している間は開けず、戻すと開ける。下書きから外しても原稿にあれば開け、持ち主が代わると開けない', async () => {
    const { user, n, refused, none, transfer } = await shared();
    const bob = await user('bob');
    await user('erin');
    await n.askOne('bob');
    await n.write({ markdown: '外した' });
    expect(await refused(bob.session)).toEqual([]);
    await n.trash();
    expect(await refused(bob.session)).toEqual(none);
    await n.restore();
    expect(await refused(bob.session)).toEqual([]);
    // 公開していない変更が残っていると、依頼はその変更と一緒に前の持ち主に残る。公開中の版と同じ下書きに戻して引き継ぐ
    await n.write({ markdown: 'まだ' });
    await transfer(n.alice, 'erin');
    expect(await refused(bob.session)).toEqual(none);
  });

  it('見せるのは、原稿に書いた人が自分で上げたファイルだけ。ほかの人のファイルの ID を書いても、頼んだあとで下書きに足しても見せない', async () => {
    const { user, n, upload, app } = await shared();
    const [bob, carol] = [await user('bob'), await user('carol')];
    const theirs = await upload(carol.session, 'x.png', 'image/png', PNG);
    const later = await upload(n.alice.session, 'y.png', 'image/png', PNG);
    await n.write({ markdown: `![](${theirs.url})` });
    await n.askOne('bob');
    await n.write({ markdown: `![](${later.url})` });
    for (const { url } of [theirs, later]) {
      const res = await app.request(url, { headers: bob.session });
      expect([url, res.status]).toEqual([url, 404]);
    }
  });
});

it('依頼も原稿も案も、検索・フィード・変更の一覧・書き出しに出ず、公開中のノートの読む側の応答を変えない', async () => {
  const { user, note, send, suggest, confirm, deliver, app } = setup();
  const [bob, carol] = [await user('bob'), await user('carol')];
  const n = await note('公開した文');
  await n.publish();
  await n.write({ title: 'ひみつの題', markdown: 'ひみつの原稿' });
  await deliver();
  const exported = async (auth: Auth) => {
    const res = await app.request('/api/v1/me/notes.zip', {
      method: 'POST',
      headers: { ...auth, 'content-type': 'application/x-www-form-urlencoded' },
      body: 'mode=all',
    });
    return [...readZip(await res.arrayBuffer()).keys()];
  };
  const seen = async () => {
    const answers: unknown[] = [];
    for (const { session } of [bob, carol]) {
      for (const path of [
        '/changes',
        '/feed',
        '/notes',
        '/search?q=ひみつ',
        '/search?q=公開した文',
        '/me/notes',
        `/notes/${n.id}`,
        `/notes/${n.id}/revisions`,
      ]) {
        answers.push(await send(session, `GET ${encodeURI(path)}`));
      }
      answers.push(await exported(session));
    }
    return answers;
  };
  const before = await seen();

  const id = await n.askOne('bob');
  await suggest(bob.session, id, { original: 'ひみつの原稿', reason: 'ひみつのコメント' });
  await confirm(bob.session, id);
  await deliver();
  expect(await seen()).toEqual(before);
  expect(JSON.stringify(before)).not.toContain('ひみつの');
});
