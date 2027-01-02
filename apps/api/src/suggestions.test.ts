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
import { seenTarget } from './testing.js';

const SESSION_COOKIE = '__Host-knowledge-session';
const markdown = new WorkerMarkdownRenderer({ threads: 1 });
afterAll(() => markdown.close());

type Auth = Record<string, string>;
interface Suggestion {
  id: string;
  status: string;
  state?: string | null;
  content: { original: string; replacement: string };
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

  /** 1 人のユーザー。token は呼ぶたびに別のトークンを作る */
  const user = async (handle: string, role: 'member' | 'admin' = 'member') => {
    const userId = users.insert({ handle, displayName: `${handle} さん`, role });
    const expiresAt = new Date(now.getTime() + 7 * 86_400_000);
    const session: Auth = {
      cookie: `${SESSION_COOKIE}=${await sessions.create({ userId, expiresAt, confirmedAt: now })}`,
    };
    const token = (scopes: TokenScope[] = ['notes:suggest']): Auth => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId, scopes, expiresAt: null, revokedAt: null });
      return { authorization: `Bearer ${secret}` };
    };
    return { session, token };
  };

  const send = async <T = Record<string, unknown>>(
    auth: Auth,
    operation: string,
    body?: unknown,
    version?: number,
  ) => {
    // 要求ごとに時刻を進め、書いたら更新日時が変わるようにする
    now = new Date(now.getTime() + 1000);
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

  /** alice のノート。suggest は、読み直した下書きの version を付けて登録する */
  const note = async (body: string, { published = false } = {}) => {
    const alice = await user('alice');
    const created = await send<{ id: string }>(alice.session, 'POST /notes', {
      title: '題',
      markdown: body,
    });
    const { id } = created.body;
    if (published) {
      const target = JSON.parse(await seenTarget(app, id, alice.session));
      expect((await send(alice.session, `POST /notes/${id}/publish`, target, 0)).status).toBe(200);
    }
    const draft = async () =>
      (
        await send<{ version: number; markdown: string; updatedAt: string }>(
          alice.session,
          `GET /notes/${id}/draft`,
        )
      ).body;
    const ai = alice.token();
    const suggest = async (original: string, replacement: string, more = {}, by = ai) =>
      send<Suggestion>(
        by,
        `POST /notes/${id}/edit-suggestions`,
        { original, replacement, reason: '読みやすくする', ...more },
        (await draft()).version,
      );
    const write = async (text: string, by = alice.session) =>
      send(by, `PATCH /notes/${id}`, { markdown: text }, (await draft()).version);
    const list = async (auth: Auth, query = '') =>
      (
        await send<{ version: number; suggestions: Suggestion[] }>(
          auth,
          `GET /notes/${id}/edit-suggestions${query}`,
        )
      ).body;
    const act = (auth: Auth, suggestionId: string, action: string, body?: unknown, v?: number) =>
      send(auth, `POST /notes/${id}/edit-suggestions/${suggestionId}/${action}`, body, v);
    const apply = async (suggestionId: string, by = alice.session) =>
      act(by, suggestionId, 'apply', {}, (await draft()).version);
    return { id, alice, ai, draft, suggest, write, list, act, apply };
  };
  /** by が公開した、手順が 1 つのノート */
  const published = async (by: Auth, title: string, evidence: string) => {
    const markdown = `# 手順\n\n${evidence}\n`;
    const { body } = await send<{ id: string }>(by, 'POST /notes', { title, markdown });
    const seen = JSON.parse(await seenTarget(app, body.id, by));
    expect((await send(by, `POST /notes/${body.id}/publish`, seen, 0)).status).toBe(200);
    return body.id;
  };
  return { app, user, send, note, published, events: notes.events };
}

const BODY = '# 準備\n\n鍵をを用意する。\n\n# 手順\n\n鍵を回す。\n';

