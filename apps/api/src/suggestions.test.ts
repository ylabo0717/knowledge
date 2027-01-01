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
  const app = createApp({
    notes,
    attachments: new MemoryAttachmentRepository(),
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search: new MemorySearchIndex(users),
    outbox: new MemoryEventOutbox(notes.events),
    jobs: { lastCompletedAt: async () => null },
    feed: new MemoryFeedRepository(),
    likes: new MemoryLikeRepository(),
    bookmarks: new MemoryBookmarkRepository(),
    books: new MemoryBookRepository(users),
    manual: new MemoryManualRepository(),
    follows: new MemoryFollowRepository(users),
    comments: new MemoryCommentRepository(users),
    suggestions: new MemorySuggestionRepository(users, notes),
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
  return { user, send, note, events: notes.events };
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
        origin: { kind: 'token', tokenName: 'テスト用' },
        baseVersion: 0,
        createdAt: expect.any(String),
        closedAt: null,
        appliedVersion: null,
      },
    });
    expect(await n.draft()).toEqual(before);
    expect(await n.list(n.alice.session)).toEqual({
      version: 0,
      suggestions: [{ ...created.body, state: 'ready', at: BODY.indexOf('をを') }],
    });

    const applied = await n.apply(created.body.id);
    expect(applied).toMatchObject({
      status: 200,
      body: {
        suggestion: { id: created.body.id, status: 'applied', appliedVersion: 1 },
        draft: { version: 1, markdown: BODY.replace('をを', 'を'), hasUnpublishedChanges: true },
      },
    });
    expect(applied.body.draft).toEqual(await n.draft());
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
    const { note } = setup();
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