describe('下書きへの修正提案（/api/v1/notes/{id}/edit-suggestions）', () => {
  it('トークンが登録しても下書きは変わらず、書き手が入れると、その 1 か所だけが下書きで変わる', async () => {
    const { note, send } = setup();
    const n = await note(BODY, { published: true });
    const before = await n.draft();
    const about = { category: 'typo', priority: 'high', evidence: '用語集' };
    const created = await n.suggest('をを', 'を', about);
    expect(created).toEqual({
      status: 201,
      body: {
        id: expect.any(String),
        status: 'open',
        content: {
          kind: 'text',
          headingText: '準備',
          paragraph: '鍵をを用意する。',
          start: 1,
          original: 'をを',
          replacement: 'を',
        },
        reason: '読みやすくする',
        ...about,
        origin: { kind: 'token', tokenName: 'テスト用', baseVersion: 0 },
        createdAt: expect.any(String),
        closedAt: null,
        reply: null,
        appliedVersion: null,
      },
    });
    expect(await n.draft()).toEqual({ ...before, openSuggestions: 1 });
    expect(await n.list(n.alice.session)).toEqual({
      version: 0,
      suggestions: [
        { ...created.body, own: false, state: 'ready', at: BODY.indexOf('をを'), relation: null },
      ],
    });

    const applied = await n.apply(created.body.id);
    expect(applied).toMatchObject({
      status: 200,
      body: {
        suggestion: { id: created.body.id, status: 'applied', appliedVersion: 1 },
        draft: { version: 1, markdown: BODY.replace('をを', 'を'), hasUnpublishedChanges: true },
      },
    });
    expect(await n.draft()).toMatchObject(applied.body.draft as object);
    // 公開はしない
    const { body: read } = await send(n.alice.session, `GET /notes/${n.id}?format=markdown`);
    expect(read).toMatchObject({ markdown: BODY });
    // 応答だけが届かずに送り直しても、書き直さない
    const again = await n.apply(created.body.id);
    expect(again).toEqual(applied);
  });

  it('登録できるのは notes:suggest のトークンだけで、そのトークンは下書きを読めるが書けない', async () => {
    const { note, send } = setup();
    const n = await note(BODY);
    for (const scope of ['notes:read', 'notes:draft', 'notes:write'] as const) {
      expect((await n.suggest('をを', 'を', {}, n.alice.token([scope]))).status, scope).toBe(403);
    }
    expect((await n.suggest('をを', 'を', {}, n.alice.session)).status).toBe(403);
    expect((await send(n.ai, `GET /notes/${n.id}/draft`)).status).toBe(200);
    expect((await n.write('書き換え', n.ai)).status).toBe(403);
    expect((await n.list(n.alice.session)).suggestions).toEqual([]);
  });

  it('下書きに入れるか見送るかを決められるのは、画面のログインだけ', async () => {
    const { note } = setup();
    const n = await note(BODY);
    const { id } = (await n.suggest('をを', 'を')).body;
    const strong = n.alice.token(['notes:write', 'notes:suggest']);
    for (const auth of [n.ai, strong]) {
      expect((await n.act(auth, id, 'apply', {}, 0)).status).toBe(403);
      expect((await n.act(auth, id, 'close', { outcome: 'declined' })).status).toBe(403);
    }
    expect((await n.act(n.alice.session, id, 'withdraw')).status).toBe(403);
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([{ status: 'open' }]);
  });

  it('画面から、notes:suggest のトークンを発行して使える', async () => {
    const { note, send } = setup();
    const n = await note(BODY);
    const issued = await send<{ secret: string }>(n.alice.session, 'POST /me/tokens', {
      name: '校正',
      scopes: ['notes:suggest'],
      expiresInDays: 90,
    });
    expect(issued.status).toBe(201);
    const ai = { authorization: `Bearer ${issued.body.secret}` };
    expect(await n.suggest('をを', 'を', {}, ai)).toMatchObject({
      status: 201,
      body: { origin: { tokenName: '校正' } },
    });
  });

  it('読んだあとに下書きが変わっていたら、登録せずに 409 で、いまの下書きを添える。version がなければ 428', async () => {
    const { note, send } = setup();
    const n = await note(BODY);
    await n.write(`${BODY}\n追記\n`);
    const input = { original: 'をを', replacement: 'を', reason: '重なっている' };
    const path = `POST /notes/${n.id}/edit-suggestions`;
    expect(await send(n.ai, path, input, 0)).toMatchObject({
      status: 409,
      body: { code: 'CONFLICT', data: { current: { version: 1 } } },
    });
    expect(await send(n.ai, path, input)).toMatchObject({
      status: 428,
      body: { code: 'PRECONDITION_REQUIRED' },
    });
    expect((await n.list(n.alice.session)).suggestions).toEqual([]);
  });

  it('絵文字の片方だけを直す修正提案は、保存できない文字として断る', async () => {
    const { note } = setup();
    const n = await note('😀です\n');
    expect(await n.suggest('\uDE00', 'x')).toMatchObject({
      status: 400,
      body: { code: 'BAD_REQUEST', data: { issues: [{ path: ['body', 'original'] }] } },
    });
    expect((await n.list(n.alice.session)).suggestions).toEqual([]);
  });

  it('確かめた下書きの version が古ければ、下書きに入れずに 409 で、いまの下書きを添える。version がなければ 428', async () => {
    const { note } = setup();
    const n = await note(BODY);
    const { id } = (await n.suggest('をを', 'を')).body;
    const written = `${BODY}\n追記\n`;
    await n.write(written);
    expect(await n.act(n.alice.session, id, 'apply', {}, 0)).toMatchObject({
      status: 409,
      body: { code: 'CONFLICT', data: { current: { version: 1, markdown: written } } },
    });
    expect(await n.act(n.alice.session, id, 'apply', {})).toMatchObject({ status: 428 });
    expect((await n.draft()).markdown).toBe(written);
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([
      { status: 'open', state: 'ready' },
    ]);
  });

  it.each([
    ['ない見出し', { heading: 'ない' }, 'をを', 'を', 404, 'HEADING_NOT_FOUND'],
    ['ない文', {}, '錠前', 'を', 422, 'TEXT_NOT_FOUND'],
    ['2 か所にある文', {}, '鍵を', '鍵', 422, 'TEXT_NOT_UNIQUE'],
    ['見出しの文', {}, '準備', '支度', 422, 'ORIGINAL_NOT_PLAIN'],
    ['リンクになる文', {}, 'をを', '[を](/)', 422, 'REPLACEMENT_NOT_PLAIN'],
  ])('%s は、理由の分かる code で断る', async (_, more, original, replacement, status, code) => {
    const { note } = setup();
    const n = await note(BODY);
    expect(await n.suggest(original, replacement, more)).toMatchObject({ status, body: { code } });
    expect((await n.list(n.alice.session)).suggestions).toEqual([]);
  });

  it('長すぎる段落と、変換しきれない本文は断る', async () => {
    const { note } = setup();
    const long = await note(`誤字${'あ'.repeat(10_000)}`);
    expect(await long.suggest('誤字', '正しい字')).toMatchObject({
      status: 422,
      body: { code: 'PARAGRAPH_TOO_LONG' },
    });
    const url = `https://example.com/${'a'.repeat(100_000)}`;
    const heavy = await note(`[a]: ${url}\n\n# ${'[a] '.repeat(400)}\n\n誤字`);
    expect(await heavy.suggest('誤字', '正しい字')).toMatchObject({
      status: 422,
      body: { code: 'PARAGRAPHS_UNAVAILABLE' },
    });
  });

  it.each([
    ['改行のある原文', { original: 'を\nを' }],
    ['改行のある文', { replacement: 'を\rを' }],
    ['空白だけの文', { replacement: ' \u200b　' }],
    ['空の文', { replacement: '' }],
    ['同じ文', { replacement: 'をを' }],
    ['長すぎる文', { replacement: 'あ'.repeat(1001) }],
    ['文字の向きを変える文字', { replacement: 'を\u202e' }],
    ['空白だけの理由', { reason: ' ' }],
    ['長すぎる理由', { reason: 'あ'.repeat(501) }],
    ['長すぎる根拠', { evidence: 'あ'.repeat(501) }],
    ['知らない種類', { category: 'spam' }],
    ['出した人の申告', { origin: { kind: 'token', tokenName: 'ほかの人' } }],
  ])('%s は、入力の誤りとして 400 で断る', async (_, more) => {
    const { note } = setup();
    const n = await note(BODY);
    expect((await n.suggest('をを', 'を', more)).status).toBe(400);
    expect((await n.list(n.alice.session)).suggestions).toEqual([]);
  });

  it('同じトークンの同じ案は重ねず、見送った案もまた出さない。取り下げた案だけは、また出せる', async () => {
    const { note } = setup();
    const n = await note(BODY);
    const first = await n.suggest('をを', 'を');
    expect(await n.suggest('をを', 'を', { reason: '言い直し' })).toEqual(first);
    const other = await n.suggest('をを', 'を', {}, n.alice.token());
    expect(other.body.id).not.toBe(first.body.id);

    await n.act(n.alice.session, first.body.id, 'close', { outcome: 'declined' });
    expect((await n.suggest('をを', 'を')).body).toMatchObject({
      id: first.body.id,
      status: 'declined',
    });
    const taken = await n.suggest('をを', 'に');
    await n.act(n.ai, taken.body.id, 'withdraw');
    const again = await n.suggest('をを', 'に');
    expect(again.body).toMatchObject({ status: 'open' });
    expect(again.body.id).not.toBe(taken.body.id);
  });

  it('まだ決めていない案は 100 件まで', async () => {
    const { note } = setup();
    const n = await note(BODY);
    for (let i = 0; i < 100; i++) {
      expect((await n.suggest('をを', `を${i}`)).status).toBe(201);
    }
    expect(await n.suggest('をを', 'を')).toMatchObject({
      status: 422,
      body: { code: 'TOO_MANY_SUGGESTIONS' },
    });
    // 送り直しは、上限に達していても通る
    expect((await n.suggest('をを', 'を0')).status).toBe(201);
    expect((await n.list(n.alice.session)).suggestions).toHaveLength(100);
  });

  it('一覧は、画面のログインにはすべてを、トークンには自分が出したものだけを返す。閉じた案は status=all のときだけ', async () => {
    const { note, send } = setup();
    const n = await note(BODY);
    const other = n.alice.token();
    const mine = (await n.suggest('をを', 'を')).body.id;
    const closed = (await n.suggest('をを', 'に')).body.id;
    const theirs = (await n.suggest('回す', '回します', {}, other)).body.id;
    await n.act(n.ai, closed, 'withdraw');
    const shown = async (auth: Auth, query = '') =>
      (await n.list(auth, query)).suggestions.map(({ id, status, state }) => [id, status, state]);
    expect(await shown(n.alice.session)).toEqual([
      [mine, 'open', 'ready'],
      [theirs, 'open', 'ready'],
    ]);
    expect(await shown(n.alice.session, '?status=all')).toEqual([
      [mine, 'open', 'ready'],
      [theirs, 'open', 'ready'],
      [closed, 'withdrawn', null],
    ]);
    expect(await shown(other, '?status=all')).toEqual([[theirs, 'open', 'ready']]);
    expect(await shown(n.ai)).toEqual([[mine, 'open', 'ready']]);
    // 読む画面に出す件数
    const count = async (auth: Auth) =>
      (await send<{ openSuggestions: number }>(auth, `GET /notes/${n.id}/draft`)).body
        .openSuggestions;
    expect([await count(n.alice.session), await count(other), await count(n.ai)]).toEqual([
      2, 1, 1,
    ]);
  });

  it('案を出したあとで段落が変わると needs_review になり、入れようとしても 409 で何も書かない', async () => {
    const { note } = setup();
    const n = await note(BODY);
    const { id } = (await n.suggest('をを', 'を')).body;
    const changed = BODY.replace('用意する', '用意します');
    await n.write(changed);
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([
      { state: 'needs_review', at: null },
    ]);
    expect(await n.apply(id)).toMatchObject({
      status: 409,
      body: { code: 'SUGGESTION_OUTDATED', data: { reason: 'changed' } },
    });
    const twice = `${BODY}\n${BODY}`;
    await n.write(twice);
    expect(await n.apply(id)).toMatchObject({
      status: 409,
      body: { code: 'SUGGESTION_OUTDATED', data: { reason: 'ambiguous' } },
    });
    expect(await n.draft()).toMatchObject({ version: 2, markdown: twice });
    // 書き手が別の形で直したことにして閉じられる
    expect(await n.act(n.alice.session, id, 'close', { outcome: 'handled' })).toMatchObject({
      status: 200,
      body: { status: 'handled', appliedVersion: null },
    });
  });

  it('閉じた案は、同じ閉じ方の送り直しには同じ案を返し、違う閉じ方には 409 でいまの案を添える', async () => {
    const { note } = setup();
    const n = await note(BODY);
    const { id } = (await n.suggest('をを', 'を')).body;
    const declined = await n.act(n.alice.session, id, 'close', { outcome: 'declined' });
    expect(declined).toMatchObject({ status: 200, body: { status: 'declined' } });
    expect(await n.act(n.alice.session, id, 'close', { outcome: 'declined' })).toEqual(declined);
    const refused = {
      status: 409,
      body: { code: 'SUGGESTION_CLOSED', data: { suggestion: declined.body } },
    };
    expect(await n.act(n.alice.session, id, 'close', { outcome: 'handled' })).toMatchObject(
      refused,
    );
    expect(await n.act(n.ai, id, 'withdraw')).toMatchObject(refused);
    expect(await n.apply(id)).toMatchObject(refused);
    expect(await n.draft()).toMatchObject({ version: 0, markdown: BODY });
  });

  it('見送るときだけ返事を書ける。同じ返事の送り直しには同じ案を、違う返事には 409 で残っている案を返す', async () => {
    const { note } = setup();
    const n = await note(BODY);
    const { id } = (await n.suggest('をを', 'を')).body;
    const close = (body: object) => n.act(n.alice.session, id, 'close', body);
    for (const refused of [
      { outcome: 'handled', reply: '直した' },
      { outcome: 'declined', reply: ' ' },
      { outcome: 'declined', reply: 'あ'.repeat(501) },
      { outcome: 'declined', reply: '向きを\u202e変える' },
    ]) {
      expect((await close(refused)).status).toBe(400);
    }
    const declined = await close({ outcome: 'declined', reply: ' 用語集に合わせています ' });
    expect(declined).toMatchObject({
      status: 200,
      body: { status: 'declined', reply: '用語集に合わせています' },
    });
    expect(await close({ outcome: 'declined', reply: '用語集に合わせています' })).toEqual(declined);
    for (const other of [{ outcome: 'declined' }, { outcome: 'declined', reply: '別の返事' }]) {
      expect(await close(other)).toMatchObject({
        status: 409,
        body: { code: 'SUGGESTION_CLOSED', data: { suggestion: declined.body } },
      });
    }
  });

  it('ほかの人が編集している間は、下書きに入れられないが、見送れる', async () => {
    const { note, user, send } = setup();
    const n = await note(BODY, { published: true });
    const bob = await user('bob');
    const added = await send(n.alice.session, `PUT /notes/${n.id}/co-editors/bob`, {});
    expect(added.status).toBe(200);
    const { id } = (await n.suggest('をを', 'を')).body;
    expect((await n.write(`${BODY}\n追記\n`, bob.session)).status).toBe(200);
    expect(await n.apply(id)).toMatchObject({
      status: 409,
      body: { code: 'NOTE_BEING_EDITED', data: { current: { version: 1 } } },
    });
    // 編集している共同編集者は、持ち主の AI の案を下書きに入れられる
    expect((await n.apply(id, bob.session)).status).toBe(200);
    const second = (await n.suggest('回す', '回します')).body.id;
    expect((await n.act(n.alice.session, second, 'close', { outcome: 'declined' })).status).toBe(
      200,
    );
  });

  it('下書きを読めない人には、案も件数も、あることも伝えない。ほかのトークンの案は、ない案と同じ', async () => {
    const { note, user, send } = setup();
    const n = await note(BODY, { published: true });
    const bob = await user('bob');
    const root = await user('root', 'admin');
    const { id } = (await n.suggest('をを', 'を')).body;
    const missing = '019b0000-0000-7000-8000-000000000000';
    for (const { session, token } of [bob, root]) {
      const list = `GET /notes/${n.id}/edit-suggestions`;
      expect((await send(session, list)).body).toMatchObject({ code: 'NOT_FOUND' });
      expect((await send(token(), list)).body).toMatchObject({ code: 'NOT_FOUND' });
      expect((await n.suggest('をを', 'に', {}, token())).body).toMatchObject({
        code: 'NOT_FOUND',
      });
      for (const [auth, action, body, version] of [
        [session, 'apply', {}, 0],
        [session, 'close', { outcome: 'declined' }],
        [token(), 'withdraw'],
      ] as const) {
        const existing = await n.act(auth, id, action, body, version);
        expect(existing).toMatchObject({ status: 404, body: { code: 'SUGGESTION_NOT_FOUND' } });
        expect(await n.act(auth, missing, action, body, version)).toEqual(existing);
      }
    }
    const another = n.alice.token();
    expect(await n.act(another, id, 'withdraw')).toEqual(await n.act(another, missing, 'withdraw'));
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([{ id, status: 'open' }]);
  });

  it('案があることは、ノート・コメント・検索・フィード・変更の一覧・通知・下書きの一覧に出ず、知らせも作らない', async () => {
    const { note, user, send, events } = setup();
    const n = await note(BODY, { published: true });
    const bob = await user('bob');
    const everywhere = async () => {
      const pages: unknown[] = [[...events]];
      for (const auth of [n.alice.session, bob.session]) {
        for (const path of [
          `/notes/${n.id}`,
          `/notes/${n.id}/comments`,
          `/notes/${n.id}/revisions`,
          '/notes',
          '/search?q=鍵',
          '/feed',
          '/changes',
          '/notifications',
          '/me/drafts',
        ]) {
          const { status, body } = await send(auth, `GET ${path}`);
          expect([200, 404], path).toContain(status);
          pages.push(body);
        }
      }
      return JSON.stringify(pages);
    };
    const before = await everywhere();
    await n.suggest('をを', 'を');
    expect(await everywhere()).toBe(before);
  });
});

describe('ほかのノートとの関係の提案（/api/v1/notes/{id}/relation-suggestions）', () => {
  const REVERT = '# 打ち消す\n\ngit revert を使う。\n';
  const setupRelations = async () => {
    const s = setup();
    const n = await s.note(REVERT, { published: true });
    const bob = await s.user('bob');
    const basics = await s.published(bob.session, '直前のコミットを取り消す', 'git reset で戻す。');
    const history = await s.published(bob.session, '履歴を見る', 'git log で見る。');
    const source = { heading: '打ち消す', evidence: 'git revert を使う。' };
    const exception = {
      kind: 'exception_to',
      condition: '共有ブランチに push 済みのとき',
      source,
      target: { noteId: basics, revision: 1, heading: '手順', evidence: 'git reset で戻す。' },
      reason: '共有したコミットを reset すると、ほかの人の履歴と食い違う',
    };
    const supplement = {
      kind: 'supplements',
      source,
      target: { noteId: history, revision: 1, evidence: 'git log で見る。' },
      reason: '打ち消すコミットの探し方がある',
    };
    const suggest = async (relation: object, by = n.ai) =>
      s.send<Suggestion>(
        by,
        `POST /notes/${n.id}/relation-suggestions`,
        relation,
        (await n.draft()).version,
      );
    const connections = async (id: string) =>
      (
        await s.send<{ typedRelations: object[] }>(
          bob.session,
          `GET /notes/${id}/connections?revision=1`,
        )
      ).body.typedRelations;
    return { ...s, n, bob, basics, history, exception, supplement, suggest, connections };
  };

  it('2 件を出して 1 件だけを下書きに入れられる。本文・もう 1 件・相手のノートは変わらず、公開するまでほかの人には見えない', async () => {
    const s = await setupRelations();
    const { n, exception, supplement } = s;
    const before = await n.draft();
    const first = await s.suggest(exception);
    const { reason, ...relation } = exception;
    expect(first).toMatchObject({
      status: 201,
      body: {
        status: 'open',
        content: { kind: 'relation', relation },
        reason,
        origin: { baseVersion: 0 },
      },
    });
    // 応答だけが届かずに送り直しても、増えない
    expect(await s.suggest(exception)).toEqual(first);
    const second = await s.suggest(supplement);
    // 件数は本文の修正だけを数える
    expect(await n.draft()).toEqual(before);
    const listed = (await n.list(n.alice.session)).suggestions;
    expect(listed).toMatchObject([
      {
        id: first.body.id,
        state: 'ready',
        relation: {
          note: { id: s.basics, title: '直前のコミットを取り消す', author: { handle: 'bob' } },
          problem: null,
        },
      },
      { id: second.body.id, state: 'ready', relation: { note: { id: s.history } } },
    ]);

    const applied = await n.apply(first.body.id);
    expect(applied).toMatchObject({
      status: 200,
      body: {
        suggestion: { status: 'applied', appliedVersion: 1 },
        draft: { version: 1, markdown: REVERT, hasUnpublishedChanges: true },
      },
    });
    expect(await n.apply(first.body.id)).toEqual(applied);
    const attached = await s.send(n.alice.session, `GET /notes/${n.id}/draft/relations`);
    expect(attached.body).toMatchObject({
      relations: [{ kind: 'exception_to', note: { id: s.basics } }],
    });
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([
      { id: second.body.id, state: 'ready' },
    ]);
    // 同じ関係がもう付いているので、出し直せない
    const again = { ...exception, reason: '別の理由' };
    expect(await s.suggest(again)).toMatchObject({
      status: 422,
      body: { code: 'RELATION_REFUSED', data: { reason: 'duplicate' } },
    });
    expect(await s.connections(s.basics)).toEqual([]);

    // 見送っていない案が残っていても、公開できる
    const seen = JSON.parse(await seenTarget(s.app, n.id, n.alice.session));
    expect((await s.send(n.alice.session, `POST /notes/${n.id}/publish`, seen, 1)).status).toBe(
      200,
    );
    expect(await s.connections(s.basics)).toMatchObject([
      { kind: 'exception_to', direction: 'incoming', note: { id: n.id } },
    ]);
    expect(await s.connections(s.history)).toEqual([]);
  });

  it('読んだあとに下書きが変わっていたら、関係の提案を登録せずに 409 で、いまの下書きを添える。version がなければ 428', async () => {
    const { n, send, exception } = await setupRelations();
    await n.write(`${REVERT}\n追記\n`);
    const path = `POST /notes/${n.id}/relation-suggestions`;
    expect(await send(n.ai, path, exception, 0)).toMatchObject({
      status: 409,
      body: { code: 'CONFLICT', data: { current: { version: 1 } } },
    });
    expect(await send(n.ai, path, exception)).toMatchObject({
      status: 428,
      body: { code: 'PRECONDITION_REQUIRED' },
    });
    expect((await n.list(n.alice.session)).suggestions).toEqual([]);
  });

  it('登録できるのは notes:suggest のトークンだけで、付けられない関係は理由を添えて断る', async () => {
    const { n, exception, suggest } = await setupRelations();
    for (const scope of ['notes:read', 'notes:draft', 'notes:write'] as const) {
      expect((await suggest(exception, n.alice.token([scope]))).status, scope).toBe(403);
    }
    expect((await suggest(exception, n.alice.session)).status).toBe(403);
    const { target } = exception;
    const missing = '019b0000-0000-7000-8000-000000000000';
    for (const [change, reason] of [
      [{ target: { ...target, noteId: n.id } }, 'self'],
      [{ target: { ...target, noteId: missing } }, 'target_not_found'],
      [{ target: { ...target, revision: 2 } }, 'target_changed'],
      [{ target: { ...target, evidence: 'ない文' } }, 'target_evidence_not_found'],
      [{ source: { evidence: 'ない文' } }, 'source_evidence_not_found'],
      [{ condition: null }, 'condition_required'],
    ] as const) {
      expect(await suggest({ ...exception, ...change }), reason).toMatchObject({
        status: 422,
        body: { code: 'RELATION_REFUSED', data: { reason } },
      });
    }
    expect(await suggest({ ...exception, reason: undefined })).toMatchObject({ status: 400 });
    expect((await n.list(n.alice.session)).suggestions).toEqual([]);
  });

  it('根拠の文がなくなると needs_review になり、反映しようとしても 409 で何も書かない', async () => {
    const { n, exception, suggest } = await setupRelations();
    const { id } = (await suggest(exception)).body;
    await n.write('# 打ち消す\n\n書き換えた。\n');
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([
      { state: 'needs_review', relation: { problem: 'source_evidence_not_found' } },
    ]);
    expect(await n.apply(id)).toMatchObject({
      status: 409,
      body: { code: 'SUGGESTION_OUTDATED', data: { reason: 'source_evidence_not_found' } },
    });
    expect(await n.draft()).toMatchObject({ version: 1 });
  });

  it('相手のノートが非公開になると、その案も、相手の題や文も、どこにも返さない', async () => {
    const { n, send, bob, basics, exception, supplement, suggest } = await setupRelations();
    const { id } = (await suggest(exception)).body;
    const other = (await suggest(supplement)).body.id;
    const hide = { visibility: 'private', publishedRevision: 1 };
    expect((await send(bob.session, `PUT /notes/${basics}/visibility`, hide)).status).toBe(200);
    for (const auth of [n.alice.session, n.ai]) {
      const { suggestions } = await n.list(auth, '?status=all');
      expect(suggestions.map((row) => row.id)).toEqual([other]);
    }
    const missing = '019b0000-0000-7000-8000-000000000000';
    for (const [auth, action, body, version] of [
      [n.alice.session, 'apply', {}, 0],
      [n.alice.session, 'close', { outcome: 'declined' }],
      [n.ai, 'withdraw'],
    ] as const) {
      const hidden = await n.act(auth, id, action, body, version);
      expect(hidden).toMatchObject({ status: 404, body: { code: 'SUGGESTION_NOT_FOUND' } });
      expect(await n.act(auth, missing, action, body, version)).toEqual(hidden);
    }
  });
});

describe('読者からの修正提案（/api/v1/notes/{id}/reader-suggestions）', () => {
  const MISSING = '019b0000-0000-7000-8000-000000000000';
  interface Sent {
    id: string;
    status: string;
    reason: string | null;
    revision: number;
  }
  /** 画面で読んだ文字の中の、最初の exact の前後 */
  const around = (body: string, exact: string) => {
    const shown = body.replace(/^# |^\| - \|\n|^\| | \|$|\]\([^)]*\)|[`[]/gm, '').trimEnd();
    const at = shown.indexOf(exact);
    const end = at + exact.length;
    return { prefix: shown.slice(Math.max(0, at - 32), at), suffix: shown.slice(end, end + 32) };
  };
  /** 公開中のノートと、それを読む bob。suggest は、公開中の 1 版目を読んで送る */
  const published = async (body = BODY) => {
    const api = setup();
    const n = await api.note(body, { published: true });
    const bob = await api.user('bob');
    const path = `/notes/${n.id}/reader-suggestions`;
    const suggest = (exact: string, replacement: string, more = {}, by = bob.session) =>
      api.send<Sent>(by, `POST ${path}`, {
        ...{ exact, ...around(body, exact), revision: 1, replacement },
        ...more,
      });
    const sent = async (by = bob.session) =>
      (await api.send<{ suggestions: Sent[] }>(by, `GET ${path}`)).body.suggestions;
    const withdraw = (id: string, by = bob.session) =>
      api.send(by, `POST ${path}/${id}/withdraw`, {});
    const publish = async () =>
      api.send(
        n.alice.session,
        `POST /notes/${n.id}/publish`,
        JSON.parse(await seenTarget(api.app, n.id, n.alice.session)),
        (await n.draft()).version,
      );
    return { ...api, n, bob, path, suggest, sent, withdraw, publish };
  };

  it('読者が送っても下書きは変わらず、書き手が反映すると 1 か所だけが下書きで変わり、読者は結果だけを読める', async () => {
    const { n, suggest, sent } = await published();
    const before = await n.draft();
    const created = await suggest('をを', 'を', { reason: '重なっています' });
    expect(created).toMatchObject({
      status: 201,
      body: {
        ...{ status: 'open', original: 'をを', replacement: 'を', reason: '重なっています' },
        ...{ revision: 1, closedAt: null },
      },
    });
    expect(await n.draft()).toEqual({ ...before, openSuggestions: 1 });
    const { id } = created.body;
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([
      {
        ...{ id, own: false, state: 'ready', category: null, priority: null, evidence: null },
        origin: { kind: 'reader', displayName: 'bob さん', disabled: false, revision: 1 },
      },
    ]);
    expect((await n.apply(id)).status).toBe(200);
    expect((await n.draft()).markdown).toBe(BODY.replace('をを', 'を'));
    const [result] = await sent();
    expect(result).toEqual({
      ...created.body,
      status: 'applied',
      closedAt: expect.any(String),
    });
  });

  it('送った人が無効になると、書き手の一覧でもそう返す', async () => {
    const { n, user, send, suggest } = await published();
    await suggest('をを', 'を');
    const root = (await user('root', 'admin')).session;
    const { body } = await send<{ id: string }>(root, 'GET /users/bob');
    expect((await send(root, `POST /admin/users/${body.id}/disable`, {})).status).toBe(200);
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([
      { origin: { kind: 'reader', displayName: 'bob さん', disabled: true } },
    ]);
  });

  it('同じ文がいくつもあっても、前後の文字で選んだ所を決め、決まらなければ断る', async () => {
    const { n, suggest } = await published(
      '鍵を回す。\n\n鍵を抜く。\n\n鍵を置く。\n\n鍵を置く。\n',
    );
    const unclear = { prefix: '。\n', suffix: '置く。' };
    expect((await suggest('鍵を', 'かぎを', unclear)).body).toMatchObject({
      code: 'TEXT_NOT_UNIQUE',
    });
    const second = await suggest('鍵を', 'かぎを', { prefix: '。\n', suffix: '抜く。' });
    expect(second.status).toBe(201);
    expect((await n.apply(second.body.id)).status).toBe(200);
    expect((await n.draft()).markdown).toBe(
      '鍵を回す。\n\nかぎを抜く。\n\n鍵を置く。\n\n鍵を置く。\n',
    );
  });

  it.each([
    ['見出し', '準備', '用意', 'ORIGINAL_NOT_PLAIN'],
    ['リンクの文字', '手引き', '案内', 'ORIGINAL_NOT_PLAIN'],
    ['表のセル', '表の字', '表の文字', 'ORIGINAL_NOT_PLAIN'],
    ['コード', 'pnpm', 'npm', 'ORIGINAL_NOT_PLAIN'],
    ['入れる文がリンクになる', '読む', '[読む](https://example.com)', 'REPLACEMENT_NOT_PLAIN'],
  ])('%sは直せない', async (_, exact, replacement, code) => {
    const { suggest, sent } = await published(
      '# 準備\n\n[手引き](https://example.com/a)を読む。`pnpm` を使う。\n\n| 列 |\n| - |\n| 表の字 |\n',
    );
    expect(await suggest(exact, replacement)).toMatchObject({ status: 422, body: { code } });
    expect(await sent()).toEqual([]);
  });

  it('替える文が元と同じか、向きを変える文字を含む案は、形の誤りで断る', async () => {
    const { suggest } = await published();
    for (const replacement of ['をを', 'を\u202e']) {
      expect((await suggest('をを', replacement)).status).toBe(400);
    }
  });

  it('読んだあとに新しい版が公開されていれば、送らずに 409 で、いまの版の番号を返す', async () => {
    const { n, suggest, sent, publish } = await published();
    await n.write(`${BODY}\n追記\n`);
    expect((await publish()).status).toBe(200);
    expect(await suggest('をを', 'を')).toMatchObject({
      status: 409,
      body: { code: 'REVISION_CHANGED', data: { revision: 2 } },
    });
    expect(await sent()).toEqual([]);
  });

  it('書き手が下書きだけを変えたあとでも送れ、下書きのことは読者に伝えない', async () => {
    const { n, suggest, sent } = await published();
    await n.write(BODY.replace('鍵をを用意する', '秘密の予定'));
    const { body } = await suggest('をを', 'を');
    expect(JSON.stringify([body, await sent()])).not.toContain('秘密');
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([{ state: 'needs_review' }]);
    expect((await n.apply(body.id)).body).toMatchObject({ code: 'SUGGESTION_OUTDATED' });
  });

  it('読めないノートには、送ることも、送った案があることを知ることもできない', async () => {
    const { n, send, path, user, suggest, sent, withdraw, bob } = await published();
    const { id } = (await suggest('をを', 'を')).body;
    const hide = await send(n.alice.session, `PUT /notes/${n.id}/visibility`, {
      visibility: 'private',
      ...{ publishedRevision: 1 },
    });
    expect(hide.status).toBe(200);
    expect((await suggest('鍵', 'かぎ')).body).toMatchObject({ code: 'NOT_FOUND' });
    expect((await send(bob.session, `GET ${path}`)).body).toMatchObject({ code: 'NOT_FOUND' });
    expect(await withdraw(id)).toEqual(await withdraw(MISSING));
    // 非公開にしたあとで反映すると、書き手だけが見える下書きの結果が読者に伝わってしまう
    expect((await n.list(n.alice.session)).suggestions).toMatchObject([{ state: 'needs_review' }]);
    expect(await n.apply(id)).toMatchObject({ status: 409, body: { code: 'NOTE_IS_PRIVATE' } });
    const unpublished = await n.alice.token(['notes:draft']);
    const draft = await send<{ id: string }>(unpublished, 'POST /notes', {
      title: '',
      markdown: BODY,
    });
    const carol = await user('carol');
    for (const note of [draft.body.id, MISSING]) {
      expect(
        (await send(carol.session, `GET /notes/${note}/reader-suggestions`)).body,
      ).toMatchObject({ code: 'NOT_FOUND' });
    }
    expect(await sent(carol.session)).toBeUndefined();
  });

  it('自分のノートには送れず、コメントを受け付けないノートにも送れない。送った案の取り下げはできる', async () => {
    const { n, send, suggest, withdraw } = await published();
    expect(await suggest('をを', 'を', {}, n.alice.session)).toMatchObject({
      status: 403,
      body: { code: 'FORBIDDEN' },
    });
    const { id } = (await suggest('をを', 'を')).body;
    await send(n.alice.session, `PUT /notes/${n.id}/accepts-comments`, { acceptsComments: false });
    expect((await suggest('鍵を回す', 'かぎを回す')).body).toMatchObject({
      code: 'COMMENTS_CLOSED',
    });
    expect(await withdraw(id)).toMatchObject({ status: 200, body: { status: 'withdrawn' } });
  });

  it('送り直しても増えず、取り下げたあとはまた送れる。書き手が決めた案は取り下げられない', async () => {
    const { n, suggest, sent, withdraw } = await published();
    const first = await suggest('をを', 'を');
    expect((await suggest('をを', 'を')).body).toEqual(first.body);
    expect((await withdraw(first.body.id)).status).toBe(200);
    expect((await withdraw(first.body.id)).status).toBe(200);
    const again = await suggest('をを', 'を');
    expect(again.body.id).not.toBe(first.body.id);
    await n.act(n.alice.session, again.body.id, 'close', {
      outcome: 'declined',
      reply: '意図した表記です',
    });
    expect(await sent()).toContainEqual(
      expect.objectContaining({ id: again.body.id, status: 'declined', reply: '意図した表記です' }),
    );
    const refused = await withdraw(again.body.id);
    expect(refused).toMatchObject({ status: 409, body: { code: 'SUGGESTION_CLOSED' } });
    expect((refused.body as { data: unknown }).data).toEqual({
      suggestion: (await sent()).find(({ id }) => id === again.body.id),
    });
  });

  it('まだ決めていない案は、1 人 10 件まで', async () => {
    const { suggest, sent, withdraw, user } = await published();
    for (let i = 0; i < 10; i++) expect((await suggest('をを', `を${i}`)).status).toBe(201);
    expect((await suggest('をを', 'を')).body).toMatchObject({ code: 'TOO_MANY_SUGGESTIONS' });
    const carol = await user('carol');
    expect((await suggest('をを', 'を', {}, carol.session)).status).toBe(201);
    const [oldest] = await sent();
    await withdraw(oldest?.id ?? '');
    expect((await suggest('をを', 'を')).status).toBe(201);
  });

  it('共同編集者は、自分が送った案を自分では決められず、ほかの書き手が決める', async () => {
    const { n, send, suggest, bob } = await published();
    await send(n.alice.session, `PUT /notes/${n.id}/co-editors/bob`, {});
    const { id } = (await suggest('をを', 'を')).body;
    expect((await n.list(bob.session)).suggestions).toMatchObject([{ id, own: true }]);
    expect(await n.apply(id, bob.session)).toMatchObject({ status: 403 });
    expect(await n.act(bob.session, id, 'close', { outcome: 'handled' })).toMatchObject({
      status: 403,
    });
    expect((await n.apply(id)).status).toBe(200);
  });

  it('ほかの読者には、案があることを伝えない', async () => {
    const { suggest, sent, withdraw, user } = await published();
    const { id } = (await suggest('をを', 'を')).body;
    const carol = await user('carol');
    expect(await sent(carol.session)).toEqual([]);
    expect(await withdraw(id, carol.session)).toEqual(await withdraw(MISSING, carol.session));
  });

  it('トークンでは、送ることも読むことも取り下げることもできない', async () => {
    const { send, path, suggest, bob } = await published();
    const { id } = (await suggest('をを', 'を')).body;
    const token = bob.token(['notes:read', 'notes:write', 'notes:suggest']);
    expect((await suggest('鍵', 'かぎ', {}, token)).status).toBe(403);
    expect((await send(token, `GET ${path}`)).status).toBe(403);
    expect((await send(token, `POST ${path}/${id}/withdraw`)).status).toBe(403);
  });
});
