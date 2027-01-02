import { createHash } from 'node:crypto';
import {
  GitleaksSecretScanner,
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
import { CONNECTIONS_MAX_LIMIT, LINK_PREVIEW_MAX, noteSummary } from '@knowledge/contract';
import {
  closeIdleSessions,
  INITIAL_SITE_SETTINGS,
  type NoteLinkRef,
  type NoteOwner,
  type PublicNote,
  type TokenScope,
  type UserRole,
  wholeTermPattern,
} from '@knowledge/core';
import { setupLogger } from '@knowledge/logger';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { readZip, seenTarget, trashDraft } from './testing.js';

/** 画面サーバーが公開ノートの本文を読むときの秘密の値 */
const WEB_READER_SECRET = 'web-reader-secret';

const now = new Date('2026-11-26T10:00:00+09:00');

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

/** 検査のスレッドを作り直さないよう、すべてのテストで 1 つの検査器を使い回し、最後に止める */
const secrets = new GitleaksSecretScanner();
afterAll(() => secrets.close());

// コミット前の gitleaks が、このテストの値を本物の秘密情報として止めないよう、文字列をつないで作る
const githubToken = ['ghp_', 'k3Jd9QwX2mZp7LrT5vB8nY4cF6hS1aE0uGiO'].join('');

/** 認証の値を要求のヘッダーにする。Cookie（セッション）ならそのまま、それ以外は Authorization（トークン） */
const credential = (auth: string | undefined): Record<string, string> =>
  auth === undefined
    ? {}
    : auth.startsWith(`${SESSION_COOKIE}=`)
      ? { cookie: auth }
      : { authorization: auth };

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く */
function setup() {
  const users = new MemoryUserRepository();
  const siteSettings = new MemorySiteSettingsRepository(users);
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  /** いまの時刻。setNow で進める */
  let current = now;
  const notes = new MemoryNoteRepository(users);
  /** 秘密情報を調べた本文。調べた順 */
  const scans: string[] = [];
  const rendered: string[] = [];
  const suggestions = new MemorySuggestionRepository(users, notes);
  const app = createApp({
    notes,
    attachments: new MemoryAttachmentRepository([], users.storageCleanups),
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    // 検索は search.test.ts で確かめる
    search: new MemorySearchIndex(users),
    // フィードは feed.test.ts で確かめる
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
    // ログインのセッションは auth.test.ts で確かめる。ここではトークンだけを使う
    loginCodes: new MemoryLoginCodeRepository(),
    mailer: new MemoryMailer(),
    mailServer: memoryMailServer(),
    ...memorySemanticSearch(),
    ssoServer: memorySsoServer(),
    users,
    auditLogs: new MemoryAuditLogRepository(users),
    webhooks: new MemoryWebhookRepository(users),
    siteSettings,
    adminEmails: new Set<string>(),
    settingGroups: new MemorySettingGroupRepository(users),
    loginEnv: {},
    sessions,
    loginAttempts: new MemoryLoginAttemptRepository(),
    ids: uuidV7Ids,
    clock: { now: () => current },
    webReaderSecret: WEB_READER_SECRET,
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    // [[ ]] で囲んだ語を題のリンク、](/notes/{ID}) を ID のリンクとして、resolve で解決したリンクとして取り出す。@ と英小文字は、人を呼んだものとする。
    // 「TOO_COMPLEX」を含む本文は、時間の上限までに変換しきれなかったとする。
    // 抜粋は見出しでない最初の行、リンクのまわりは最初の見出しと、リンクを書いた最初の行とする（変換そのものは markdown のテストで確かめる）
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown, resolve, options) => {
        rendered.push(markdown);
        if (markdown.includes('TOO_COMPLEX')) return null;
        const distinct = (pattern: RegExp) => [
          ...new Set([...markdown.matchAll(pattern)].map((m) => m[1] ?? '')),
        ];
        const refs = [
          ...distinct(/\[\[(.+?)\]\]/g).map((title) => ({ kind: 'title', title }) as const),
          ...distinct(/(?<![\w&#/])#(\d+)/g).map(
            (n) => ({ kind: 'number', number: Number(n) }) as const,
          ),
          ...distinct(/\]\(\/notes\/(.+?)\)/g).map((id) => ({ kind: 'id', id }) as const),
        ];
        const links = refs.length === 0 ? [] : await resolve.links(refs);
        // 行頭の「## 題」を見出しとし、題をそのままアンカーにする
        const headings = [...markdown.matchAll(/^(#{1,6}) (.+)$/gm)].map((m) => ({
          depth: m[1]?.length ?? 0,
          text: m[2] ?? '',
          anchor: m[2] ?? '',
          offset: m.index,
        }));
        const lines = markdown.split('\n');
        const heading = headings[0] ? { text: headings[0].text, anchor: headings[0].anchor } : null;
        const lineOf = (ref: NoteLinkRef) =>
          lines.find((line) =>
            line.includes(
              ref.kind === 'title'
                ? `[[${ref.title}]]`
                : ref.kind === 'number'
                  ? `#${ref.number}`
                  : `/notes/${ref.id}`,
            ),
          ) ?? '';
        const handles = distinct(/@([a-z]+)/g);
        const called = handles.length === 0 ? [] : await resolve.mentions(handles);
        // 解決した題のリンクだけを <a> にする
        const linked = markdown.replace(/\[\[(.+?)\]\]/g, (written, title) => {
          const id = links.find((l) => l.kind === 'title' && l.title === title)?.targetId;
          return id ? `<a href="/notes/${id}">${title}</a>` : written;
        });
        return {
          // idPrefix を渡されたら <p> の id にする
          html: options?.idPrefix
            ? `<p id="${options.idPrefix}">${linked}</p>`
            : `<p>${linked}</p>`,
          links,
          headings,
          excerpt: lines.find((line) => !line.startsWith('#')) ?? '',
          mentions: called.map(({ userId }) => ({ userId, sentence: '' })),
          linkContexts: new Map(
            links.flatMap((link) =>
              link.targetId === null ? [] : [[link.targetId, { heading, sentence: lineOf(link) }]],
            ),
          ),
        };
      },
    },
    secrets: {
      scan: (text, requestedBy) => {
        scans.push(text);
        return secrets.scan(text, requestedBy);
      },
    },
  });
  const setNow = (at: Date) => {
    current = at;
  };
  /** 版の区切りのジョブ（ジョブ処理が 1 分ごとに走らせるもの）を、いまの時刻で 1 回走らせる */
  const runCloseIdleSessions = () =>
    closeIdleSessions({ notes, ids: uuidV7Ids, clock: { now: () => current } });

  /** ユーザーを作る。token はそのユーザーのトークンを保存し、Authorization ヘッダーの値を返す */
  const user = (
    handle: string,
    { role = 'member', disabled = false }: { role?: UserRole; disabled?: boolean } = {},
  ) => {
    const displayName = `${handle} さん`;
    const id = users.insert({ handle, displayName, role, disabled });
    const owner: NoteOwner = { id, handle, displayName, disabled };
    const token = (
      over: Partial<{ scopes: TokenScope[]; expiresAt: Date | null; revokedAt: Date | null }> = {},
    ) => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({
        secret,
        userId: id,
        scopes: ['notes:write'],
        expiresAt: null,
        revokedAt: null,
        ...over,
      });
      return `Bearer ${secret}`;
    };
    /** 画面からログインした人。セッションを保存し、Cookie ヘッダーの値を返す */
    const session = async () =>
      `${SESSION_COOKIE}=${await sessions.create({ userId: id, expiresAt: new Date(now.getTime() + 86_400_000) })}`;
    return { owner, token, session };
  };

  /** body を渡すと JSON の POST、渡さなければ GET */
  const request = (path: string, authorization?: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...credential(authorization),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** If-Match を付けた PATCH。ifMatch が undefined なら付けない */
  const patch = (
    path: string,
    authorization: string | undefined,
    ifMatch: string | undefined,
    body: unknown,
  ) =>
    app.request(`/api/v1${path}`, {
      method: 'PATCH',
      headers: {
        'content-type': 'application/json',
        ...credential(authorization),
        ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }),
      },
      body: JSON.stringify(body),
    });

  /**
   * If-Match を付けた「公開する」。ifMatch が undefined なら付けない。
   * body に公開先（visibility・publishedRevision）がなければ、送る直前の下書きの値を添える（見ていた下書きの公開先を送る人）
   */
  const publish = async (
    path: string,
    authorization: string | undefined,
    ifMatch: string | undefined,
    body: object = {},
  ) => {
    const seen =
      'visibility' in body || 'publishedRevision' in body
        ? {}
        : JSON.parse(await seenTarget(app, path.replace('/notes/', ''), credential(authorization)));
    return app.request(`/api/v1${path}/publish`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...credential(authorization),
        ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }),
      },
      body: JSON.stringify({ ...seen, ...body }),
    });
  };

  /** Idempotency-Key を付けた作成 */
  const createWithKey = (authorization: string, key: string, body: object) =>
    app.request('/api/v1/notes', {
      method: 'POST',
      headers: {
        ...credential(authorization),
        'content-type': 'application/json',
        'idempotency-key': key,
      },
      body: JSON.stringify(body),
    });

  /** ノートを作り、その ID を返す。まだ公開しない */
  const createNote = async (authorization: string, body: object) => {
    const res = await request('/notes', authorization, body);
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: string }).id;
  };

  /** ノートを作って公開し、その ID を返す */
  const createPublished = async (authorization: string, body: object) => {
    const id = await createNote(authorization, body);
    expect((await publish(`/notes/${id}`, authorization, '0')).status).toBe(200);
    return id;
  };

  /**
   * 公開範囲の変更（PUT /notes/{id}/visibility）。expected は比べた公開中の版（publishedRevision）など、本文に足すもの。
   * publishedRevision がなければ、送る直前の下書きの値を添える（見ていた公開中の版を送る人）
   */
  const putVisibility = async (
    id: string,
    authorization: string | undefined,
    visibility: unknown,
    expected: object = {},
  ) => {
    const seen =
      'publishedRevision' in expected
        ? {}
        : {
            publishedRevision: JSON.parse(await seenTarget(app, id, credential(authorization)))
              .publishedRevision,
          };
    return app.request(`/api/v1/notes/${id}/visibility`, {
      method: 'PUT',
      headers: { ...credential(authorization), 'content-type': 'application/json' },
      body: JSON.stringify({ visibility, ...seen, ...expected }),
    });
  };

  /** 読める人を足す（PUT /notes/{id}/readers/{handle}）。publishedRevision を省けば、送る直前の下書きの値を添える */
  const addReader = async (
    id: string,
    authorization: string | undefined,
    handle: string,
    publishedRevision?: number | null,
  ) => {
    const seen = JSON.parse(await seenTarget(app, id, credential(authorization)));
    return app.request(`/api/v1/notes/${id}/readers/${handle}`, {
      method: 'PUT',
      headers: { ...credential(authorization), 'content-type': 'application/json' },
      body: JSON.stringify({ publishedRevision: publishedRevision ?? seen.publishedRevision }),
    });
  };

  /** 読める人を外す（DELETE /notes/{id}/readers/{handle}） */
  const removeReader = (id: string, authorization: string | undefined, handle: string) =>
    app.request(`/api/v1/notes/${id}/readers/${handle}`, {
      method: 'DELETE',
      headers: credential(authorization),
    });

  /** 「この情報は古い」の切り替え（PUT /notes/{id}/status） */
  const putStatus = (
    id: string,
    authorization: string | undefined,
    status: unknown,
    successorId?: string | null,
    check?: { expectedSuccessorId?: string | null; successorRevision?: number },
  ) =>
    app.request(`/api/v1/notes/${id}/status`, {
      method: 'PUT',
      headers: { ...credential(authorization), 'content-type': 'application/json' },
      body: JSON.stringify({ status, successorId, ...check }),
    });

  /** コメントを受け付けるかの変更（PUT /notes/{id}/accepts-comments） */
  const putAcceptsComments = (
    id: string,
    authorization: string | undefined,
    acceptsComments: unknown,
  ) =>
    app.request(`/api/v1/notes/${id}/accepts-comments`, {
      method: 'PUT',
      headers: { ...credential(authorization), 'content-type': 'application/json' },
      body: JSON.stringify({ acceptsComments }),
    });

  /** ゴミ箱へ移す（DELETE /notes/{id}）。本文も Content-Type も付けない */
  const trash = (id: string, authorization: string | undefined) =>
    trashDraft(app, id, credential(authorization));

  /** ゴミ箱のノートを完全に消す（DELETE /trash/{id}）。本文も Content-Type も付けない */
  const purge = (id: string, authorization: string | undefined) =>
    app.request(`/api/v1/trash/${id}`, {
      method: 'DELETE',
      headers: { ...credential(authorization), 'If-Match': '1' },
    });

  /** ゴミ箱から戻す。初回の移動で確認した世代を送る */
  const restore = (id: string, authorization: string | undefined) =>
    request(`/notes/${id}/restore`, authorization, { trashGeneration: 1 });

  return {
    app,
    notes,
    user,
    request,
    patch,
    publish,
    createNote,
    createWithKey,
    createPublished,
    siteSettings,
    putVisibility,
    addReader,
    removeReader,
    putAcceptsComments,
    putStatus,
    trash,
    purge,
    restore,
    setNow,
    runCloseIdleSessions,
    scans,
    rendered,
  };
}

/** 下書きを取得した応答のうち、書き込みの応答にもある部分。修正提案の件数は、取得の応答にだけ付く */
const savedPart = ({ openSuggestions: _, ...draft }: Record<string, unknown>) => draft;

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ type: 'about:blank', status, code });
};

describe('トークンの認証', () => {
  it('Authorization がなければ 401 で、WWW-Authenticate: Bearer を付ける', async () => {
    const { request } = setup();
    for (const res of [await request('/notes/id-1'), await request('/notes', undefined, {})]) {
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      await expectProblem(res, 401, 'UNAUTHORIZED');
    }
  });

  it('Bearer 以外の方式や、値のない Bearer は、トークンがないものとして 401', async () => {
    const { user, request } = setup();
    const secret = user('alice').token().slice('Bearer '.length);
    for (const authorization of [`Basic ${secret}`, secret, 'Bearer', 'Bearer ', '']) {
      const res = await request('/notes', authorization, { title: 't' });
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      await expectProblem(res, 401, 'UNAUTHORIZED');
    }
  });

  it('方式の名前は大文字小文字を区別しない', async () => {
    const { user, request } = setup();
    const secret = user('alice').token().slice('Bearer '.length);
    for (const scheme of ['bearer', 'BEARER']) {
      expect((await request('/notes', `${scheme} ${secret}`, { title: 't' })).status).toBe(201);
    }
  });

  it('知らない・失効した・期限切れ・持ち主が無効のトークンは 401', async () => {
    const { user, request } = setup();
    const alice = user('alice');
    for (const authorization of [
      'Bearer no-such-token',
      alice.token({ revokedAt: new Date('2026-11-01T00:00:00+09:00') }),
      alice.token({ expiresAt: now }),
      user('bob', { disabled: true }).token(),
    ]) {
      const res = await request('/notes', authorization, { title: 't' });
      expect(res.headers.get('www-authenticate')).toBe('Bearer');
      await expectProblem(res, 401, 'UNAUTHORIZED');
    }
  });

  it('トークンの要求は Cookie で認証しないので、ほかのサイトからのフォーム送信の形でも CSRF の確かめで断らない', async () => {
    const { app, user } = setup();
    const alice = user('alice');
    const form = (auth: Record<string, string>) =>
      app.request('/api/v1/notes', {
        method: 'POST',
        headers: {
          ...auth,
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://evil.example',
        },
        body: new URLSearchParams({ title: '題', markdown: '本文' }).toString(),
      });

    expect((await form({ authorization: alice.token() })).status).toBe(201);
    // ログインのセッション（Cookie）なら、同じ要求を断る。Bearer の形でない Authorization も Cookie で認証するので断る
    const cookie = await alice.session();
    await expectProblem(await form({ cookie }), 403, 'FORBIDDEN');
    await expectProblem(await form({ cookie, authorization: 'Basic x' }), 403, 'FORBIDDEN');
  });

  it('読み取りだけのトークンで作ろうとすると 403', async () => {
    const { user, request } = setup();
    const res = await request('/notes', user('alice').token({ scopes: ['notes:read'] }), {
      title: 't',
    });
    await expectProblem(res, 403, 'FORBIDDEN');
  });

  it('スコープのないトークンでは読めず 403', async () => {
    const { user, request, createNote } = setup();
    const alice = user('alice');
    const id = await createNote(alice.token(), { title: '公開のメモ' });
    await expectProblem(
      await request(`/notes/${id}`, alice.token({ scopes: [] })),
      403,
      'FORBIDDEN',
    );
  });
});

describe('POST /notes', () => {
  it('書き込みのトークンで作ると 201 で、まだ公開していない下書きを返す', async () => {
    const { user, request } = setup();
    const alice = user('alice');
    const res = await request('/notes', alice.token(), {
      title: '手順',
      tags: ['運用', 'API', 'api'],
      markdown: '本文',
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      relationIds: [],
      relationsChanged: false,
      trashScope: expect.stringMatching(/^[0-9a-f]{64}$/),
      id: expect.any(String),
      title: '手順',
      // 書いた表記のまま、同じタグは最初の 1 つだけを付けた順に残す
      tags: ['運用', 'API'],
      emoji: null,
      aiGenerated: false,
      markdown: '本文',
      visibility: 'public',
      readers: [],
      coEditors: [],
      editing: null,
      version: 0,
      publishedRevision: null,
      hasUnpublishedChanges: true,
      hasUnpublishedAgentEdits: true,
      createdByType: 'agent',
      lastEditedByType: 'agent',
      acceptsComments: true,
      secrets: { findings: [], complete: true },
      updatedAt: now.toISOString(),
    });
  });

  it('絵文字を付けて作ると、下書きの絵文字として返す。付けなければ null', async () => {
    const { user, request } = setup();
    const alice = user('alice');
    const res = await request('/notes', alice.token(), { title: '手順', emoji: '📘' });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ emoji: '📘' });
    const bare = await request('/notes', alice.token(), { title: '手順' });
    expect(await bare.json()).toMatchObject({ emoji: null });
  });

  it('aiGenerated を省くと、画面からもトークンでも AI 生成の印は付かない。送ればその値になる', async () => {
    const { user, request } = setup();
    const alice = user('alice');
    for (const auth of [alice.token(), await alice.session()]) {
      for (const [body, expected] of [
        [{ markdown: '本文' }, false],
        [{ markdown: '本文', aiGenerated: false }, false],
        [{ markdown: '本文', aiGenerated: true }, true],
      ] as const) {
        const res = await request('/notes', auth, body);
        expect(res.status).toBe(201);
        expect(await res.json()).toMatchObject({ aiGenerated: expected });
      }
    }
  });

  it('絵文字 1 文字でなければ 400 で、ノートを作らない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    for (const emoji of [
      'あ',
      'A',
      '1',
      '📘📗',
      '📘あ',
      '',
      ' ',
      '\u{1f1ef}',
      '📘'.repeat(8),
      '\u200d',
      // 絵文字の後ろに結合文字・見えないタグ文字を付けたもの、異体字の印のない文字の形の記号、意味のないつなぎ
      `😀${'\u0301'.repeat(30)}`,
      '📝\u{e0041}\u{e0042}',
      '©',
      '™',
      '▶',
      Array(7).fill('😀').join('\u200d'),
    ]) {
      await expectProblem(await s.request('/notes', token, { emoji }), 400, 'BAD_REQUEST');
    }
    const listed = await (await s.request('/notes', token)).json();
    expect(listed).toMatchObject({ notes: [] });
  });

  it('つないだ絵文字・肌の色を添えた絵文字・国旗・囲み数字も 1 文字として受け取る', async () => {
    const s = setup();
    const token = s.user('alice').token();
    for (const emoji of [
      '👨‍👩‍👧',
      '👍🏽',
      '\u{1f1ef}\u{1f1f5}',
      '1️⃣',
      '©️',
      '🏴\u{e0067}\u{e0062}\u{e0065}\u{e006e}\u{e0067}\u{e007f}',
    ]) {
      const res = await s.request('/notes', token, { emoji });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ emoji });
    }
  });

  it('作ったノートは、公開するまで本人にもほかの人にも GET /notes/{id} で 404', async () => {
    const { user, request, createNote } = setup();
    const alice = user('alice').token();
    const id = await createNote(alice, { title: '手順', markdown: '本文' });
    const bob = user('bob').token({ scopes: ['notes:read'] });
    for (const token of [alice, bob]) {
      await expectProblem(await request(`/notes/${id}`, token), 404, 'NOT_FOUND');
    }
  });

  it('変換に時間のかかる本文でも、作成は通す（変換は公開するときに行う）', async () => {
    const { user, request } = setup();
    const res = await request('/notes', user('alice').token(), { markdown: 'TOO_COMPLEX' });
    expect(res.status).toBe(201);
  });
});

describe('本文の改行', () => {
  it('CRLF と CR は LF にそろえて保存し、画面で 1 文字直しても、直した行だけが変わったことになる', async () => {
    const s = setup();
    const alice = s.user('alice');
    const token = alice.token();
    const created = await s.request('/notes', token, { markdown: '一行目\r\n二行目\r三行目' });
    expect(created.status).toBe(201);
    const draft = (await created.json()) as { id: string; markdown: string; version: number };
    expect(draft).toMatchObject({ markdown: '一行目\n二行目\n三行目', version: 0 });
    const path = `/notes/${draft.id}`;
    expect((await s.publish(path, token, '0')).status).toBe(200);

    // エージェントが、直した本文を CRLF で送る
    const updated = await s.patch(path, token, '0', {
      markdown: '一行目\r\n二行目。\r\n三行目',
    });
    expect(await updated.json()).toMatchObject({ markdown: '一行目\n二行目。\n三行目' });
    expect(await (await s.request(`${path}/revisions/2?diff=1`, token)).json()).toMatchObject({
      charsAdded: 4,
      charsRemoved: 3,
      diff: {
        lines: [
          { op: 'equal', text: '一行目' },
          { op: 'delete', text: '二行目' },
          { op: 'insert', text: '二行目。' },
          { op: 'equal', text: '三行目' },
        ],
      },
    });
  });

  it('送り直しは、改行の書き方が違っても同じ中身とみなす', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const key = crypto.randomUUID();
    const first = await s.createWithKey(token, key, { markdown: '一\r\n二' });
    const again = await s.createWithKey(token, key, { markdown: '一\n二' });
    expect([first.status, again.status]).toEqual([201, 201]);
    expect(await again.json()).toEqual(await first.json());
  });
});

describe('POST /notes の Idempotency-Key', () => {
  /** 本人の一覧に並ぶノートの ID（まだ公開していないノートも含む） */
  const listedIds = async (s: ReturnType<typeof setup>, token: string) => {
    const res = await s.request('/notes', token);
    return ((await res.json()) as { notes: { id: string }[] }).notes.map((n) => n.id);
  };

  it.each(['確定前', '確定直後'])(
    '作成の%sに接続が切れても、同じ鍵で送り直せばノート、版、版の作成イベントは各 1 件になる',
    async (when) => {
      const s = setup();
      const token = s.user('alice').token();
      const key = crypto.randomUUID();
      const send = () => s.createWithKey(token, key, { title: '手順', markdown: '本文' });
      const create = s.notes.create.bind(s.notes);
      s.notes.create = async (input) => {
        if (when === '確定直後') await create(input);
        throw new Error('接続が切れた');
      };
      expect((await send()).status).toBe(500);
      const before = await listedIds(s, token);
      expect(before).toHaveLength(when === '確定直後' ? 1 : 0);

      s.notes.create = create;
      const retry = await send();
      expect(retry.status).toBe(201);
      const draft = (await retry.json()) as { id: string };
      expect(draft).toMatchObject({ title: '手順', markdown: '本文', version: 0 });
      if (when === '確定直後') expect(before).toEqual([draft.id]);
      expect(await listedIds(s, token)).toEqual([draft.id]);
      const history = await s.request(`/notes/${draft.id}/revisions`, token);
      expect(await history.json()).toMatchObject({ revisions: [{ number: 1 }] });
      expect(s.notes.events).toMatchObject([{ type: 'note.revision_created', noteId: draft.id }]);
    },
  );

  it('同じ値で同じ中身を送り直すと、201 で先に作ったノートを返し、ノートは 1 つのまま', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const key = crypto.randomUUID();
    const first = await s.createWithKey(token, key, { title: '手順', markdown: '本文' });
    expect(first.status).toBe(201);
    const created = await first.json();

    // 既定値を当てたあとの中身で比べるので、既定の visibility を書いても同じ要求
    const again = await s.createWithKey(token, key, {
      title: '手順',
      markdown: '本文',
      visibility: 'public',
    });
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(created);
    expect(await listedIds(s, token)).toEqual([(created as { id: string }).id]);
  });

  it('画面のセッション（Cookie）でも、応答を受け取れずに同じ値と同じ中身で送り直すと、ノートは 1 つのまま', async () => {
    const s = setup();
    const cookie = await s.user('alice').session();
    const key = crypto.randomUUID();
    const body = { title: '', tags: [], markdown: '現象' };
    const first = await s.createWithKey(cookie, key, body);
    expect(first.status).toBe(201);
    const created = (await first.json()) as { id: string };

    const again = await s.createWithKey(cookie, key, body);
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(created);
    expect(await listedIds(s, cookie)).toEqual([created.id]);
  });

  it('作ったあとに下書きが書き換わっていれば、送り直しは作成の結果として返さず、409 CONFLICT でいまの下書きを添える', async () => {
    const s = setup();
    const cookie = await s.user('alice').session();
    const key = crypto.randomUUID();
    const body = { title: '', tags: [], markdown: 'A' };
    const { id } = (await (await s.createWithKey(cookie, key, body)).json()) as { id: string };
    // ほかのタブが、作ったノートを書き換えた
    const changed = await s.patch(`/notes/${id}`, cookie, '0', { markdown: 'B' });
    expect(changed.status).toBe(200);

    const again = await s.createWithKey(cookie, key, body);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({
      code: 'CONFLICT',
      data: { current: { id, markdown: 'B', version: 1 } },
    });
    expect(await listedIds(s, cookie)).toEqual([id]);
    // 送り直しで受け取れなかった作成の version 0 では、書き換わった下書きを公開できない
    expect((await s.publish(`/notes/${id}`, cookie, '0')).status).toBe(409);
  });

  it('作ったあとに書き換えても元の内容に戻っていれば、送り直しは 201 でいまの下書きを返す', async () => {
    const s = setup();
    const cookie = await s.user('alice').session();
    const key = crypto.randomUUID();
    const body = { title: '', tags: ['ＡＰＩ'], markdown: 'A' };
    const { id } = (await (await s.createWithKey(cookie, key, body)).json()) as { id: string };
    await s.patch(`/notes/${id}`, cookie, '0', { markdown: 'B', tags: ['API'] });
    await s.patch(`/notes/${id}`, cookie, '1', { markdown: 'A', tags: ['API'] });

    const again = await s.createWithKey(cookie, key, body);
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({ id, markdown: 'A', tags: ['API'], version: 2 });
  });

  it('作った直後にほかの画面が書き換えても、作成の応答は作ったときの下書きで、その版では公開できない', async () => {
    const s = setup();
    const author = s.user('writer');
    const a = await author.session();
    const b = await author.session();
    const create = s.notes.create.bind(s.notes);
    s.notes.create = async (input) => {
      const result = await create(input);
      if (result.kind === 'created') {
        const path = `/notes/${input.id}`;
        expect(await (await s.request(`${path}/draft`, b)).json()).toMatchObject({
          markdown: 'A',
          version: 0,
        });
        expect((await s.patch(path, b, '0', { markdown: 'B' })).status).toBe(200);
      }
      return result;
    };

    const response = await s.createWithKey(a, crypto.randomUUID(), {
      title: '作成の競合',
      markdown: 'A',
      visibility: 'public',
    });
    expect(response.status).toBe(201);
    const saved = (await response.json()) as { id: string; version: number };
    expect(saved).toMatchObject({ markdown: 'A', version: 0 });
    const path = `/notes/${saved.id}`;
    const sent = await s.publish(path, a, String(saved.version), {
      visibility: 'public',
      publishedRevision: null,
    });
    expect(sent.status).toBe(409);
    expect((await s.request(path, b)).status).toBe(404);
    expect(await (await s.request(`${path}/draft`, b)).json()).toMatchObject({
      markdown: 'B',
      version: 1,
    });
  });

  it('同じ値で中身の違う要求を送ると 422 IDEMPOTENCY_KEY_REUSED で、ノートは作らない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const key = crypto.randomUUID();
    expect((await s.createWithKey(token, key, { title: '手順' })).status).toBe(201);
    for (const body of [
      { title: '別の手順' },
      { title: '手順', markdown: '本文' },
      { title: '手順', visibility: 'private' },
      { title: '手順', tags: ['運用'] },
      { title: '手順', emoji: '📘' },
      { title: '手順', aiGenerated: true },
    ]) {
      await expectProblem(await s.createWithKey(token, key, body), 422, 'IDEMPOTENCY_KEY_REUSED');
    }
    expect(await listedIds(s, token)).toHaveLength(1);
  });

  it('先に作ったノートがゴミ箱にあれば、送り直しは 409 NOTE_TRASHED で、新しくも作らない。戻せば先のノートを返す', async () => {
    const s = setup();
    const token = s.user('alice').token();
    const key = crypto.randomUUID();
    const body = { title: '手順', markdown: '本文' };
    const { id } = (await (await s.createWithKey(token, key, body)).json()) as { id: string };
    expect((await s.trash(id, token)).status).toBe(204);

    const again = await s.createWithKey(token, key, body);
    expect(again.status).toBe(409);
    expect(await again.json()).toMatchObject({ code: 'NOTE_TRASHED', data: { id } });
    expect(await listedIds(s, token)).toEqual([]);
    // 中身が違えば、ゴミ箱にあっても中身の違いを知らせる
    await expectProblem(
      await s.createWithKey(token, key, { title: '別の手順' }),
      422,
      'IDEMPOTENCY_KEY_REUSED',
    );

    expect((await s.restore(id, token)).status).toBe(200);
    const restored = await s.createWithKey(token, key, body);
    expect(restored.status).toBe(201);
    expect(await restored.json()).toMatchObject({ id });
  });

  it('AI 生成の印ができる前に作ったノートも、印を省いて送り直せば、先に作ったノートを返す', async () => {
    const s = setup();
    const alice = s.user('alice');
    const key = crypto.randomUUID();
    const id = crypto.randomUUID();
    await s.notes.create({
      id,
      ownerId: alice.owner.id,
      authorType: 'human',
      title: '手順',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body: '本文',
      visibility: 'public',
      at: now,
      history: { kind: 'session' },
      events: [],
      idempotency: {
        key,
        // 印ができる前の中身（題・本文・公開範囲・タグ・絵文字）の指紋。DB に残っている
        fingerprint: createHash('sha256')
          .update(JSON.stringify(['手順', '本文', 'public', [], null]))
          .digest('base64url'),
      },
      readerIds: [],
      attachmentWriters: [],
      inheritedWriterIds: [],
    });
    const again = await s.createWithKey(await alice.session(), key, {
      title: '手順',
      markdown: '本文',
    });
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({ id, aiGenerated: false });
  });

  it('ほかの人は同じ値でも別のノートを作る', async () => {
    const s = setup();
    const key = crypto.randomUUID();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const ids = [];
    for (const token of [alice, bob]) {
      const res = await s.createWithKey(token, key, { title: '手順' });
      expect(res.status).toBe(201);
      ids.push(((await res.json()) as { id: string }).id);
    }
    expect(new Set(ids).size).toBe(2);
    expect(await listedIds(s, bob)).toEqual([ids[1]]);
  });

  it('空白を含むか 255 文字を超える値は 400 で、ノートは作らない', async () => {
    const s = setup();
    const token = s.user('alice').token();
    for (const key of ['a b', 'x'.repeat(256)]) {
      await expectProblem(await s.createWithKey(token, key, { title: '手順' }), 400, 'BAD_REQUEST');
    }
    expect(await listedIds(s, token)).toEqual([]);
    expect((await s.createWithKey(token, 'x'.repeat(255), { title: '手順' })).status).toBe(201);
  });
});

describe('GET /notes', () => {
  interface Page {
    notes: { id: string; title: string }[];
    nextCursor: string | null;
  }

  /** alice と bob が、1 分ずつ時刻をずらして書いた公開・非公開のノート。古い順に作る */
  const withNotes = async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const aliceToken = alice.token();
    const bobToken = bob.token();
    const write = async (token: string, minute: number, body: object) => {
      s.setNow(new Date(now.getTime() + minute * 60_000));
      return s.createPublished(token, body);
    };
    const ids = {
      alicePublic: await write(aliceToken, 0, {
        title: 'A 公開',
        tags: ['設計'],
        aiGenerated: true,
        markdown: '本文',
      }),
      alicePrivate: await write(aliceToken, 1, {
        title: 'A 非公開',
        tags: ['設計'],
        markdown: '本文',
        visibility: 'private',
      }),
      bobPublic: await write(bobToken, 2, { title: 'B 公開', tags: ['運用'], markdown: '本文' }),
      bobPrivate: await write(bobToken, 3, {
        title: 'B 非公開',
        tags: ['設計'],
        markdown: '本文',
        visibility: 'private',
      }),
    };
    const list = async (query: string, authorization = aliceToken) => {
      const res = await s.request(`/notes${query}`, authorization);
      expect(res.status).toBe(200);
      return (await res.json()) as Page;
    };
    const idsOf = (page: Page) => page.notes.map((n) => n.id);
    return { ...s, alice, bob, aliceToken, bobToken, ids, list, idsOf };
  };

  it('公開ノートと自分の非公開ノートを、公開した日時の新しい順に、本文なしで返す。他人の非公開ノートは返さない', async () => {
    const { list, idsOf, ids, alice } = await withNotes();
    const page = await list('');
    expect(idsOf(page)).toEqual([ids.bobPublic, ids.alicePrivate, ids.alicePublic]);
    expect(page.nextCursor).toBeNull();
    expect(page.notes[2]).toEqual({
      id: ids.alicePublic,
      published: true,
      publishedRevision: 1,
      title: 'A 公開',
      number: 1,
      tags: ['設計'],
      emoji: null,
      aiGenerated: true,
      author: alice.owner,
      visibility: 'public',
      status: 'normal',
      createdByType: 'agent',
      lastEditedByType: 'agent',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      likeCount: 0,
      commentCount: 0,
    });
  });

  it('管理者のトークンでも、他人の非公開ノートは返さない', async () => {
    const { list, idsOf, ids, user } = await withNotes();
    const admin = user('admin', { role: 'admin' }).token({ scopes: ['notes:read'] });
    expect(idsOf(await list('', admin))).toEqual([ids.bobPublic, ids.alicePublic]);
  });

  it('下書きを直しても一覧の題と位置は変わらず、公開し直すと先頭に移る', async () => {
    const { list, idsOf, ids, patch, publish, aliceToken, bobToken, setNow } = await withNotes();
    setNow(new Date(now.getTime() + 10 * 60_000));
    expect(
      (await patch(`/notes/${ids.alicePublic}`, aliceToken, '0', { title: '直した' })).status,
    ).toBe(200);
    const before = await list('', bobToken);
    expect(idsOf(before)).toEqual([ids.bobPrivate, ids.bobPublic, ids.alicePublic]);
    expect(before.notes[2]?.title).toBe('A 公開');

    expect((await publish(`/notes/${ids.alicePublic}`, aliceToken, '1')).status).toBe(200);
    const after = await list('', bobToken);
    expect(idsOf(after)).toEqual([ids.alicePublic, ids.bobPrivate, ids.bobPublic]);
    expect(after.notes[0]?.title).toBe('直した');
  });

  it('自分のまだ公開していないノートは、下書きの題で published: false として返す。ほかの人には返さない', async () => {
    const { list, idsOf, createNote, aliceToken, bobToken, setNow } = await withNotes();
    setNow(new Date(now.getTime() + 10 * 60_000));
    const draftId = await createNote(aliceToken, { title: '書きかけ', markdown: '#設計' });
    const mine = await list('');
    expect(mine.notes[0]).toMatchObject({
      id: draftId,
      published: false,
      title: '書きかけ',
      tags: [],
    });
    expect(idsOf(await list('', bobToken))).not.toContain(draftId);
  });

  it('state=published なら、自分のまだ公開していないノートを除き、続きも同じ範囲で読める', async () => {
    const { list, idsOf, ids, createNote, aliceToken, setNow } = await withNotes();
    setNow(new Date(now.getTime() + 10 * 60_000));
    await createNote(aliceToken, { title: '書きかけ', markdown: '本文' });
    const published = [ids.bobPublic, ids.alicePrivate, ids.alicePublic];
    expect(idsOf(await list('?state=published'))).toEqual(published);
    const first = await list('?state=published&limit=2');
    const rest = await list(`?state=published&limit=2&cursor=${first.nextCursor}`);
    expect([...idsOf(first), ...idsOf(rest)]).toEqual(published);
  });

  it('state が published でなければ 400', async () => {
    const { request, aliceToken } = await withNotes();
    expect((await request('/notes?state=unpublished', aliceToken)).status).toBe(400);
  });

  it('author（持ち主のユーザー名）・tag・updatedSince で絞り込む', async () => {
    const { list, idsOf, ids } = await withNotes();
    expect(idsOf(await list('?author=bob'))).toEqual([ids.bobPublic]);
    expect(idsOf(await list('?author=nobody'))).toEqual([]);
    expect(idsOf(await list(`?tag=${encodeURIComponent('設計')}`))).toEqual([
      ids.alicePrivate,
      ids.alicePublic,
    ]);
    // 時差付きの時刻。その時刻ちょうどに更新したノートも含む
    const since = encodeURIComponent('2026-11-26T10:01:00+09:00');
    expect(idsOf(await list(`?updatedSince=${since}`))).toEqual([ids.bobPublic, ids.alicePrivate]);
    expect(
      idsOf(await list(`?author=alice&tag=${encodeURIComponent('設計')}&updatedSince=${since}`)),
    ).toEqual([ids.alicePrivate]);
  });

  it('limit 件ずつ返し、nextCursor を cursor に付けると続きを返す。最後のページの nextCursor は null', async () => {
    const { list, idsOf, ids } = await withNotes();
    const first = await list('?limit=2');
    expect(idsOf(first)).toEqual([ids.bobPublic, ids.alicePrivate]);
    expect(first.nextCursor).toEqual(expect.any(String));
    const second = await list(`?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? '')}`);
    expect(idsOf(second)).toEqual([ids.alicePublic]);
    expect(second.nextCursor).toBeNull();
  });

  it('絞り込みは、続きのページにも同じ条件を付けて読む', async () => {
    const { list, idsOf, ids, bob } = await withNotes();
    const tag = `tag=${encodeURIComponent('設計')}`;
    const first = await list(`?${tag}&limit=1`, bob.token());
    expect(idsOf(first)).toEqual([ids.bobPrivate]);
    const second = await list(
      `?${tag}&limit=1&cursor=${encodeURIComponent(first.nextCursor ?? '')}`,
      bob.token(),
    );
    expect(idsOf(second)).toEqual([ids.alicePublic]);
    expect(second.nextCursor).toBeNull();
  });

  it('形の正しくない cursor は 400', async () => {
    const { request, aliceToken } = await withNotes();
    const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
    for (const cursor of [
      'not-a-cursor',
      encode('2026-11-26T01:00:00.000Z'),
      encode({ updatedAt: 'yesterday', id: crypto.randomUUID() }),
      encode({ updatedAt: '2026-11-26T01:00:00.000Z', id: 'not-a-uuid' }),
      encode({ updatedAt: '2026-11-26T01:00:00.000Z' }),
    ]) {
      await expectProblem(
        await request(`/notes?cursor=${encodeURIComponent(cursor)}`, aliceToken),
        400,
        'BAD_REQUEST',
      );
    }
  });

  it('limit が 1 から 100 の整数でないか、updatedSince に時差がないか 1970〜9999 年（UTC）の外なら 400', async () => {
    const { request, aliceToken } = await withNotes();
    for (const query of [
      '?limit=0',
      '?limit=101',
      '?limit=1.5',
      '?limit=abc',
      '?updatedSince=2026-11-26T10:00:00',
      '?updatedSince=yesterday',
      '?updatedSince=0000-01-01T00:00:00Z',
      '?updatedSince=1970-01-01T00:00:00%2B09:00',
      '?updatedSince=9999-12-31T23:59:59-09:00',
    ]) {
      await expectProblem(await request(`/notes${query}`, aliceToken), 400, 'BAD_REQUEST');
    }
    for (const query of [
      '?limit=100',
      '?updatedSince=1970-01-01T00:00:00Z',
      '?updatedSince=9999-12-31T23:59:59Z',
    ]) {
      expect((await request(`/notes${query}`, aliceToken)).status, query).toBe(200);
    }
  });

  it('トークンがなければ 401、スコープのないトークンは 403。読み取りだけのトークンで読める', async () => {
    const { request, alice } = await withNotes();
    const res = await request('/notes');
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(res, 401, 'UNAUTHORIZED');
    await expectProblem(await request('/notes', alice.token({ scopes: [] })), 403, 'FORBIDDEN');
    expect((await request('/notes', alice.token({ scopes: ['notes:read'] }))).status).toBe(200);
  });
});

describe('GET /notes/{id}.md', () => {
  it('表示中の版を指定したら改訂前の原文を返し、存在しない版や指定の誤りを最新版で代用しない', async () => {
    const { user, request, patch, publish, createPublished } = setup();
    const token = user('alice').token();
    const reader = await user('bob').session();
    const id = await createPublished(token, { markdown: '91,000円' });
    const path = `/notes/${id}`;
    expect((await patch(path, token, '0', { markdown: '59,000円' })).status).toBe(200);
    expect((await publish(path, token, '1')).status).toBe(200);
    expect(await (await request(`${path}.md?revision=1`, reader)).text()).toBe('91,000円');
    expect(await (await request(`${path}.md`, reader)).text()).toBe('59,000円');
    await expectProblem(await request(`${path}.md?revision=3`, reader), 404, 'NOT_FOUND');
    for (const revision of ['', '0', '-1', '1&revision=2', 'abc']) {
      await expectProblem(
        await request(`${path}.md?revision=${revision}`, reader),
        400,
        'BAD_REQUEST',
      );
    }
  });

  it('公開中の版の Markdown の原文だけを text/markdown で返す。そのあとの下書きは返さない', async () => {
    const { user, request, patch, createPublished } = setup();
    const token = user('alice').token();
    const id = await createPublished(token, { title: '題', markdown: '# 見出し\n\n公開した本文' });
    await patch(`/notes/${id}`, token, '0', { markdown: '書きかけ' });
    const res = await request(`/notes/${id}.md`, user('bob').token({ scopes: ['notes:read'] }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(await res.text()).toBe('# 見出し\n\n公開した本文');
  });

  it('ログインのセッションでも読める。読める範囲は GET /notes/{id} と同じで、読めなければ 404', async () => {
    const { user, request, createPublished } = setup();
    const alice = user('alice');
    const id = await createPublished(alice.token(), { markdown: '本文', visibility: 'private' });
    expect((await request(`/notes/${id}.md`, await alice.session())).status).toBe(200);
    const admin = user('admin', { role: 'admin' });
    for (const auth of [user('bob').token(), admin.token(), await admin.session()]) {
      await expectProblem(await request(`/notes/${id}.md`, auth), 404, 'NOT_FOUND');
    }
    await expectProblem(
      await request(`/notes/${crypto.randomUUID()}.md`, alice.token()),
      404,
      'NOT_FOUND',
    );
  });

  it('認証がなければ 401、notes:read のないトークンは 403', async () => {
    const { user, request, createPublished } = setup();
    const alice = user('alice');
    const id = await createPublished(alice.token(), { markdown: '本文' });
    const res = await request(`/notes/${id}.md`);
    await expectProblem(res, 401, 'UNAUTHORIZED');
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(
      await request(`/notes/${id}.md`, alice.token({ scopes: [] })),
      403,
      'FORBIDDEN',
    );
  });
});

describe('POST /me/notes.zip', () => {
  const post = (
    app: ReturnType<typeof setup>['app'],
    cookie: string,
    body: string,
    site = 'same-origin',
  ) =>
    app.request('/api/v1/me/notes.zip', {
      method: 'POST',
      headers: { cookie, 'sec-fetch-site': site },
      body: new URLSearchParams(body),
    });

  it('所有者の確認後に対象が消えたらZIPを開始せず404を返す', async () => {
    const { app, user, createNote, notes } = setup();
    const alice = user('alice');
    const id = await createNote(alice.token(), { markdown: '議事録' });
    vi.spyOn(notes, 'listOwnDraftsAfter').mockResolvedValueOnce([]);
    await expectProblem(
      await post(app, await alice.session(), `mode=selected&id=${id}&version=0`),
      404,
      'NOT_FOUND',
    );
  });

  it('選んだ後の追記は再確認するまで含めない。公開範囲と原稿の公開状況を区別する', async () => {
    const { app, user, createNote, createPublished, patch } = setup();
    const alice = user('alice');
    const token = alice.token();
    const cookie = await alice.session();
    const first = await createPublished(token, { markdown: '納期' });
    const second = await createPublished(token, { markdown: '訪問一覧' });
    const third = await createNote(token, { markdown: '草案' });
    const body = `mode=selected&id=${second}&version=0&id=${first}&version=0&id=${third}&version=0`;
    expect((await patch(`/notes/${first}`, token, '0', { markdown: '納期と原価' })).status).toBe(
      200,
    );
    await expectProblem(await post(app, cookie, body), 409, 'CONFLICT');
    const res = await post(app, cookie, body.replace(`${first}&version=0`, `${first}&version=1`));
    expect(res.status).toBe(200);
    const entries = [...readZip(await res.arrayBuffer()).values()].map(({ text }) => text);
    for (const [id, version, published, state] of [
      [first, 1, 1, 'changed'],
      [second, 0, 1, 'published'],
      [third, 0, null, 'unpublished'],
    ] as const) {
      const text = entries.find((value) => value.includes(id));
      expect(text).toContain('visibility: "public"');
      expect(text).toContain(`draft_version: ${version}
`);
      expect(text).toContain(`published_revision: ${published}
`);
      expect(text).toContain(`publication_state: "${state}"`);
    }
    for (const version of ['bad', '-1', '1.5', '', '0&version=0']) {
      await expectProblem(
        await post(app, cookie, `mode=selected&id=${first}&version=${version}`),
        400,
        'BAD_REQUEST',
      );
    }
  });

  it('本人の ZIP の中断を読み出しの失敗として記録しない', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    setupLogger();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { app, user, createNote } = setup();
    const alice = user('alice');
    await createNote(alice.token(), { markdown: '本文' });
    const res = await post(app, await alice.session(), 'mode=all');
    const reader = res.body?.getReader();
    await reader?.read();
    await reader?.cancel(new Error('ダウンロードをやめた')).catch(() => {});
    expect(consoleError).not.toHaveBeenCalled();
  });

  it('同じサイトのフォームから自分のノートを選んで書き出す。別の人のノートを混ぜると 404', async () => {
    const { app, user, createNote } = setup();
    const alice = user('alice');
    const cookie = await alice.session();
    const first = await createNote(alice.token(), { markdown: '選択その一' });
    const second = await createNote(alice.token(), { markdown: '選択その二' });
    await createNote(alice.token(), { markdown: '未選択のノート' });
    const other = await createNote(user('bob').token(), { markdown: '他人の下書き' });
    const body = `mode=selected&id=${first}&id=${second}`;
    await expectProblem(await post(app, cookie, body, 'cross-site'), 403, 'FORBIDDEN');
    await expectProblem(await post(app, cookie, `${body}&id=${other}`), 404, 'NOT_FOUND');
    const res = await post(app, cookie, body);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain('attachment;');
    const texts = [...readZip(await res.arrayBuffer()).values()].map(({ text }) => text).join('\n');
    expect(texts).toContain('選択その一');
    expect(texts).toContain('選択その二');
    expect(texts).not.toContain('未選択のノート');
    expect(texts).not.toContain('他人の下書き');
  });

  it('全件の ZIP だけで最新の下書きから添付の内容を読める', async () => {
    const { app, user, createPublished, patch } = setup();
    const alice = user('alice');
    const token = alice.token();
    const form = new FormData();
    form.set('file', new File(['添付の内容'], 'example.txt', { type: 'text/plain' }));
    const upload = await app.request('/api/v1/attachments', {
      method: 'POST',
      headers: credential(token),
      body: form,
    });
    expect(upload.status).toBe(201);
    const { url } = (await upload.json()) as { url: string };
    const id = await createPublished(token, { markdown: '公開中の本文' });
    expect((await patch(`/notes/${id}`, token, '0', { markdown: `[資料](${url})` })).status).toBe(
      200,
    );
    const res = await post(app, await alice.session(), 'mode=all');
    expect(res.status).toBe(200);
    const files = readZip(await res.arrayBuffer());
    const markdown = [...files.keys()].find((name) => name.endsWith('/README.md'));
    if (!markdown) throw new Error('ノートの Markdown がない');
    const body = files.get(markdown)?.text;
    expect(body).not.toContain('公開中の本文');
    expect(body).toMatch(/\[資料\]\((?:\.\/)?files\/1-example\.txt\)/);
    expect(files.get(markdown.replace('README.md', 'files/1-example.txt'))?.text).toBe(
      '添付の内容',
    );
  });

  it('形式や選択に誤りがあれば全件に広げず 400 を返す', async () => {
    const { app, user } = setup();
    const cookie = await user('alice').session();
    const id = '019b0000-0000-7000-8000-000000000000';
    for (const body of [
      '',
      'mode=other',
      'mode=selected',
      'mode=selected&id=bad',
      'mode=all&mode=selected',
      'mode=all&extra=1',
      `mode=all&id=${id}`,
      `mode=selected&id=${id}&id=${id.toUpperCase()}`,
      'mode=selected' +
        Array.from(
          { length: 1001 },
          (_, i) => `&id=019b0000-0000-7000-8000-${String(i).padStart(12, '0')}`,
        ).join(''),
    ]) {
      await expectProblem(await post(app, cookie, body), 400, 'BAD_REQUEST');
    }
    await expectProblem(
      await app.request('/api/v1/me/notes.zip', {
        method: 'POST',
        headers: { cookie, 'sec-fetch-site': 'same-origin' },
        body: 'mode=all',
      }),
      400,
      'BAD_REQUEST',
    );
  });
});

describe('GET /notes.zip', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** ZIP のファイルの中身を、先頭の YAML（どの値も JSON の書き方）と本文に分ける */
  const parse = (text = '') => {
    const [, yaml = '', markdown = ''] = /^---\n(.*?)\n---\n\n(.*)$/s.exec(text) ?? [];
    const entries = yaml.split('\n').map((line) => {
      const [, key = '', value = ''] = /^(\w+): (.*)$/.exec(line) ?? [];
      return [key, JSON.parse(value)] as const;
    });
    return { meta: Object.fromEntries(entries), markdown };
  };

  it('公開ノートを 1 件 1 ファイルの Markdown にして、ZIP で返す', async () => {
    const { user, request, notes, createPublished } = setup();
    const alice = user('alice').token();
    const body = '# 見出し\n\n---\n\n本文 [[題]]\n';
    const id = await createPublished(alice, {
      title: '題',
      tags: ['設計', 'GitHub Copilot'],
      aiGenerated: true,
      markdown: body,
    });
    await createPublished(user('bob').token(), { title: '二つ目', markdown: '二つ目の本文' });

    const res = await request('/notes.zip', await user('admin', { role: 'admin' }).session());
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toBe(
      'attachment; filename="knowledge-notes.zip"',
    );
    expect(res.headers.get('cache-control')).toBe('private, no-store');

    const files = readZip(await res.arrayBuffer());
    const number = (await notes.findById(id))?.number ?? 0;
    expect([...files.keys()]).toEqual([`${number}.md`, `${number + 1}.md`]);
    const file = files.get(`${number}.md`);
    // ZIP の日時は時差を持たないので、日本時間で入れる
    expect(file?.modified).toBe('2026-11-26T10:00:00');
    expect(parse(file?.text)).toEqual({
      meta: {
        id,
        number,
        title: '題',
        url: `https://knowledge.example.com/notes/${id}`,
        author: 'alice',
        author_name: 'alice さん',
        tags: ['設計', 'GitHub Copilot'],
        updated_at: now.toISOString(),
        ai_generated: true,
        last_edited_by: 'agent',
        status: 'normal',
      },
      markdown: body,
    });
    expect(parse(files.get(`${number + 1}.md`)?.text).markdown).toBe('二つ目の本文');
  });

  it('本文を変えず、同梱しない添付を元サイトの絶対 URL で 1 件ずつ YAML に載せる', async () => {
    const { user, request, createPublished } = setup();
    const pdf = '/files/11111111-1111-4111-8111-111111111111/%E8%B3%87%E6%96%99%201.pdf';
    const image = '/files/22222222-2222-4222-8222-222222222222/figure.png';
    const origin = 'https://knowledge.example.com';
    const body = [
      `[資料](${pdf})`,
      `資料は${origin}/files/55555555-5555-4555-8555-555555555555/a.pdfを参照。`,
      `![図](${image})`,
      `[再掲](${origin}${pdf})`,
      `[日本語](${origin}/files/66666666-6666-4666-8666-666666666666/資料.pdf)`,
      '[空白]( /files/77777777-7777-4777-8777-777777777777/表.pdf )',
      '[外部](https://other.example.com/files/33333333-3333-4333-8333-333333333333/a.pdf)',
      '[不正なパス](/files/44444444-4444-4444-8444-444444444444/../../admin)',
    ].join('\n');
    await createPublished(user('alice').token(), { title: '添付あり', markdown: body });

    const res = await request('/notes.zip', await user('admin', { role: 'admin' }).session());
    const files = readZip(await res.arrayBuffer());
    expect([...files.keys()]).toEqual(['1.md']);
    const { meta, markdown } = parse(files.get('1.md')?.text);
    expect(meta.omitted_attachments).toEqual([
      `${origin}${pdf}`,
      `${origin}/files/55555555-5555-4555-8555-555555555555/a.pdf`,
      `${origin}${image}`,
      `${origin}/files/66666666-6666-4666-8666-666666666666/${encodeURIComponent('資料.pdf')}`,
      `${origin}/files/77777777-7777-4777-8777-777777777777/${encodeURIComponent('表.pdf')}`,
    ]);
    expect(markdown).toBe(body);
  });

  it('文章に直接書いた添付 URL を日本語の手前で区切り、末尾の記号を除く', async () => {
    const { user, request, createPublished } = setup();
    const origin = 'https://knowledge.example.com';
    const a = `${origin}/files/11111111-1111-4111-8111-111111111111/a.pdf`;
    const b = `${origin}/files/22222222-2222-4222-8222-222222222222/b.pdf`;
    const c = `${origin}/files/33333333-3333-4333-8333-333333333333/c.pdf`;
    const d = '/files/44444444-4444-4444-8444-444444444444/d.pdf';
    const markdown = `資料は${a}と${b}です（2024/01/01更新）。See **${c}**. 資料 ${d}を参照`;
    const token = user('alice').token();
    await createPublished(token, { title: '資料', markdown });
    const res = await request('/notes.zip', await user('admin', { role: 'admin' }).session());
    const files = readZip(await res.arrayBuffer());
    expect(parse(files.get('1.md')?.text).meta.omitted_attachments).toEqual([a, b, c, origin + d]);
  });

  it.each([
    '詳細(URLを参照)',
    '(URL, 次の資料)',
    'URL→次へ',
    'URL[[設計]]',
    'See "URL".',
    'URL<br>',
  ])('文章の記号を添付の名前に含めない（%s）', async (sentence) => {
    const { user, request, createPublished } = setup();
    const url = 'https://knowledge.example.com/files/11111111-1111-4111-8111-111111111111/a.pdf';
    const token = user('alice').token();
    await createPublished(token, { title: '資料', markdown: sentence.replace('URL', url) });
    const res = await request('/notes.zip', await user('admin', { role: 'admin' }).session());
    const files = readZip(await res.arrayBuffer());
    expect(parse(files.get('1.md')?.text).meta.omitted_attachments).toEqual([url]);
  });

  it('題や表示名に引用符・コロン・改行・--- があっても、先頭の YAML の外に出ない', async () => {
    const { user, request, notes, createPublished } = setup();
    const alice = user('alice');
    await createPublished(alice.token(), { title: '題', tags: ['設計'], markdown: '本文' });
    const title = '"a": \'b\' #c\n---\nauthor: mallory\n\\';
    const [note] = await notes.listPublicAfter(0, 1);
    if (note === undefined) throw new Error('公開したノートがない');
    vi.spyOn(notes, 'listPublicAfter').mockResolvedValue([
      { ...note, title, tags: ['a, b]', title], owner: { ...note.owner, displayName: title } },
    ]);

    const res = await request('/notes.zip', await user('admin', { role: 'admin' }).session());
    const files = readZip(await res.arrayBuffer());
    const { meta, markdown } = parse(files.get(`${note.number}.md`)?.text);
    expect(meta).toMatchObject({
      title,
      author: 'alice',
      author_name: title,
      tags: ['a, b]', title],
    });
    expect(markdown).toBe('本文');
  });

  it('管理者の非公開ノート、下書き、ゴミ箱のノートは本人にもほかの管理者にも入れない', async () => {
    const { user, request, patch, createNote, createPublished, trash } = setup();
    const alice = user('alice', { role: 'admin' });
    const token = alice.token();
    const shown = await createPublished(token, { title: '公開', markdown: '公開した本文' });
    await patch(`/notes/${shown}`, token, '0', { markdown: '書きかけ' });
    await createPublished(token, { markdown: '非公開の本文', visibility: 'private' });
    await createPublished(user('bob').token(), { markdown: '他人の秘密', visibility: 'private' });
    await createNote(token, { markdown: '下書きの本文' });
    await trash(await createPublished(token, { markdown: '捨てた本文' }), token);

    for (const auth of [await user('admin', { role: 'admin' }).session(), await alice.session()]) {
      const files = readZip(await (await request('/notes.zip', auth)).arrayBuffer());
      expect([...files.values()].map(({ text }) => parse(text).markdown)).toEqual(['公開した本文']);
    }
  });

  it('公開ノートが 1 つもなければ、空の ZIP を返す', async () => {
    const { user, request } = setup();
    const res = await request('/notes.zip', await user('admin', { role: 'admin' }).session());
    expect(res.status).toBe(200);
    expect(readZip(await res.arrayBuffer()).size).toBe(0);
  });

  it('認証がなければ 401、一般利用者と管理者のトークンは 403', async () => {
    const { user, request } = setup();
    const res = await request('/notes.zip');
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(res, 401, 'UNAUTHORIZED');
    const member = user('alice');
    const admin = user('bob', { role: 'admin' });
    for (const auth of [await member.session(), member.token(), admin.token()]) {
      await expectProblem(await request('/notes.zip', auth), 403, 'FORBIDDEN');
    }
  });

  /** 1 ページ目は limit 件のノートを返し、続きは next が決める */
  const pagedNotes = async (next: () => Promise<PublicNote[]>) => {
    const s = setup();
    const token = s.user('alice').token();
    await s.createPublished(token, { title: '題', markdown: '本文' });
    const [note] = await s.notes.listPublicAfter(0, 1);
    if (note === undefined) throw new Error('公開したノートがない');
    const reads = vi
      .spyOn(s.notes, 'listPublicAfter')
      .mockImplementation(async (afterNumber, limit) =>
        afterNumber === 0
          ? Array.from({ length: limit }, (_, i) => ({ ...note, number: i + 1 }))
          : next(),
      );
    return {
      reads,
      res: await s.request('/notes.zip', await s.user('admin', { role: 'admin' }).session()),
    };
  };

  it('途中で読めなくなったら、終わった ZIP に見せずにダウンロードを壊し、記録する', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    setupLogger();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { res } = await pagedNotes(() => Promise.reject(new Error('DB が落ちた')));

    expect(res.status).toBe(200);
    await expect(res.arrayBuffer()).rejects.toThrow('DB が落ちた');
    expect(consoleError).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(consoleError.mock.calls[0]?.[0]))).toMatchObject({
      level: 'ERROR',
      logger: 'api',
      message: '公開ノートの書き出しが途中で止まった',
    });
  });

  it('サーバーの時間帯と夏時間の切り替わりによらず、ファイルの日時は全体設定の時間帯の時計になる', async () => {
    vi.stubEnv('TZ', 'America/New_York');
    const { user, request, notes, createPublished, siteSettings } = setup();
    const alice = user('alice').token();
    await createPublished(alice, { title: '題', markdown: '本文' });
    const [note] = await notes.listPublicAfter(0, 1);
    if (note === undefined) throw new Error('公開したノートがない');
    vi.spyOn(notes, 'listPublicAfter').mockResolvedValue([
      { ...note, number: 1, updatedAt: new Date('2026-03-07T20:00:00Z') },
      { ...note, number: 2, updatedAt: new Date('2026-10-31T20:00:00Z') },
      // ニューヨークの時計にない時刻（3/8 の 2 時台）
      { ...note, number: 3, updatedAt: new Date('2026-03-07T17:30:00Z') },
    ]);

    const res = await request('/notes.zip', await user('admin', { role: 'admin' }).session());
    const files = readZip(await res.arrayBuffer());
    expect([...files.values()].map((file) => file.modified)).toEqual([
      '2026-03-08T05:00:00',
      '2026-11-01T05:00:00',
      '2026-03-08T02:30:00',
    ]);

    await siteSettings.update({ ...INITIAL_SITE_SETTINGS, timeZone: 'America/New_York' }, null, {
      action: 'settings.changed',
      actorId: null,
      targetId: null,
      at: now,
      detail: 'America/New_York',
    });
    const again = await request('/notes.zip', await user('root', { role: 'admin' }).session());
    expect([...readZip(await again.arrayBuffer()).values()].map((file) => file.modified)).toEqual([
      '2026-03-07T15:00:00',
      '2026-10-31T16:00:00',
      '2026-03-07T12:30:00',
    ]);
  });

  it('ZIP に入れられる 65,535 件を超えたら、件数の合わない ZIP にせずにダウンロードを壊す', async () => {
    const { user, request, notes, createPublished } = setup();
    const alice = user('alice').token();
    await createPublished(alice, { title: '題', markdown: '本文' });
    const [note] = await notes.listPublicAfter(0, 1);
    if (note === undefined) throw new Error('公開したノートがない');
    vi.spyOn(notes, 'listPublicAfter')
      .mockResolvedValueOnce(Array.from({ length: 65_536 }, (_, i) => ({ ...note, number: i + 1 })))
      .mockResolvedValue([]);

    const res = await request('/notes.zip', await user('admin', { role: 'admin' }).session());
    await expect(res.arrayBuffer()).rejects.toThrow('65535');
    // 件数が多いので、遅い機械でも時間の上限に掛からないようにする
  }, 60_000);

  it('受け取る側が止まっている間は続きのページを読まず、途中でやめても失敗として記録しない', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    setupLogger();
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const { res, reads } = await pagedNotes(async () => []);

    const reader = res.body?.getReader();
    await reader?.read();
    expect(reads).toHaveBeenCalledTimes(1);
    await reader?.cancel(new Error('ダウンロードをやめた')).catch(() => {});
    expect(reads).toHaveBeenCalledTimes(1);
    expect(consoleError).not.toHaveBeenCalled();
  });
});

describe('GET /notes/{id}', () => {
  it('自分の非公開ノートは読める。他人の非公開ノートは 404、公開ノートは読める', async () => {
    const { user, request, createPublished } = setup();
    const alice = user('alice');
    const write = alice.token();
    const privateId = await createPublished(write, { title: '自分用', visibility: 'private' });
    const publicId = await createPublished(write, { title: 'みんな用' });
    const bob = user('bob').token({ scopes: ['notes:read'] });

    // 書き込み可のトークンは読み取りも含む
    const own = await request(`/notes/${privateId}`, write);
    expect(own.status).toBe(200);
    expect(await own.json()).toMatchObject({
      id: privateId,
      title: '自分用',
      visibility: 'private',
    });

    await expectProblem(await request(`/notes/${privateId}`, bob), 404, 'NOT_FOUND');

    const shared = await request(`/notes/${publicId}`, bob);
    expect(shared.status).toBe(200);
    expect(await shared.json()).toMatchObject({
      id: publicId,
      title: 'みんな用',
      author: alice.owner,
    });
  });

  it('permissions.edit は書き換えられる持ち主だけ、like は持ち主も含めて読める人みな true', async () => {
    const { user, request, createPublished } = setup();
    const alice = user('alice').token();
    const id = await createPublished(alice, { title: 'みんな用' });
    const bob = user('bob').token({ scopes: ['notes:read'] });
    const admin = user('admin', { role: 'admin' }).token();
    const permissionsOf = async (authorization: string) =>
      ((await (await request(`/notes/${id}`, authorization)).json()) as { permissions: unknown })
        .permissions;
    expect(await permissionsOf(alice)).toEqual({ edit: true, manage: true, like: true });
    expect(await permissionsOf(bob)).toEqual({ edit: false, manage: false, like: true });
    expect(await permissionsOf(admin)).toEqual({ edit: false, manage: false, like: true });
  });

  it('トークン経由では、管理者でも他人の非公開ノートは読めない', async () => {
    const { user, request, createPublished } = setup();
    const id = await createPublished(user('alice').token(), {
      title: '自分用',
      visibility: 'private',
    });
    const admin = user('admin', { role: 'admin' }).token({ scopes: ['notes:read'] });
    await expectProblem(await request(`/notes/${id}`, admin), 404, 'NOT_FOUND');
  });

  it('公開中の版の内容と番号を返し、そのあとの下書きは返さない', async () => {
    const { user, request, patch, createPublished } = setup();
    const alice = user('alice');
    const token = alice.token();
    const id = await createPublished(token, {
      title: '公開した題',
      tags: ['公開したタグ'],
      aiGenerated: true,
      markdown: '公開した #本文',
    });
    await patch(`/notes/${id}`, token, '0', {
      title: '書きかけ',
      tags: ['書きかけのタグ'],
      markdown: '書きかけ',
    });
    const res = await request(`/notes/${id}?format=both`, token);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      id,
      number: 1,
      published: true,
      title: '公開した題',
      tags: ['公開したタグ'],
      emoji: null,
      aiGenerated: true,
      author: alice.owner,
      visibility: 'public',
      status: 'normal',
      createdByType: 'agent',
      lastEditedByType: 'agent',
      createdAt: now.toISOString(),
      updatedAt: now.toISOString(),
      firstPublishedAt: now.toISOString(),
      revision: 1,
      markdown: '公開した #本文',
      html: '<p>公開した #本文</p>',
      headings: [],
      likes: { count: 0, liked: false },
      bookmarked: false,
      muted: false,
      acceptsComments: true,
      successor: null,
      permissions: { edit: true, manage: true, like: true },
    });
  });

  it('format で返す本文を選ぶ。既定は HTML だけ', async () => {
    const { user, request, createPublished } = setup();
    const token = user('alice').token();
    const id = await createPublished(token, { title: 't', markdown: '本文' });
    const bodyOf = async (query: string) => {
      const res = await request(`/notes/${id}${query}`, token);
      expect(res.status).toBe(200);
      const { markdown, html } = (await res.json()) as { markdown?: string; html?: string };
      return { markdown, html };
    };
    expect(await bodyOf('')).toEqual({ markdown: undefined, html: '<p>本文</p>' });
    expect(await bodyOf('?format=html')).toEqual({ markdown: undefined, html: '<p>本文</p>' });
    expect(await bodyOf('?format=markdown')).toEqual({ markdown: '本文', html: undefined });
    expect(await bodyOf('?format=both')).toEqual({ markdown: '本文', html: '<p>本文</p>' });
    expect(await bodyOf('?format=none')).toEqual({ markdown: undefined, html: undefined });
  });

  it('公開中の版の見出しを、深さ・文字・アンカーで返す', async () => {
    const { user, request, createPublished } = setup();
    const token = user('alice').token();
    const id = await createPublished(token, {
      title: 't',
      markdown: '# 導入\n本文\n## 手順\n手順',
    });
    const res = await request(`/notes/${id}?format=none`, token);
    expect(await res.json()).toMatchObject({
      headings: [
        { depth: 1, text: '導入', anchor: '導入' },
        { depth: 2, text: '手順', anchor: '手順' },
      ],
    });
  });

  it('heading に見出しのアンカーを付けると、その見出しの節の Markdown だけを返す', async () => {
    const { user, request, createPublished } = setup();
    const token = user('alice').token();
    const markdown = '前置き\n# 導入\n本文\n## 手順\n手順の本文\n# 付録\n付録';
    const id = await createPublished(token, { title: 't', markdown });
    const res = await request(
      `/notes/${id}?format=markdown&heading=${encodeURIComponent('手順')}`,
      token,
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ markdown: '## 手順\n手順の本文\n', revision: 1 });
  });

  it('heading がその版の見出しになければ 404 の HEADING_NOT_FOUND。markdown 以外の format と一緒には使えず 400', async () => {
    const { user, request, createPublished } = setup();
    const token = user('alice').token();
    const id = await createPublished(token, { title: 't', markdown: '# 導入\n本文' });
    await expectProblem(
      await request(`/notes/${id}?format=markdown&heading=missing`, token),
      404,
      'HEADING_NOT_FOUND',
    );
    for (const format of ['html', 'both', 'none']) {
      await expectProblem(
        await request(`/notes/${id}?format=${format}&heading=${encodeURIComponent('導入')}`, token),
        400,
        'BAD_REQUEST',
      );
    }
  });

  it('存在しない ID や形の正しくない ID は 404', async () => {
    const { user, request } = setup();
    const token = user('alice').token();
    for (const id of ['id-999', 'not-a-uuid', '%20']) {
      await expectProblem(await request(`/notes/${id}`, token), 404, 'NOT_FOUND');
    }
  });
});

describe('GET /notes/{id}/backlinks', () => {
  /** alice の「設計の方針」と、そこへ 1 分ずつ時刻をずらしてリンクした公開・非公開のノート */
  const withLinks = async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const write = (minute: number, token: string, body: object) => {
      s.setNow(new Date(now.getTime() + minute * 60_000));
      return s.createPublished(token, body);
    };
    const target = await write(0, alice, { title: '設計の方針', markdown: '本文' });
    const ids = {
      bobPublic: await write(1, bob, { title: 'B 公開', markdown: '[[設計の方針]] を読む' }),
      alicePrivate: await write(2, alice, {
        title: 'A 非公開',
        markdown: '[[設計の方針]]',
        visibility: 'private',
      }),
      bobPrivate: await write(3, bob, {
        title: 'B 非公開',
        markdown: '[[設計の方針]]',
        visibility: 'private',
      }),
    };
    // ほかのノートへのリンクと、まだないノートへのリンクだけのノート
    await write(4, alice, { title: '関係ない', markdown: '[[B 公開]] と [[未作成]]' });
    const backlinks = async (authorization: string, id = target) => {
      const res = await s.request(`/notes/${id}/backlinks`, authorization);
      expect(res.status).toBe(200);
      return ((await res.json()) as { notes: { id: string }[] }).notes;
    };
    const idsOf = async (authorization: string, id = target) =>
      (await backlinks(authorization, id)).map((n) => n.id);
    return { ...s, alice, bob, target, ids, backlinks, idsOf };
  };

  it('そのノートへリンクしているノートを、一覧の見出しに公開中の版の番号とリンクのまわりを足して、公開した日時の新しい順に返す。他人の非公開ノートは管理者のトークンでも返さない', async () => {
    const { app, request, user, alice, bob, ids, backlinks, idsOf } = await withLinks();
    const liked = await app.request(`/api/v1/notes/${ids.bobPublic}/like`, {
      method: 'PUT',
      headers: credential(alice),
    });
    expect(liked.status).toBe(200);
    const listed = (await (await request('/notes', alice)).json()) as { notes: { id: string }[] };
    const summaryOf = (id: string) => noteSummary.parse(listed.notes.find((n) => n.id === id));
    // いいねの数も一覧と同じ（1 つ付けたノートは 1）
    expect(summaryOf(ids.bobPublic)).toMatchObject({ likeCount: 1 });
    expect(await backlinks(alice)).toEqual([
      {
        ...summaryOf(ids.alicePrivate),
        revision: 1,
        context: { heading: null, sentence: '[[設計の方針]]' },
      },
      {
        ...summaryOf(ids.bobPublic),
        revision: 1,
        context: { heading: null, sentence: '[[設計の方針]] を読む' },
      },
    ]);
    expect(await idsOf(alice)).toEqual([ids.alicePrivate, ids.bobPublic]);
    expect(await idsOf(bob)).toEqual([ids.bobPrivate, ids.bobPublic]);
    const admin = user('admin', { role: 'admin' }).token({ scopes: ['notes:read'] });
    expect(await idsOf(admin)).toEqual([ids.bobPublic]);
  });

  it('ノートは通し番号（number）を持ち、本文に #番号 と書いたノートもバックリンクに並ぶ', async () => {
    const { request, createPublished, alice, bob, target, ids, idsOf } = await withLinks();
    const res = await request(`/notes/${target}`, bob);
    const { number } = (await res.json()) as { number: number };
    expect(number).toBeGreaterThan(0);
    const byNumber = await createPublished(bob, {
      title: '番号で参照',
      markdown: `#${number} を参照`,
    });

    expect(await idsOf(alice)).toEqual([byNumber, ids.alicePrivate, ids.bobPublic]);
  });

  it('リンク先を改題して公開し直しても、リンク元を公開し直さずに返す。改題のあとで前の題に書いたリンクはつながらない', async () => {
    const { patch, publish, createPublished, alice, target, ids, idsOf } = await withLinks();
    expect((await patch(`/notes/${target}`, alice, '0', { title: '検索の方針' })).status).toBe(200);
    expect((await publish(`/notes/${target}`, alice, '1')).status).toBe(200);
    await createPublished(alice, { title: '改題のあと', markdown: '[[設計の方針]]' });

    expect(await idsOf(alice)).toEqual([ids.alicePrivate, ids.bobPublic]);
  });

  it('リンクのまわりは、リンク元を公開し直したときの版のものに替わる。下書きを書き換えただけでは替わらない', async () => {
    const { patch, publish, alice, bob, ids, backlinks } = await withLinks();
    const bobPublic = async () => (await backlinks(alice)).find((n) => n.id === ids.bobPublic);
    const rewritten = '## 手順\n先に [[設計の方針]] を読み直す';
    expect((await patch(`/notes/${ids.bobPublic}`, bob, '0', { markdown: rewritten })).status).toBe(
      200,
    );
    expect(await bobPublic()).toMatchObject({
      revision: 1,
      context: { heading: null, sentence: '[[設計の方針]] を読む' },
    });

    expect((await publish(`/notes/${ids.bobPublic}`, bob, '1')).status).toBe(200);
    expect(await bobPublic()).toMatchObject({
      revision: 2,
      context: {
        heading: { text: '手順', anchor: '手順' },
        sentence: '先に [[設計の方針]] を読み直す',
      },
    });
  });

  it('リンク元を公開し直してリンクを外すと、返さなくなる。下書きで外しただけなら返す', async () => {
    const { patch, publish, alice, bob, ids, idsOf } = await withLinks();
    expect((await patch(`/notes/${ids.bobPublic}`, bob, '0', { markdown: '外した' })).status).toBe(
      200,
    );
    expect(await idsOf(alice)).toEqual([ids.alicePrivate, ids.bobPublic]);

    expect((await publish(`/notes/${ids.bobPublic}`, bob, '1')).status).toBe(200);
    expect(await idsOf(alice)).toEqual([ids.alicePrivate]);
  });

  it('同じ題のノートがあっても、ID で指したリンクは選んだノートにだけ付き、何度書いても 1 件。選び直して公開し直すと移る', async () => {
    const { setNow, createPublished, patch, publish, alice, bob, idsOf } = await withLinks();
    setNow(new Date(now.getTime() + 10 * 60_000));
    const mine = await createPublished(alice, { title: '環境構築', markdown: '自分の手順' });
    const colleagues = await createPublished(bob, { title: '環境構築', markdown: '同僚の手順' });
    const source = await createPublished(alice, {
      title: '新人向け',
      markdown: `[環境構築](/notes/${colleagues}) と [もう一度](/notes/${colleagues})`,
    });

    expect(await idsOf(alice, colleagues)).toEqual([source]);
    expect(await idsOf(alice, mine)).toEqual([]);

    const repointed = `[環境構築](/notes/${mine})`;
    expect((await patch(`/notes/${source}`, alice, '0', { markdown: repointed })).status).toBe(200);
    expect((await publish(`/notes/${source}`, alice, '1')).status).toBe(200);
    expect(await idsOf(alice, colleagues)).toEqual([]);
    expect(await idsOf(alice, mine)).toEqual([source]);
    expect(await idsOf(bob, mine)).toEqual([source]);
  });

  it('ノートを読めなければ、GET /notes/{id} と同じく 404（他人の非公開、まだ公開していない、存在しない ID）', async () => {
    const { request, user, createNote, alice, ids } = await withLinks();
    const admin = user('admin', { role: 'admin' }).token({ scopes: ['notes:read'] });
    for (const token of [alice, admin]) {
      await expectProblem(
        await request(`/notes/${ids.bobPrivate}/backlinks`, token),
        404,
        'NOT_FOUND',
      );
    }
    const draft = await createNote(alice, { title: '書きかけ' });
    for (const id of [draft, crypto.randomUUID(), 'not-a-uuid']) {
      await expectProblem(await request(`/notes/${id}/backlinks`, alice), 404, 'NOT_FOUND');
    }
  });

  it('トークンがなければ 401、スコープのないトークンは 403。読み取りだけのトークンで読める', async () => {
    const { request, user, target, ids, idsOf } = await withLinks();
    const res = await request(`/notes/${target}/backlinks`);
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(res, 401, 'UNAUTHORIZED');
    const carol = user('carol');
    await expectProblem(
      await request(`/notes/${target}/backlinks`, carol.token({ scopes: [] })),
      403,
      'FORBIDDEN',
    );
    expect(await idsOf(carol.token({ scopes: ['notes:read'] }))).toEqual([ids.bobPublic]);
  });
});

describe('/notes/{id}/draft/relations', () => {
  /** bob の「直前のコミットを取り消す」と、その例外を書いた alice の「push 済みの変更を取り消す」 */
  const withNotes = async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const target = await s.createPublished(bob, {
      title: '直前のコミットを取り消す',
      markdown: '## 取り消す\ngit reset で取り消す。',
    });
    const source = await s.createPublished(alice, {
      title: 'push 済みの変更を取り消す',
      markdown: '## 打ち消す\ngit revert で打ち消す。',
    });
    const relation = {
      kind: 'exception_to',
      condition: '共有ブランチに push 済みのとき',
      source: { heading: '打ち消す', evidence: 'git revert で打ち消す。' },
      target: {
        noteId: target,
        revision: 1,
        heading: '取り消す',
        evidence: 'git reset で取り消す。',
      },
    };
    const path = `/notes/${source}/draft/relations`;
    return { ...s, alice, bob, source, target, relation, path };
  };

  it('付けた関係は下書きだけに入り、公開すると両方のノートのつながりに、向きと根拠を付けて出る。外して公開すると消える', async () => {
    const { app, patch, publish, request, alice, bob, source, target, relation, path } =
      await withNotes();
    const res = await patch(path, alice, '"0"', { add: [relation] });
    expect(res.status).toBe(200);
    const changed = await res.json();
    expect(changed).toMatchObject({
      version: 1,
      hasUnpublishedChanges: true,
      relations: [
        {
          kind: 'exception_to',
          condition: '共有ブランチに push 済みのとき',
          note: { id: target, url: `/notes/${target}`, revision: 1 },
          source: { ...relation.source, found: true },
          target: { heading: '取り消す', revision: 1, found: true },
        },
      ],
    });
    expect(changed).not.toHaveProperty('markdown');
    const { id, title, version, relations } = changed;
    expect(await (await request(path, alice)).json()).toEqual({ id, title, version, relations });
    const connections = async (note: string, revision: number, authorization: string) =>
      (await request(`/notes/${note}/connections?revision=${revision}`, authorization)).json();
    expect(await connections(target, 1, bob)).toMatchObject({ typedRelations: [] });

    // 確かめた関係と違えば公開しない（確かめたあとに、AI が付けたとき）
    const seen = { visibility: 'public', publishedRevision: 1 };
    const send = (relationIds: string[]) =>
      publish(`/notes/${source}`, alice, '"1"', { ...seen, relationIds });
    const refused = await send([]);
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'PUBLISH_TARGET_CHANGED',
      data: { current: { relationIds: [relations[0].id], relationsChanged: true } },
    });
    const released = await send([relations[0].id]);
    expect(await released.json()).toMatchObject({
      relationIds: [relations[0].id],
      relationsChanged: false,
    });
    const evidence = {
      kind: 'exception_to',
      condition: '共有ブランチに push 済みのとき',
      sourceEvidence: {
        noteId: source,
        revision: 2,
        heading: { text: '打ち消す', anchor: '打ち消す' },
        text: 'git revert で打ち消す。',
      },
      targetEvidence: {
        noteId: target,
        revision: 1,
        heading: { text: '取り消す', anchor: '取り消す' },
        text: 'git reset で取り消す。',
      },
    };
    expect(await connections(target, 1, bob)).toMatchObject({
      typedRelations: [{ ...evidence, direction: 'incoming', note: { id: source, revision: 2 } }],
    });
    expect(await connections(source, 2, alice)).toMatchObject({
      typedRelations: [{ ...evidence, direction: 'outgoing', note: { id: target, revision: 1 } }],
    });

    // 種類と向きで絞る。合わなければ、残りがあるとも伝えない
    const narrowed = async (query: string) =>
      (await request(`/notes/${target}/connections?revision=1&${query}`, bob)).json();
    const exceptions = 'relationKinds[]=supplements&relationKinds[]=exception_to';
    expect(await narrowed(`${exceptions}&direction=incoming`)).toMatchObject({
      typedRelations: [{ ...evidence, direction: 'incoming' }],
    });
    for (const none of ['relationKinds[]=resolves', 'direction=outgoing']) {
      expect(await narrowed(none)).toMatchObject({
        typedRelations: [],
        relations: [],
        suggestions: [],
        truncated: false,
      });
    }
    for (const wrong of ['relationKinds[]=causes', 'direction=both']) {
      await expectProblem(
        await request(`/notes/${target}/connections?revision=1&${wrong}`, bob),
        400,
        'BAD_REQUEST',
      );
    }

    // 付けられた側の持ち主だけが、自分のノートから外して戻せる。付けた側には残る
    const hide = (method: string, authorization: string, note = target) =>
      app.request(`/api/v1/notes/${note}/relations/${relations[0].id}/hidden`, {
        method,
        headers: { authorization },
      });
    expect((await hide('PUT', alice)).status).toBe(404);
    expect((await hide('PUT', alice, source)).status).toBe(404);
    const hidden = await hide('PUT', bob);
    expect([hidden.status, await hidden.json()]).toEqual([200, { hidden: true }]);
    const listHidden = (who = bob) => request(`/notes/${target}/relations/hidden`, who);
    const hiddenOf = async () => (await (await listHidden()).json()).relations;
    expect((await listHidden(alice)).status).toBe(404);
    expect(await hiddenOf()).toMatchObject([
      {
        id: relations[0].id,
        kind: 'exception_to',
        condition: '共有ブランチに push 済みのとき',
        note: { id: source, title: 'push 済みの変更を取り消す' },
        source: { heading: '打ち消す', evidence: 'git revert で打ち消す。', found: true },
        target: { heading: '取り消す', evidence: 'git reset で取り消す。', found: true },
      },
    ]);
    expect(await connections(target, 1, alice)).toMatchObject({ typedRelations: [] });
    expect(await connections(source, 2, alice)).toMatchObject({
      typedRelations: [{ id: relations[0].id }],
    });
    expect(await (await hide('DELETE', bob)).json()).toEqual({ hidden: false });
    expect(await hiddenOf()).toEqual([]);
    expect(await connections(target, 1, alice)).toMatchObject({
      typedRelations: [{ id: relations[0].id }],
    });

    const removed = await patch(path, alice, '"1"', { remove: [relations[0].id] });
    expect(await removed.json()).toMatchObject({ version: 2, relations: [] });
    expect((await publish(`/notes/${source}`, alice, '"2"')).status).toBe(200);
    expect(await connections(target, 1, bob)).toMatchObject({ typedRelations: [] });
  });

  it('相手の ID は大文字で送っても同じノートに付く。相手を読めなくなったら、相手を伝えずに外せる', async () => {
    const { patch, putVisibility, request, alice, bob, target, relation, path } = await withNotes();
    const add = [{ ...relation, target: { ...relation.target, noteId: target.toUpperCase() } }];
    const added = await (await patch(path, alice, '"0"', { add })).json();
    expect(added.relations).toMatchObject([{ note: { id: target }, target: { found: true } }]);
    await expectProblem(
      await patch(path, alice, '"1"', { add: [relation] }),
      422,
      'RELATIONS_REFUSED',
    );

    expect((await putVisibility(target, bob, 'private')).status).toBe(200);
    const res = await (await request(path, alice)).text();
    expect(JSON.parse(res).relations).toMatchObject([
      { id: added.relations[0].id, note: null, target: null, source: { found: true } },
    ]);
    expect(res).not.toContain(target);
    expect(res).not.toContain('git reset');
    const remove = [added.relations[0].id];
    expect(await (await patch(path, alice, '"1"', { remove })).json()).toMatchObject({
      relations: [],
    });
  });

  it('条件は 1 行にまとめ、見えない文字だけのものと、文字の向きを変える文字の入ったものは断る', async () => {
    const { patch, alice, relation, path } = await withNotes();
    for (const condition of [' ', '\u200B\u2800', '共有\u202Eブランチ', '\u2066push\u2069']) {
      const res = await patch(path, alice, '"0"', { add: [{ ...relation, condition }] });
      await expectProblem(res, 400, 'BAD_REQUEST');
    }
    const lines = { ...relation, condition: ' push\n\t済みのとき ' };
    const res = await patch(path, alice, '"0"', { add: [lines] });
    expect(await res.json()).toMatchObject({ relations: [{ condition: 'push 済みのとき' }] });
  });

  it('本文を直した後は、直す前の版で関係を付けず、付いている関係も変えない', async () => {
    const { patch, request, alice, source, relation, path } = await withNotes();
    expect((await patch(path, alice, '"0"', { add: [relation] })).status).toBe(200);
    const markdown = '## 打ち消す\n書き直した。';
    expect((await patch(`/notes/${source}`, alice, '"1"', { markdown })).status).toBe(200);
    const { relations } = await (await request(path, alice)).json();
    expect(relations).toMatchObject([{ source: { found: false }, target: { found: true } }]);
    const remove = [relations[0].id];
    await expectProblem(await patch(path, alice, '"1"', { remove }), 409, 'CONFLICT');
    expect(await (await request(path, alice)).json()).toMatchObject({ version: 2, relations });
    await expectProblem(
      await patch(path, alice, undefined, { remove }),
      428,
      'PRECONDITION_REQUIRED',
    );
  });

  it('付けられないものは理由をすべて挙げて 422 で断り、何も書かない。形の違うものは 400', async () => {
    const { patch, request, createPublished, alice, bob, source, relation, path } =
      await withNotes();
    const hidden = await createPublished(bob, {
      title: '非公開',
      markdown: '## 取り消す\ngit reset で取り消す。',
      visibility: 'private',
    });
    const to = (over: object) => ({ ...relation, target: { ...relation.target, ...over } });
    const add = [
      relation,
      relation,
      to({ noteId: source }),
      to({ noteId: hidden }),
      to({ noteId: '00000000-0000-4000-8000-000000000000' }),
      to({ revision: 2 }),
      to({ evidence: '書いていない文' }),
      { ...relation, source: { heading: null, evidence: relation.source.evidence } },
      { ...relation, condition: null },
    ];
    const res = await patch(path, alice, '"0"', { add });
    expect(res.status).toBe(422);
    expect(await res.json()).toMatchObject({
      code: 'RELATIONS_REFUSED',
      data: {
        problems: [
          { index: 1, reason: 'duplicate' },
          { index: 2, reason: 'self' },
          { index: 3, reason: 'target_not_found' },
          { index: 4, reason: 'target_not_found' },
          { index: 5, reason: 'target_changed' },
          { index: 6, reason: 'target_evidence_not_found' },
          { index: 7, reason: 'source_evidence_not_found' },
          { index: 8, reason: 'condition_required' },
        ],
      },
    });
    for (const body of [
      {},
      { add: [{ ...relation, kind: 'related_to' }] },
      { add: [{ ...relation, condition: ' ' }] },
      { add: [{ ...relation, heading: '打ち消す' }] },
      { add: Array.from({ length: 21 }, () => relation) },
    ]) {
      expect((await patch(path, alice, '"0"', body)).status).toBe(400);
    }
    expect(await (await request(path, alice)).json()).toMatchObject({ version: 0, relations: [] });
  });

  it('20 件を超えて付けられない', async () => {
    const { patch, alice, relation, path } = await withNotes();
    const add = Array.from({ length: 20 }, (_, i) => ({ ...relation, condition: `条件 ${i}` }));
    expect((await patch(path, alice, '"0"', { add })).status).toBe(200);
    await expectProblem(
      await patch(path, alice, '"1"', { add: [relation] }),
      422,
      'TOO_MANY_RELATIONS',
    );
  });

  it('ほかの人には、公開ノートでも下書きの関係を読ませず、変えさせない', async () => {
    const { patch, request, alice, bob, relation, path } = await withNotes();
    expect((await patch(path, alice, '"0"', { add: [relation] })).status).toBe(200);
    expect((await request(path, bob)).status).toBe(404);
    expect((await patch(path, bob, '"1"', { remove: ['x'] })).status).toBe(403);
  });
});

describe('GET /notes/{id}/connections', () => {
  /** alice の「入口」。「手順」の節から bob の「設計の方針」へリンクし、bob の非公開ノートからもリンクされている */
  const withConnections = async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const target = await s.createPublished(bob, { title: '設計の方針', markdown: '本文' });
    const mentioned = await s.createPublished(bob, { title: '出荷の手順', markdown: '本文' });
    const source = await s.createPublished(alice, {
      title: '入口',
      markdown: '## 手順\n[[設計の方針]] と「出荷の手順」を読む。\n## 付録\n余談',
    });
    const hidden = await s.createPublished(bob, {
      title: 'B 非公開',
      markdown: '[[入口]]',
      visibility: 'private',
    });
    const connections = (
      authorization: string | undefined,
      query: Record<string, string> = {},
      id = source,
    ) =>
      s.request(
        `/notes/${id}/connections?${new URLSearchParams({ revision: '1', ...query })}`,
        authorization,
      );
    return { ...s, alice, bob, target, mentioned, source, hidden, connections };
  };

  it('節の参照と候補を、相手の URL・版と、根拠を付けて返す', async () => {
    const { request, putStatus, alice, bob, target, mentioned, source, connections } =
      await withConnections();
    expect((await putStatus(target, bob, 'outdated')).status).toBe(200);
    const res = await connections(alice, { heading: '手順' });
    expect(res.status).toBe(200);

    const connected = async (id: string) => {
      const note = (await (await request(`/notes/${id}`, alice)).json()) as Record<string, unknown>;
      const { number, title, author, visibility, status, updatedAt, revision } = note;
      const { aiGenerated, createdByType, lastEditedByType } = note;
      return {
        id,
        number,
        title,
        author,
        visibility,
        status,
        aiGenerated,
        createdByType,
        lastEditedByType,
        updatedAt,
        revision,
        url: `/notes/${id}`,
      };
    };
    const heading = { text: '手順', anchor: '手順' };
    const line = { noteId: source, revision: 1, heading };
    expect(await res.json()).toEqual({
      source: { id: source, title: '入口', url: `/notes/${source}`, revision: 1, heading },
      typedRelations: [],
      relations: [
        {
          kind: 'references',
          direction: 'outgoing',
          scope: 'section',
          note: await connected(target),
          evidence: { ...line, text: '[[設計の方針]] と「出荷の手順」を読む。' },
        },
      ],
      suggestions: [
        {
          note: await connected(mentioned),
          sharedTags: [],
          reasons: [
            {
              kind: 'title_mention',
              sameTitle: false,
              evidence: { ...line, text: '設計の方針 と「出荷の手順」を読む。' },
            },
          ],
        },
      ],
      truncated: false,
    });
    expect(await (await connections(alice, { heading: '付録' })).json()).toMatchObject({
      relations: [],
      suggestions: [],
      truncated: false,
    });
  });

  it('limit で relations と suggestions を合わせた件数を絞る。範囲の外の limit と、revision のない要求は 400', async () => {
    const { request, alice, source, connections } = await withConnections();
    const body = (await (await connections(alice, { limit: '1' })).json()) as {
      relations: unknown[];
      suggestions: unknown[];
      truncated: boolean;
    };
    expect(body.relations).toHaveLength(1);
    expect(body).toMatchObject({ suggestions: [], truncated: true });
    for (const limit of ['0', String(CONNECTIONS_MAX_LIMIT + 1)]) {
      await expectProblem(await connections(alice, { limit }), 400, 'BAD_REQUEST');
    }
    await expectProblem(await request(`/notes/${source}/connections`, alice), 400, 'BAD_REQUEST');
  });

  it('公開し直されていれば、見出しの有無によらず 409 でいまの版の番号を返す。その番号で読み直せる', async () => {
    const { patch, publish, alice, bob, source, connections } = await withConnections();
    await patch(`/notes/${source}`, alice, '0', { markdown: '## 新しい手順\n本文' });
    // 下書きを書き換えただけでは変わらない
    expect((await connections(bob)).status).toBe(200);
    expect((await publish(`/notes/${source}`, alice, '1')).status).toBe(200);

    const stale = await connections(bob, { heading: '手順' });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ code: 'REVISION_CHANGED', data: { revision: 2 } });
    expect((await connections(bob, { heading: '新しい手順', revision: '2' })).status).toBe(200);
    await expectProblem(
      await connections(bob, { heading: '手順', revision: '2' }),
      404,
      'HEADING_NOT_FOUND',
    );
  });

  it('起点を読めなければ 404、トークンがなければ 401、スコープがなければ 403。読み取りだけのトークンで読める', async () => {
    const { user, createNote, alice, hidden, connections } = await withConnections();
    const admin = user('admin', { role: 'admin' });
    const draft = await createNote(alice, { title: '書きかけ' });
    for (const [viewer, id] of [
      [alice, hidden],
      [admin.token({ scopes: ['notes:read'] }), hidden],
      [await admin.session(), hidden],
      [alice, draft],
      [alice, 'not-a-uuid'],
    ] as const) {
      await expectProblem(await connections(viewer, {}, id), 404, 'NOT_FOUND');
    }
    const anonymous = await connections(undefined);
    expect(anonymous.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(anonymous, 401, 'UNAUTHORIZED');
    const carol = user('carol');
    await expectProblem(await connections(carol.token({ scopes: [] })), 403, 'FORBIDDEN');
    expect((await connections(carol.token({ scopes: ['notes:read'] }))).status).toBe(200);
  });
});

describe('GET /notes/link-previews', () => {
  /** alice・bob の公開ノートと、読めないもの（bob の非公開、alice のまだ公開していないノートとゴミ箱のノート） */
  const withNotes = async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const ids = {
      alicePublic: await s.createPublished(alice, {
        title: '環境構築',
        markdown: '# 環境構築\n自分の手順の書き出し',
      }),
      bobPublic: await s.createPublished(bob, { title: '環境構築', markdown: '同僚の手順' }),
      bobPrivate: await s.createPublished(bob, {
        title: '非公開',
        markdown: '見せない',
        visibility: 'private',
      }),
      aliceDraft: await s.createNote(alice, { title: '書きかけ', markdown: '書きかけの本文' }),
      aliceTrashed: await s.createPublished(alice, { title: '捨てた', markdown: '捨てた本文' }),
    };
    expect((await s.trash(ids.aliceTrashed, alice)).status).toBe(204);
    const query = (noteIds: string[]) =>
      `/notes/link-previews?${noteIds.map((id) => `ids[]=${encodeURIComponent(id)}`).join('&')}`;
    const previews = async (authorization: string, noteIds: string[]) => {
      const res = await s.request(query(noteIds), authorization);
      expect(res.status).toBe(200);
      return ((await res.json()) as { notes: { id: string; title: string; excerpt: string }[] })
        .notes;
    };
    return { ...s, alice, bob, ids, query, previews };
  };

  it('題を一括で照合し、読める同名の候補だけを返す', async () => {
    const { request, alice, ids } = await withNotes();
    const response = await request('/notes/title-candidates', alice, {
      titles: ['環境構築', '非公開', '書きかけ', '捨てた'],
    });
    expect(response.status).toBe(200);
    const { notes } = (await response.json()) as { notes: { id: string }[] };
    expect(notes.map((note) => note.id).sort()).toEqual([ids.alicePublic, ids.bobPublic].sort());
  });

  it('読めるノートの公開中の版を、一覧の見出しに抜粋を足して、送った順に重ねずに返す。同じ題のノートも ID で分ける', async () => {
    const { request, alice, ids, previews } = await withNotes();
    const listed = (await (await request('/notes', alice)).json()) as { notes: { id: string }[] };
    const summaryOf = (id: string) => noteSummary.parse(listed.notes.find((n) => n.id === id));

    expect(await previews(alice, [ids.bobPublic, ids.alicePublic, ids.bobPublic])).toEqual([
      { ...summaryOf(ids.bobPublic), excerpt: '同僚の手順' },
      { ...summaryOf(ids.alicePublic), excerpt: '自分の手順の書き出し' },
    ]);
  });

  it('読めないもの（他人の非公開、まだ公開していない、ゴミ箱、ない ID、ID でない値）は返さず、エラーにもしない。管理者のトークンでも他人の非公開は返さない', async () => {
    const { user, alice, bob, ids, previews } = await withNotes();
    const all = [
      ids.bobPrivate,
      ids.aliceDraft,
      ids.aliceTrashed,
      crypto.randomUUID(),
      'not-a-uuid',
      ids.alicePublic,
    ];
    const admin = user('admin', { role: 'admin' }).token({ scopes: ['notes:read'] });
    for (const token of [alice, admin]) {
      expect((await previews(token, all)).map((n) => n.id)).toEqual([ids.alicePublic]);
    }
    expect((await previews(bob, all)).map((n) => n.id)).toEqual([ids.bobPrivate, ids.alicePublic]);
  });

  it('題と抜粋は公開中の版のもので、下書きの変更は混ぜない。公開し直すと替わる', async () => {
    const { patch, publish, alice, ids, previews } = await withNotes();
    const draft = { title: '環境構築（改）', markdown: '書き直した手順' };
    expect((await patch(`/notes/${ids.alicePublic}`, alice, '0', draft)).status).toBe(200);
    expect(await previews(alice, [ids.alicePublic])).toMatchObject([
      { title: '環境構築', excerpt: '自分の手順の書き出し' },
    ]);

    expect((await publish(`/notes/${ids.alicePublic}`, alice, '1')).status).toBe(200);
    expect(await previews(alice, [ids.alicePublic])).toMatchObject([
      { title: '環境構築（改）', excerpt: '書き直した手順' },
    ]);
  });

  it(`ids は 1〜${LINK_PREVIEW_MAX} 件。0 件と ${LINK_PREVIEW_MAX + 1} 件以上は 400`, async () => {
    const { request, alice, ids, query, previews } = await withNotes();
    const many = (n: number) => [ids.alicePublic, ...Array.from({ length: n - 1 }, () => 'x')];
    expect(await previews(alice, many(LINK_PREVIEW_MAX))).toHaveLength(1);
    await expectProblem(
      await request(query(many(LINK_PREVIEW_MAX + 1)), alice),
      400,
      'BAD_REQUEST',
    );
    await expectProblem(await request('/notes/link-previews', alice), 400, 'BAD_REQUEST');
  });

  it('トークンがなければ 401、スコープのないトークンは 403。読み取りだけのトークンと画面のセッションで読める', async () => {
    const { request, user, ids, query, previews } = await withNotes();
    const res = await request(query([ids.alicePublic]));
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(res, 401, 'UNAUTHORIZED');
    const carol = user('carol');
    await expectProblem(
      await request(query([ids.alicePublic]), carol.token({ scopes: [] })),
      403,
      'FORBIDDEN',
    );
    for (const auth of [carol.token({ scopes: ['notes:read'] }), await carol.session()]) {
      expect((await previews(auth, [ids.alicePublic])).map((n) => n.id)).toEqual([ids.alicePublic]);
    }
  });
});

describe('GET /internal/notes/{id}/html', () => {
  const reader = `Bearer ${WEB_READER_SECRET}`;

  it('画面サーバーの秘密の値で、公開ノートの公開中の版の変換済みの HTML と版の番号を読める', async () => {
    const { user, request, patch, createPublished } = setup();
    const token = user('alice').token();
    const id = await createPublished(token, { title: 't', markdown: '本文' });
    await patch(`/notes/${id}`, token, '0', { markdown: '書きかけ' });
    const res = await request(`/internal/notes/${id}/html`, reader);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ id, revision: 1, html: '<p>本文</p>' });
  });

  it('非公開ノートと、まだ公開していないノートは、持ち主のものでも 404', async () => {
    const { user, request, createNote, createPublished } = setup();
    const token = user('alice').token();
    const privateId = await createPublished(token, { title: 't', visibility: 'private' });
    const draftId = await createNote(token, { title: 't' });
    for (const id of [privateId, draftId]) {
      await expectProblem(await request(`/internal/notes/${id}/html`, reader), 404, 'NOT_FOUND');
    }
  });

  it('秘密の値がないか違えば 401。人のトークンでも読めない', async () => {
    const { user, request, createNote } = setup();
    const token = user('alice').token();
    const id = await createNote(token, { title: 't' });
    for (const authorization of [undefined, 'Bearer wrong', token]) {
      await expectProblem(
        await request(`/internal/notes/${id}/html`, authorization),
        401,
        'UNAUTHORIZED',
      );
    }
  });

  it('画面サーバーの秘密の値では、ほかの手続きを使えない', async () => {
    const { user, request, createNote } = setup();
    const id = await createNote(user('alice').token(), { title: 't' });
    await expectProblem(await request(`/notes/${id}`, reader), 401, 'UNAUTHORIZED');
  });
});

describe('PATCH /notes/{id}', () => {
  /** alice が書き込みのトークンで作ったノート（バージョン番号 0、版 1） */
  const withNote = async () => {
    const s = setup();
    const alice = s.user('alice');
    const token = alice.token();
    const id = await s.createNote(token, { title: '手順', markdown: '最初の本文' });
    return { ...s, alice, token, id };
  };

  it('確定した直後にほかの画面の保存が挟まっても、自分が書いた下書きを返し、その確認では公開しない', async () => {
    const { notes, user, request, patch, publish, createNote } = setup();
    const author = user('writer');
    const a = await author.session();
    const b = await author.session();
    const id = await createNote(a, { title: '競合の確認', markdown: '初稿' });
    const path = `/notes/${id}`;
    const update = notes.update.bind(notes);
    let once = true;
    // a の更新が確定したあと、a に応答を返す前に、b が同じノートを読んで保存する
    notes.update = async (...args) => {
      const result = await update(...args);
      if (once) {
        once = false;
        const current = await request(`${path}/draft`, b);
        const { version } = (await current.json()) as { version: number };
        expect(version).toBe(1);
        const second = await patch(path, b, String(version), { markdown: 'B' });
        expect(await second.json()).toMatchObject({ version: 2, markdown: 'B' });
      }
      return result;
    };

    const first = await patch(path, a, '0', { markdown: 'A' });
    expect(first.status).toBe(200);
    const saved = (await first.json()) as { version: number; markdown: string };
    expect(saved).toMatchObject({ version: 1, markdown: 'A' });
    const sent = await publish(path, a, String(saved.version), {
      visibility: 'public',
      publishedRevision: null,
    });
    await expectProblem(sent, 409, 'CONFLICT');
    expect((await request(path, a)).status).toBe(404);
    expect(await (await request(`${path}/draft`, a)).json()).toMatchObject({
      version: 2,
      markdown: 'B',
    });
  });

  it('If-Match のバージョン番号が合えば 200 で、バージョン番号を上げた下書きを返す', async () => {
    const { patch, token, id } = await withNote();
    const res = await patch(`/notes/${id}`, token, '"0"', { markdown: '書き直した本文' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      relationIds: [],
      relationsChanged: false,
      trashScope: expect.stringMatching(/^[0-9a-f]{64}$/),
      id,
      title: '手順',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '書き直した本文',
      visibility: 'public',
      readers: [],
      coEditors: [],
      editing: null,
      version: 1,
      publishedRevision: null,
      hasUnpublishedChanges: true,
      hasUnpublishedAgentEdits: true,
      createdByType: 'agent',
      lastEditedByType: 'agent',
      acceptsComments: true,
      secrets: { findings: [], complete: true },
      updatedAt: now.toISOString(),
    });
  });

  it('tags だけを送ると、題と本文はそのままでタグを置き換え、公開すると一覧のタグも変わる', async () => {
    const { patch, publish, request, token, id } = await withNote();
    expect((await publish(`/notes/${id}`, token, '0')).status).toBe(200);
    const res = await patch(`/notes/${id}`, token, '0', { tags: ['運用', '手順'] });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      title: '手順',
      tags: ['運用', '手順'],
      markdown: '最初の本文',
      hasUnpublishedChanges: true,
    });
    const listed = async () =>
      ((await (await request('/notes', token)).json()) as { notes: { tags: string[] }[] }).notes;
    expect((await listed())[0]?.tags).toEqual([]);
    expect((await publish(`/notes/${id}`, token, '1')).status).toBe(200);
    expect((await listed())[0]?.tags).toEqual(['運用', '手順']);
  });

  it('emoji だけを送ると、題・タグ・本文はそのままで絵文字を置き換え、null で外す', async () => {
    const { patch, publish, request, token, id } = await withNote();
    expect((await publish(`/notes/${id}`, token, '0')).status).toBe(200);
    const set = await patch(`/notes/${id}`, token, '0', { emoji: '📘' });
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({
      title: '手順',
      markdown: '最初の本文',
      emoji: '📘',
      hasUnpublishedChanges: true,
    });
    const listed = async () =>
      ((await (await request('/notes', token)).json()) as { notes: { emoji: string | null }[] })
        .notes;
    // 公開するまでは、ほかの人に見せる一覧の絵文字は変わらない
    expect((await listed())[0]?.emoji).toBeNull();
    expect((await publish(`/notes/${id}`, token, '1')).status).toBe(200);
    expect((await listed())[0]?.emoji).toBe('📘');

    const cleared = await patch(`/notes/${id}`, token, '1', { emoji: null });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({ emoji: null, hasUnpublishedChanges: true });
  });

  it('aiGenerated だけを送ると、題・本文はそのままで AI 生成の印を付け外しする。画面からも、トークンで付けた印を外せる', async () => {
    const { patch, publish, request, alice, token, id } = await withNote();
    const set = await patch(`/notes/${id}`, token, '0', { aiGenerated: true });
    expect(await set.json()).toMatchObject({ aiGenerated: true, hasUnpublishedChanges: true });
    expect((await publish(`/notes/${id}`, token, '1')).status).toBe(200);
    const listed = async () =>
      ((await (await request('/notes', token)).json()) as { notes: { aiGenerated: boolean }[] })
        .notes[0]?.aiGenerated;
    expect(await listed()).toBe(true);

    const cleared = await patch(`/notes/${id}`, await alice.session(), '1', { aiGenerated: false });
    expect(cleared.status).toBe(200);
    expect(await cleared.json()).toMatchObject({
      title: '手順',
      markdown: '最初の本文',
      aiGenerated: false,
      hasUnpublishedChanges: true,
    });
    // 公開するまでは、ほかの人に見せる一覧の印は変わらない
    expect(await listed()).toBe(true);
    expect((await publish(`/notes/${id}`, token, '2')).status).toBe(200);
    expect(await listed()).toBe(false);
  });

  it('aiGenerated を省いた更新では、トークンで本文をすべて書き直しても AI 生成の印は変わらない', async () => {
    const { patch, token, id } = await withNote();
    const unmarked = await patch(`/notes/${id}`, token, '0', { markdown: 'すべて書き直した本文' });
    expect(await unmarked.json()).toMatchObject({ aiGenerated: false });
    expect((await patch(`/notes/${id}`, token, '1', { aiGenerated: true })).status).toBe(200);
    const marked = await patch(`/notes/${id}`, token, '2', { markdown: 'もう一度書き直した本文' });
    expect(await marked.json()).toMatchObject({ aiGenerated: true });
  });

  it('絵文字 1 文字でなければ 400 で、下書きを変えない', async () => {
    const { patch, request, token, id } = await withNote();
    for (const emoji of ['あ', '📘📗', '📘'.repeat(8)]) {
      await expectProblem(await patch(`/notes/${id}`, token, '"0"', { emoji }), 400, 'BAD_REQUEST');
    }
    expect(await (await request(`/notes/${id}/draft`, token)).json()).toMatchObject({
      version: 0,
      emoji: null,
    });
  });

  it('If-Match は強い entity-tag（"1"）でも数字だけ（1）でも受け付ける', async () => {
    const { patch, token, id } = await withNote();
    expect((await patch(`/notes/${id}`, token, '"0"', { title: '一' })).status).toBe(200);
    const res = await patch(`/notes/${id}`, token, '1', { title: '二' });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ title: '二', markdown: '最初の本文', version: 2 });
  });

  it('本文の別の行を保存した後は、同じ語句が残っていても古い版で部分更新しない', async () => {
    const { patch, request, token, id } = await withNote();
    const path = `/notes/${id}`;
    const markdown = '最初の本文\n別の行';
    expect((await patch(path, token, '"0"', { markdown })).status).toBe(200);
    const change = { oldText: '最初の本文', newText: '変更した本文' };
    await expectProblem(
      await patch(`${path}/draft/section`, token, '"0"', change),
      409,
      'CONFLICT',
    );
    const read = async () => (await request(`${path}/draft`, token)).json();
    expect(await read()).toMatchObject({ version: 1, markdown });
    expect((await patch(`${path}/draft/section`, token, '"1"', change)).status).toBe(200);
    expect(await read()).toMatchObject({ version: 2, markdown: '変更した本文\n別の行' });
  });

  it('If-Match が古ければ 409 で、data.current に最新の下書きを添え、書き込まない', async () => {
    const { patch, request, token, id } = await withNote();
    await patch(`/notes/${id}`, token, '"0"', { markdown: '先に書いた本文' });
    const res = await patch(`/notes/${id}`, token, '"0"', { markdown: '古い画面からの本文' });
    expect(res.status).toBe(409);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    const latest = savedPart(await (await request(`/notes/${id}/draft`, token)).json());
    expect(latest).toMatchObject({ version: 1, markdown: '先に書いた本文' });
    expect(await res.json()).toMatchObject({
      type: 'about:blank',
      status: 409,
      code: 'CONFLICT',
      data: { current: latest },
    });
  });

  it('If-Match がなければ 428 で、書き込まない', async () => {
    const { patch, request, token, id } = await withNote();
    await expectProblem(
      await patch(`/notes/${id}`, token, undefined, { markdown: 'x' }),
      428,
      'PRECONDITION_REQUIRED',
    );
    expect(await (await request(`/notes/${id}/draft`, token)).json()).toMatchObject({ version: 0 });
  });

  it('If-Match の形が正しくなければ 400', async () => {
    const { patch, token, id } = await withNote();
    for (const ifMatch of ['W/"0"', '*', '"0", "1"', 'abc', '"0', '-1', '']) {
      await expectProblem(
        await patch(`/notes/${id}`, token, ifMatch, { markdown: 'x' }),
        400,
        'BAD_REQUEST',
      );
    }
  });

  it('title・tags・emoji・aiGenerated・markdown のどれもなければ 400', async () => {
    const { patch, token, id } = await withNote();
    await expectProblem(await patch(`/notes/${id}`, token, '"0"', {}), 400, 'BAD_REQUEST');
  });

  it('トークンがなければ 401、読み取りだけのトークンなら 403', async () => {
    const { patch, alice, id } = await withNote();
    const res = await patch(`/notes/${id}`, undefined, '"0"', { markdown: 'x' });
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(res, 401, 'UNAUTHORIZED');
    await expectProblem(
      await patch(`/notes/${id}`, alice.token({ scopes: ['notes:read'] }), '"0"', {
        markdown: 'x',
      }),
      403,
      'FORBIDDEN',
    );
  });

  it('他人の非公開ノートとまだ公開していないノートと存在しない ID は 404、公開したノートは 403', async () => {
    const { patch, user, createNote, createPublished, token, id } = await withNote();
    const privateId = await createNote(token, { title: '自分用', visibility: 'private' });
    const published = await createPublished(token, { title: '手順', markdown: '本文' });
    const bob = user('bob').token();
    await expectProblem(
      await patch(`/notes/${privateId}`, bob, '"0"', { markdown: 'x' }),
      404,
      'NOT_FOUND',
    );
    await expectProblem(
      await patch('/notes/id-999', bob, '"0"', { markdown: 'x' }),
      404,
      'NOT_FOUND',
    );
    await expectProblem(
      await patch(`/notes/${id}`, bob, '"0"', { markdown: 'x' }),
      404,
      'NOT_FOUND',
    );
    await expectProblem(
      await patch(`/notes/${published}`, bob, '"0"', { markdown: 'x' }),
      403,
      'FORBIDDEN',
    );
  });
});

describe('GET /notes/{id}/draft', () => {
  it('本人は、公開範囲によらず下書きを読める。読み取りだけのトークンでも読める', async () => {
    const { user, request, createNote } = setup();
    const alice = user('alice');
    const id = await createNote(alice.token(), {
      title: '自分用',
      markdown: '本文',
      visibility: 'private',
    });
    const res = await request(`/notes/${id}/draft`, alice.token({ scopes: ['notes:read'] }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      openSuggestions: 0,
      relationIds: [],
      relationsChanged: false,
      trashScope: expect.stringMatching(/^[0-9a-f]{64}$/),
      id,
      title: '自分用',
      tags: [],
      emoji: null,
      aiGenerated: false,
      markdown: '本文',
      visibility: 'private',
      readers: [],
      coEditors: [],
      editing: null,
      version: 0,
      publishedRevision: null,
      hasUnpublishedChanges: true,
      hasUnpublishedAgentEdits: true,
      createdByType: 'agent',
      lastEditedByType: 'agent',
      acceptsComments: true,
      secrets: { findings: [], complete: true },
      updatedAt: now.toISOString(),
    });
  });

  it('ほかの人と管理者には、公開したノートでも 404', async () => {
    const { user, request, createPublished } = setup();
    const id = await createPublished(user('alice').token(), { title: 'みんな用' });
    for (const token of [user('bob').token(), user('admin', { role: 'admin' }).token()]) {
      await expectProblem(await request(`/notes/${id}/draft`, token), 404, 'NOT_FOUND');
    }
  });
});

describe('POST /notes/{id}/publish', () => {
  /** alice が書き込みのトークンで作ったノート（バージョン番号 0、AI の版 1、未公開） */
  const withNote = async () => {
    const s = setup();
    const alice = s.user('alice');
    const token = alice.token();
    const id = await s.createNote(token, { title: '手順', markdown: '最初の本文' });
    return { ...s, alice, token, id };
  };

  it('If-Match のバージョン番号が合えば 200 で公開し、公開中の版の番号を付けた下書きを返す。ほかの人が読めるようになる', async () => {
    const { publish, request, user, token, id } = await withNote();
    const res = await publish(`/notes/${id}`, token, '"0"');
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      id,
      version: 0,
      publishedRevision: 1,
      hasUnpublishedChanges: false,
    });
    const bob = user('bob').token({ scopes: ['notes:read'] });
    const read = await request(`/notes/${id}?format=markdown`, bob);
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ title: '手順', markdown: '最初の本文', revision: 1 });
  });

  it('変換に時間のかかる本文でも、作成と自動保存は通す。公開は 422 BODY_TOO_COMPLEX で断る', async () => {
    const { publish, patch, request, token, id } = await withNote();
    const saved = await patch(`/notes/${id}`, token, '0', { markdown: 'TOO_COMPLEX' });
    expect(saved.status).toBe(200);
    await expectProblem(await publish(`/notes/${id}`, token, '1'), 422, 'BODY_TOO_COMPLEX');
    expect(await (await request(`/notes/${id}/draft`, token)).json()).toMatchObject({
      markdown: 'TOO_COMPLEX',
      publishedRevision: null,
    });
  });

  it('書き直してから公開すると、新しい版が公開中の版になる', async () => {
    const { publish, patch, request, token, id } = await withNote();
    await publish(`/notes/${id}`, token, '0');
    await patch(`/notes/${id}`, token, '0', { markdown: '書き直した本文' });
    expect(await (await request(`/notes/${id}/draft`, token)).json()).toMatchObject({
      publishedRevision: 1,
      hasUnpublishedChanges: true,
    });
    const res = await publish(`/notes/${id}`, token, '1');
    expect(await res.json()).toMatchObject({ publishedRevision: 2, hasUnpublishedChanges: false });
    expect(await (await request(`/notes/${id}?format=markdown`, token)).json()).toMatchObject({
      markdown: '書き直した本文',
      revision: 2,
    });
  });

  it('公開するものがなければ、何もせずに 200 で下書きを返す', async () => {
    const { publish, createNote, token, id } = await withNote();
    await publish(`/notes/${id}`, token, '0');
    const again = await publish(`/notes/${id}`, token, '0');
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ publishedRevision: 1 });
    const emptyId = await createNote(token, {});
    const empty = await publish(`/notes/${emptyId}`, token, '0');
    expect(empty.status).toBe(200);
    expect(await empty.json()).toMatchObject({
      publishedRevision: null,
      hasUnpublishedChanges: false,
    });
  });

  it('If-Match が古ければ 409 で data.current に最新の下書きを添え、なければ 428 で、どちらも公開しない', async () => {
    const { publish, patch, request, token, id } = await withNote();
    await patch(`/notes/${id}`, token, '0', { markdown: '先に書いた本文' });
    const stale = await publish(`/notes/${id}`, token, '0');
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      code: 'CONFLICT',
      data: { current: { version: 1, markdown: '先に書いた本文', publishedRevision: null } },
    });
    await expectProblem(
      await publish(`/notes/${id}`, token, undefined),
      428,
      'PRECONDITION_REQUIRED',
    );
    await expectProblem(await request(`/notes/${id}`, token), 404, 'NOT_FOUND');
  });

  it('公開の判定で調べた本文を、応答の secrets のために調べ直さない。公開先の食い違いで止めたときも同じ', async () => {
    const { publish, token, id, scans } = await withNote();
    const publishTo = async (visibility: 'public' | 'private') => {
      scans.length = 0;
      const res = await publish(`/notes/${id}`, token, '0', {
        visibility,
        publishedRevision: null,
      });
      return { status: res.status, json: await res.json(), scans: [...scans] };
    };
    const clean = { secrets: { findings: [], complete: true } };
    expect(await publishTo('private')).toMatchObject({
      status: 409,
      json: { code: 'PUBLISH_TARGET_CHANGED', data: { current: clean } },
      scans: ['手順', '最初の本文'],
    });
    expect(await publishTo('public')).toMatchObject({
      status: 200,
      json: { publishedRevision: 1, ...clean },
      scans: ['手順', '最初の本文'],
    });
  });

  describe('下書きに秘密情報があるとき', () => {
    const secretBody = `接続の設定\nGITHUB_TOKEN=${githubToken}`;
    const found = {
      findings: [
        {
          ruleId: 'github-pat',
          description: expect.any(String),
          place: 'body',
          revision: null,
          line: 2,
          excerpt: 'GITHUB_TOKEN=ghp_****',
        },
      ],
      complete: true,
    };

    it('下書きの保存は通し、見つけた箇所（値は伏せる）を secrets に付ける。消せば空になる', async () => {
      const { patch, request, token, id } = await withNote();
      const saved = await patch(`/notes/${id}`, token, '0', { markdown: secretBody });
      expect(saved.status).toBe(200);
      const json = (await saved.json()) as { secrets: unknown };
      expect(json).toMatchObject({ version: 1, secrets: found });
      expect(JSON.stringify(json.secrets)).not.toContain(githubToken);
      expect(await (await request(`/notes/${id}/draft`, token)).json()).toMatchObject({
        secrets: found,
      });
      const cleaned = await patch(`/notes/${id}`, token, '1', { markdown: '接続の設定' });
      expect(await cleaned.json()).toMatchObject({ secrets: { findings: [], complete: true } });
    });

    it('人の公開は 422 SECRETS_FOUND で止め、confirmSecrets: true を付ければ公開する', async () => {
      const { publish, patch, request, alice, user, id } = await withNote();
      const cookie = await alice.session();
      await patch(`/notes/${id}`, cookie, '0', { markdown: secretBody });
      const stopped = await publish(`/notes/${id}`, cookie, '1');
      expect(stopped.status).toBe(422);
      expect(await stopped.json()).toMatchObject({
        code: 'SECRETS_FOUND',
        data: { secrets: found },
      });
      const bob = user('bob').token({ scopes: ['notes:read'] });
      await expectProblem(await request(`/notes/${id}`, bob), 404, 'NOT_FOUND');

      const confirmed = await publish(`/notes/${id}`, cookie, '1', { confirmSecrets: true });
      expect(confirmed.status).toBe(200);
      expect(await confirmed.json()).toMatchObject({ publishedRevision: 2, secrets: found });
    });

    it('古いバージョン番号の公開の 409 には、返すいまの下書きの本文で見つけた箇所を付ける', async () => {
      const { publish, patch, token, id } = await withNote();
      await patch(`/notes/${id}`, token, '0', { markdown: secretBody });
      const stale = await publish(`/notes/${id}`, token, '0');
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({
        code: 'CONFLICT',
        data: { current: { markdown: secretBody, secrets: found } },
      });
    });

    it('AI（トークン）の公開は、confirmSecrets を付けても 422 SECRETS_REFUSED で断る', async () => {
      const { publish, patch, request, token, id } = await withNote();
      await patch(`/notes/${id}`, token, '0', { markdown: secretBody });
      for (const body of [{}, { confirmSecrets: true }]) {
        const refused = await publish(`/notes/${id}`, token, '1', body);
        expect(refused.status).toBe(422);
        expect(await refused.json()).toMatchObject({
          code: 'SECRETS_REFUSED',
          data: { secrets: found },
        });
      }
      expect(await (await request(`/notes/${id}/draft`, token)).json()).toMatchObject({
        publishedRevision: null,
      });
    });

    it('秘密情報のある公開中の版を新しく見せる操作も、人には確かめてもらい、AI は断る。読める人が増えなければ止めない', async () => {
      const { app, publish, patch, request, alice, user, token, id } = await withNote();
      const cookie = await alice.session();
      user('bob');
      const put = (path: string, who: string, body: object) =>
        app.request(`/api/v1/notes/${id}${path}`, {
          method: 'PUT',
          headers: { ...credential(who), 'content-type': 'application/json' },
          body: JSON.stringify({ publishedRevision: null, ...body }),
        });
      expect((await put('/visibility', cookie, { visibility: 'restricted' })).status).toBe(200);
      await patch(`/notes/${id}`, cookie, '0', { markdown: secretBody });
      const published = await publish(`/notes/${id}`, cookie, '1', { confirmSecrets: true });
      expect(published.status).toBe(200);
      const { publishedRevision } = (await published.json()) as { publishedRevision: number };

      const widening = [
        ['/visibility', { visibility: 'public', publishedRevision }],
        ['/readers/bob', { publishedRevision }],
      ] as const;
      for (const [path, body] of widening) {
        for (const [who, extra, code] of [
          [cookie, {}, 'SECRETS_FOUND'],
          [token, {}, 'SECRETS_REFUSED'],
          [token, { confirmSecrets: true }, 'SECRETS_REFUSED'],
        ] as const) {
          const stopped = await put(path, who, { ...body, ...extra });
          expect(stopped.status).toBe(422);
          expect(await stopped.json()).toMatchObject({ code, data: { secrets: found } });
        }
      }
      expect(await (await request(`/notes/${id}/draft`, cookie)).json()).toMatchObject({
        visibility: 'restricted',
        readers: [],
      });

      const [toPublic, addBob] = widening;
      const added = await put(addBob[0], cookie, { ...addBob[1], confirmSecrets: true });
      expect(await added.json()).toMatchObject({ readers: [{ handle: 'bob' }] });
      const hidden = await put('/visibility', token, { visibility: 'private', publishedRevision });
      expect(await hidden.json()).toMatchObject({ visibility: 'private' });
      const opened = await put(toPublic[0], cookie, { ...toPublic[1], confirmSecrets: true });
      expect(await opened.json()).toMatchObject({ visibility: 'public' });
    });

    it('題とタグでも見つけ、場所を分けて返す。値は伏せる', async () => {
      const { patch, publish, token, id } = await withNote();
      const secret = `token=${githubToken}`;
      const saved = await patch(`/notes/${id}`, token, '0', { title: secret, tags: ['a', secret] });
      const json = (await saved.json()) as { secrets: unknown };
      expect(json.secrets).toMatchObject({
        findings: [
          { place: 'title', revision: null, line: 1, excerpt: 'token=ghp_****' },
          { place: 'tags', revision: null, line: 1, excerpt: 'token=ghp_****' },
        ],
        complete: true,
      });
      expect(JSON.stringify(json.secrets)).not.toContain(githubToken);
      const refused = await publish(`/notes/${id}`, token, '1');
      expect(await refused.json()).toMatchObject({ code: 'SECRETS_REFUSED' });
    });

    it('題とタグを並べて初めて鍵の形に見えるものは、秘密情報にしない', async () => {
      const { patch, token, id } = await withNote();
      const saved = await patch(`/notes/${id}`, token, '0', {
        title: 'API key:',
        tags: ['terraform-2024-guide', 'api key =', 'f3a9c1e7-b2d84a6c'],
      });
      expect(await saved.json()).toMatchObject({ secrets: { findings: [], complete: true } });
    });

    it('全員に見せた版の秘密情報は、いまの内容から消しても、公開範囲を公開に戻すときに確かめてもらう', async () => {
      const { app, publish, patch, alice, id } = await withNote();
      const cookie = await alice.session();
      await patch(`/notes/${id}`, cookie, '0', { markdown: secretBody });
      const leaked = await publish(`/notes/${id}`, cookie, '1', { confirmSecrets: true });
      const { publishedRevision: old } = (await leaked.json()) as { publishedRevision: number };
      await patch(`/notes/${id}`, cookie, '1', { markdown: '接続の設定' });
      const cleaned = await publish(`/notes/${id}`, cookie, '2');
      const { publishedRevision } = (await cleaned.json()) as { publishedRevision: number };
      const change = (body: object) =>
        app.request(`/api/v1/notes/${id}/visibility`, {
          method: 'PUT',
          headers: { ...credential(cookie), 'content-type': 'application/json' },
          body: JSON.stringify({ publishedRevision, ...body }),
        });
      // 指定した人は以前の版を読めないので、止めない
      expect((await change({ visibility: 'restricted' })).status).toBe(200);
      const stopped = await change({ visibility: 'public' });
      expect(stopped.status).toBe(422);
      expect(await stopped.json()).toMatchObject({
        code: 'SECRETS_FOUND',
        data: { secrets: { findings: [{ ...found.findings[0], revision: old }], complete: true } },
      });
      expect((await change({ visibility: 'public', confirmSecrets: true })).status).toBe(200);
    });
  });

  describe('確かめた公開先（visibility・publishedRevision）を送ったとき', () => {
    /** alice が画面で書いて visibility で公開したノート（公開中の版 1、バージョン番号 0）と、alice の画面のログイン */
    const withPublished = async (visibility: 'public' | 'private') => {
      const s = setup();
      const alice = s.user('alice');
      const cookie = await alice.session();
      const id = await s.createNote(cookie, {
        title: '手順',
        markdown: '公開した本文',
        visibility,
      });
      expect((await s.publish(`/notes/${id}`, cookie, '0')).status).toBe(200);
      return { ...s, alice, cookie, id };
    };
    type Draft = { markdown: string; visibility: string; publishedRevision: number | null };
    const json = async (res: Response) => (await res.json()) as Draft;

    it('ほかの画面で公開範囲だけを変えると、古い画面の公開は 409 PUBLISH_TARGET_CHANGED で止まり、追記は下書きに残る（どちらの向きでも）', async () => {
      const cases = [
        { opened: 'private', changed: 'public' },
        { opened: 'public', changed: 'private' },
      ] as const;
      for (const { opened, changed } of cases) {
        const s = await withPublished(opened);
        const { cookie, id } = s;
        // 画面 A が開いたときの公開先。画面 B で公開範囲だけを変える（本文のバージョン番号は変わらない）
        const confirmed = { visibility: opened, publishedRevision: 1 };
        expect((await s.putVisibility(id, cookie, changed)).status).toBe(200);
        // 画面 A で追記して保存し、開いたときの公開先で公開する
        await s.patch(`/notes/${id}`, cookie, '0', { markdown: '公開した本文\n追記' });
        const before = s.notes.events.length;
        const stopped = await s.publish(`/notes/${id}`, cookie, '1', confirmed);
        expect(stopped.status).toBe(409);
        expect(stopped.headers.get('content-type')).toBe('application/problem+json');
        expect(await stopped.json()).toMatchObject({
          type: 'about:blank',
          status: 409,
          code: 'PUBLISH_TARGET_CHANGED',
          // いまの公開範囲と公開中の版を、最新の下書きとして添える
          data: { current: { visibility: changed, publishedRevision: 1, version: 1 } },
        });
        // 公開のイベントを記録せず、公開中の版はそのまま。追記は下書きに残る
        expect(s.notes.events.slice(before)).toEqual([]);
        expect(await json(await s.request(`/notes/${id}?format=markdown`, cookie))).toMatchObject({
          markdown: '公開した本文',
          revision: 1,
        });
        expect(await json(await s.request(`/notes/${id}/draft`, cookie))).toMatchObject({
          markdown: '公開した本文\n追記',
          publishedRevision: 1,
          hasUnpublishedChanges: true,
        });

        // いまの公開先で確かめ直せば、1 回で公開する
        const again = await s.publish(`/notes/${id}`, cookie, '1', {
          visibility: changed,
          publishedRevision: 1,
        });
        expect(again.status).toBe(200);
        expect(await json(again)).toMatchObject({ visibility: changed, publishedRevision: 2 });
      }
    });

    it('公開範囲が同じでも、比べた公開中の版がほかの画面で変わっていれば 409 で止まる。まだ公開していないと見ていた場合も', async () => {
      // 画面 A が版 1 と比べているあいだに、画面 B が書き足して版 2 を公開した
      const s = await withPublished('public');
      const { cookie, id } = s;
      await s.patch(`/notes/${id}`, cookie, '0', { markdown: '画面 B の追記' });
      await s.publish(`/notes/${id}`, cookie, '1');
      await s.patch(`/notes/${id}`, cookie, '1', { markdown: '画面 A の追記' });
      const stale = await s.publish(`/notes/${id}`, cookie, '2', {
        visibility: 'public',
        publishedRevision: 1,
      });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({
        code: 'PUBLISH_TARGET_CHANGED',
        data: { current: { publishedRevision: 2, markdown: '画面 A の追記' } },
      });

      // 画面 A はまだ公開していないと見ていたが、画面 B が先に公開した
      const first = setup();
      const cookie2 = await first.user('alice').session();
      const draftId = await first.createNote(cookie2, { markdown: '本文' });
      await first.publish(`/notes/${draftId}`, cookie2, '0');
      await expectProblem(
        await first.publish(`/notes/${draftId}`, cookie2, '0', {
          visibility: 'private',
          publishedRevision: null,
        }),
        409,
        'PUBLISH_TARGET_CHANGED',
      );
      // 画面 A の選んだ公開範囲にはしない
      expect(await json(await first.request(`/notes/${draftId}/draft`, cookie2))).toMatchObject({
        visibility: 'public',
      });
    });

    it('まだ公開していなくても、ほかの画面で公開範囲を変えたあとの古い公開範囲での公開は 409 で止まり、追記は下書きに残る（どちらの向きでも）', async () => {
      const cases = [
        { opened: 'public', changed: 'private' },
        { opened: 'private', changed: 'public' },
      ] as const;
      for (const { opened, changed } of cases) {
        const s = setup();
        const cookie = await s.user('alice').session();
        const bob = s.user('bob').token({ scopes: ['notes:read'] });
        // 画面 A が開いた未公開のノート。画面 B の読む画面で公開範囲を変える
        const id = await s.createNote(cookie, {
          title: '手順',
          markdown: '本文',
          visibility: opened,
        });
        expect((await s.putVisibility(id, cookie, changed)).status).toBe(200);
        // 画面 A で追記して保存し、開いたときの公開先で公開する
        await s.patch(`/notes/${id}`, cookie, '0', { markdown: '本文\n追記' });
        const before = s.notes.events.length;
        const stopped = await s.publish(`/notes/${id}`, cookie, '1', {
          visibility: opened,
          publishedRevision: null,
        });
        expect(stopped.status).toBe(409);
        expect(await stopped.json()).toMatchObject({
          code: 'PUBLISH_TARGET_CHANGED',
          data: { current: { visibility: changed, publishedRevision: null, version: 1 } },
        });
        // 公開せず、公開範囲も画面 A の値に戻さない。追記は下書きに残る
        expect(s.notes.events.slice(before)).toEqual([]);
        await expectProblem(await s.request(`/notes/${id}`, bob), 404, 'NOT_FOUND');
        expect(await json(await s.request(`/notes/${id}/draft`, cookie))).toMatchObject({
          markdown: '本文\n追記',
          visibility: changed,
          publishedRevision: null,
        });
      }
    });

    it('「公開する」は公開範囲を変えない。先に PUT /visibility で選んだ範囲を送れば、1 回でその範囲の版 1 を公開する', async () => {
      const s = setup();
      const cookie = await s.user('alice').session();
      const bob = s.user('bob').token({ scopes: ['notes:read'] });
      // 公開範囲を選ばずに作り（既定の公開）、書く画面で非公開を選んで保存する。まだ公開していないので、だれにも見えない
      const id = await s.createNote(cookie, { title: '自分用', markdown: '本文' });
      await expectProblem(await s.request(`/notes/${id}`, bob), 404, 'NOT_FOUND');
      expect((await s.putVisibility(id, cookie, 'private')).status).toBe(200);
      const res = await s.publish(`/notes/${id}`, cookie, '0', {
        visibility: 'private',
        publishedRevision: null,
      });
      expect(res.status).toBe(200);
      expect(await json(res)).toMatchObject({ visibility: 'private', publishedRevision: 1 });
      await expectProblem(await s.request(`/notes/${id}`, bob), 404, 'NOT_FOUND');
      const listed = (await (await s.request('/notes', bob)).json()) as { notes: unknown[] };
      expect(listed.notes).toEqual([]);
    });

    it('秘密情報を確かめた公開も、公開先が合えば 1 回で公開し、変わっていれば確かめた印があっても 409 で止める', async () => {
      const s = await withPublished('private');
      const { cookie, id } = s;
      const secretBody = `接続の設定\nGITHUB_TOKEN=${githubToken}`;
      await s.patch(`/notes/${id}`, cookie, '0', { markdown: secretBody });
      const confirmed = { visibility: 'private', publishedRevision: 1 } as const;
      await expectProblem(
        await s.publish(`/notes/${id}`, cookie, '1', confirmed),
        422,
        'SECRETS_FOUND',
      );
      await s.putVisibility(id, cookie, 'public');
      await expectProblem(
        await s.publish(`/notes/${id}`, cookie, '1', { ...confirmed, confirmSecrets: true }),
        409,
        'PUBLISH_TARGET_CHANGED',
      );
      await s.putVisibility(id, cookie, 'private');
      const published = await s.publish(`/notes/${id}`, cookie, '1', {
        ...confirmed,
        confirmSecrets: true,
      });
      expect(published.status).toBe(200);
      expect(await json(published)).toMatchObject({ visibility: 'private', publishedRevision: 2 });
    });

    it('トークン（AI）の公開も同じく照合する', async () => {
      const { publish, patch, putVisibility, token, id } = await withNote();
      await publish(`/notes/${id}`, token, '0');
      await putVisibility(id, token, 'private');
      await patch(`/notes/${id}`, token, '0', { markdown: '書き足した本文' });
      await expectProblem(
        await publish(`/notes/${id}`, token, '1', { visibility: 'public', publishedRevision: 1 }),
        409,
        'PUBLISH_TARGET_CHANGED',
      );
      const confirmed = await publish(`/notes/${id}`, token, '1', {
        visibility: 'private',
        publishedRevision: 1,
      });
      expect(confirmed.status).toBe(200);
      expect(await json(confirmed)).toMatchObject({ visibility: 'private', publishedRevision: 2 });
    });

    it('公開範囲か比べた公開中の版を省いた公開は、照合しない公開になるので 400 で断り、何も公開しない（書き込みの原則の 3）', async () => {
      const { publish, request, token, id } = await withNote();
      for (const body of [
        { visibility: 'public' },
        { publishedRevision: null },
        { confirmSecrets: true, visibility: 'public' },
      ]) {
        await expectProblem(await publish(`/notes/${id}`, token, '0', body), 400, 'BAD_REQUEST');
      }
      expect((await request(`/notes/${id}`, token)).status).toBe(404);
    });
  });

  it('読み取りだけのトークンなら 403、他人の公開したノートは 403、他人の非公開ノートとまだ公開していないノートと存在しない ID は 404', async () => {
    const { publish, user, createNote, createPublished, alice, token, id } = await withNote();
    const privateId = await createNote(token, { title: '自分用', visibility: 'private' });
    const bob = user('bob').token();
    await expectProblem(
      await publish(`/notes/${id}`, alice.token({ scopes: ['notes:read'] }), '0'),
      403,
      'FORBIDDEN',
    );
    const published = await createPublished(token, { title: '手順', markdown: '本文' });
    await expectProblem(await publish(`/notes/${published}`, bob, '0'), 403, 'FORBIDDEN');
    await expectProblem(await publish(`/notes/${id}`, bob, '0'), 404, 'NOT_FOUND');
    await expectProblem(await publish(`/notes/${privateId}`, bob, '0'), 404, 'NOT_FOUND');
    await expectProblem(await publish('/notes/id-999', bob, '0'), 404, 'NOT_FOUND');
  });
});

describe('PUT /notes/{id}/visibility', () => {
  /** alice が書き込みのトークンで作って公開したノート（バージョン番号 0、公開中の版 1） */
  const withNote = async () => {
    const s = setup();
    const alice = s.user('alice');
    const token = alice.token();
    const id = await s.createPublished(token, { title: '手順', markdown: '本文' });
    return { ...s, alice, token, id };
  };

  it('持ち主は 200 で公開範囲を変え、下書きを返す。本文・バージョン番号・公開中の版は変えない。非公開にするとほかの人には見えず、公開に戻すとまた見える', async () => {
    const { request, putVisibility, user, token, id } = await withNote();
    const bob = user('bob').token();
    const before = savedPart(await (await request(`/notes/${id}/draft`, token)).json());

    const res = await putVisibility(id, token, 'private');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ...before,
      trashScope: expect.stringMatching(/^[0-9a-f]{64}$/),
      visibility: 'private',
    });
    await expectProblem(await request(`/notes/${id}`, bob), 404, 'NOT_FOUND');
    const bobList = (await (await request('/notes', bob)).json()) as { notes: { id: string }[] };
    expect(bobList.notes.map((n) => n.id)).not.toContain(id);
    expect(await (await request(`/notes/${id}`, token)).json()).toMatchObject({
      visibility: 'private',
      revision: 1,
    });

    expect((await putVisibility(id, token, 'public')).status).toBe(200);
    expect(await (await request(`/notes/${id}`, bob)).json()).toMatchObject({
      visibility: 'public',
    });
  });

  it('いまと同じ公開範囲でも 200 で下書きを返す。画面のログインからも変えられる', async () => {
    const { request, putVisibility, alice, token, id } = await withNote();
    const before = savedPart(await (await request(`/notes/${id}/draft`, token)).json());
    const res = await putVisibility(id, await alice.session(), 'public');
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual(before);
  });

  it('比べた公開中の版（publishedRevision）を送ると照合し、ほかの画面で公開されていれば 409 PUBLISH_TARGET_CHANGED で公開範囲を変えない', async () => {
    const s = setup();
    const cookie = await s.user('alice').session();
    const bob = s.user('bob').token({ scopes: ['notes:read'] });
    // タブ A が未公開・非公開と見て開いているあいだに、タブ B が非公開のまま版 1 を公開する
    const id = await s.createNote(cookie, {
      title: '自分用',
      markdown: '本文',
      visibility: 'private',
    });
    const hidden = await s.publish(`/notes/${id}`, cookie, '0', {
      visibility: 'private',
      publishedRevision: null,
    });
    expect(hidden.status).toBe(200);
    // タブ A のラジオで「公開」を選ぶ。まだ公開していないと見ていたので、版 1 を全員に見せない
    const before = s.notes.events.length;
    const stopped = await s.putVisibility(id, cookie, 'public', { publishedRevision: null });
    expect(stopped.status).toBe(409);
    expect(await stopped.json()).toMatchObject({
      code: 'PUBLISH_TARGET_CHANGED',
      data: { current: { visibility: 'private', publishedRevision: 1 } },
    });
    expect(s.notes.events.slice(before)).toEqual([]);
    await expectProblem(await s.request(`/notes/${id}`, bob), 404, 'NOT_FOUND');
    // いまの公開中の版を送れば変えられる
    const changed = await s.putVisibility(id, cookie, 'public', { publishedRevision: 1 });
    expect(changed.status).toBe(200);
    expect((await s.request(`/notes/${id}`, bob)).status).toBe(200);
  });

  it('visibility が public か private でなければ 400', async () => {
    const { putVisibility, token, id } = await withNote();
    for (const visibility of ['secret', undefined, 1]) {
      await expectProblem(await putVisibility(id, token, visibility), 400, 'BAD_REQUEST');
    }
  });

  it('比べた公開中の版（publishedRevision）を省くと、見ていない版を見せうるので 400 で断り、公開範囲を変えない（書き込みの原則の 3）', async () => {
    const { app, request, token, id } = await withNote();
    const res = await app.request(`/api/v1/notes/${id}/visibility`, {
      method: 'PUT',
      headers: { authorization: token, 'content-type': 'application/json' },
      body: JSON.stringify({ visibility: 'private' }),
    });
    await expectProblem(res, 400, 'BAD_REQUEST');
    expect(await (await request(`/notes/${id}/draft`, token)).json()).toMatchObject({
      visibility: 'public',
    });
  });

  it('トークンがなければ 401、読み取りだけのトークンと他人の公開ノートは 403。他人の非公開ノート・存在しない ID・ゴミ箱のノート（本人にも）は 404', async () => {
    const { putVisibility, trash, createNote, user, alice, token, id } = await withNote();
    const bob = user('bob').token();
    const privateId = await createNote(token, { title: '自分用', visibility: 'private' });
    const trashedId = await createNote(token, { title: '捨てる' });
    expect((await trash(trashedId, token)).status).toBe(204);

    await expectProblem(await putVisibility(id, undefined, 'private'), 401, 'UNAUTHORIZED');
    await expectProblem(
      await putVisibility(id, alice.token({ scopes: ['notes:read'] }), 'private'),
      403,
      'FORBIDDEN',
    );
    await expectProblem(await putVisibility(id, bob, 'private'), 403, 'FORBIDDEN');
    await expectProblem(await putVisibility(privateId, bob, 'public'), 404, 'NOT_FOUND');
    await expectProblem(await putVisibility('id-999', token, 'public'), 404, 'NOT_FOUND');
    await expectProblem(await putVisibility(trashedId, token, 'private'), 404, 'NOT_FOUND');
  });
});

describe('指定した人だけのノート（PUT / DELETE /notes/{id}/readers/{handle}）', () => {
  /** alice が公開した、だれも指定していない「指定した人だけ」のノートと、それを見る bob と carol */
  const withNote = async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob');
    const carol = s.user('carol');
    const id = await s.createPublished(alice, {
      title: '限定の手順',
      tags: ['限定'],
      markdown: '本文',
      visibility: 'restricted',
    });
    return { ...s, alice, bob, carol, id };
  };
  const json = async (res: Response) => {
    expect(res.status).toBe(200);
    return res.json();
  };

  it('足した人だけが読める。持ち主には指定した人を返し、読む人には指定した人がいることを返さない', async () => {
    const { request, addReader, alice, bob, carol, id } = await withNote();
    const before = savedPart(await json(await request(`/notes/${id}/draft`, alice)));
    expect(before).toMatchObject({ visibility: 'restricted', readers: [] });
    await expectProblem(await request(`/notes/${id}`, bob.token()), 404, 'NOT_FOUND');

    const added = await json(await addReader(id, alice, 'bob'));
    expect(added).toEqual({
      ...before,
      trashScope: expect.stringMatching(/^[0-9a-f]{64}$/),
      readers: [{ id: bob.owner.id, handle: 'bob', displayName: 'bob さん', disabled: false }],
    });
    const read = await json(await request(`/notes/${id}`, bob.token()));
    expect(read).toMatchObject({ visibility: 'restricted', permissions: { edit: false } });
    expect(JSON.stringify(read)).not.toContain('eaders');
    await expectProblem(await request(`/notes/${id}`, carol.token()), 404, 'NOT_FOUND');
    // 指定した人でも、下書きは読めず、読める人も変えられない
    await expectProblem(await request(`/notes/${id}/draft`, bob.token()), 404, 'NOT_FOUND');
    await expectProblem(await addReader(id, bob.token(), 'carol'), 403, 'FORBIDDEN');
  });

  it('ノートを返すどの入口も、指定した人にだけ返す。外すとその場で返さなくなり、/changes は外した人に remove を返す', async () => {
    const s = await withNote();
    const { request, addReader, removeReader, alice, bob, carol, id } = s;
    const target = await s.createPublished(alice, { title: 'リンク先' });
    const linkBody = {
      title: 'リンク元',
      markdown: `[先](/notes/${target})`,
      visibility: 'restricted',
    };
    const linking = await s.createPublished(alice, linkBody);
    for (const noteId of [id, linking]) await json(await addReader(noteId, alice, 'bob'));

    const seenBy = async (auth: string) => {
      const status = async (path: string) => (await request(path, auth)).status;
      const text = async (path: string) => JSON.stringify(await json(await request(path, auth)));
      return {
        note: await status(`/notes/${id}`),
        markdown: await status(`/notes/${id}.md`),
        revisions: await status(`/notes/${id}/revisions`),
        revision: await status(`/notes/${id}/revisions/1`),
        comments: await status(`/notes/${id}/comments`),
        list: (await text('/notes')).includes('限定の手順'),
        previews: (await text(`/notes/link-previews?ids[]=${id}`)).includes('限定の手順'),
        backlinks: (await text(`/notes/${target}/backlinks`)).includes('リンク元'),
        tags: (await text('/tags')).includes('限定'),
        changes: (await text('/changes')).includes('限定の手順'),
      };
    };
    const shown = {
      note: 200,
      markdown: 200,
      revisions: 200,
      revision: 200,
      comments: 200,
      list: true,
      previews: true,
      backlinks: true,
      tags: true,
      changes: true,
    };
    const hidden = {
      note: 404,
      markdown: 404,
      revisions: 404,
      revision: 404,
      comments: 404,
      list: false,
      previews: false,
      backlinks: false,
      tags: false,
      changes: false,
    };
    const admin = s.user('root', { role: 'admin' });
    expect(await seenBy(bob.token())).toEqual(shown);
    expect(await seenBy(carol.token())).toEqual(hidden);
    expect(await seenBy(admin.token())).toEqual(hidden);
    expect(await seenBy(await admin.session())).toEqual(hidden);

    const { cursor } = (await json(await request('/changes', bob.token()))) as { cursor: string };
    for (const noteId of [id, linking]) await json(await removeReader(noteId, alice, 'bob'));
    expect(await seenBy(bob.token())).toEqual(hidden);
    const next = await json(await request(`/changes?cursor=${cursor}`, bob.token()));
    expect(next.changes).toContainEqual(expect.objectContaining({ type: 'remove', noteId: id }));
  });

  it('公開範囲を変えると、指定した人は残らない。指定した人だけに戻しても、足し直すまで読めない', async () => {
    const { request, addReader, putVisibility, alice, bob, id } = await withNote();
    await json(await addReader(id, alice, 'bob'));
    for (const visibility of ['private', 'restricted'] as const) {
      const draft = await json(await putVisibility(id, alice, visibility));
      expect(draft).toMatchObject({ visibility, readers: [] });
      await expectProblem(await request(`/notes/${id}`, bob.token()), 404, 'NOT_FOUND');
    }
  });

  it('公開範囲と読める人を、確かめた相手と照合してまとめて変える。違っていれば、いない人がいても、どちらも変えない', async () => {
    const { request, putVisibility, addReader, alice, bob, carol, id } = await withNote();
    await json(await addReader(id, alice, 'bob'));
    const confirmed = { visibility: 'restricted', readers: ['bob'], coEditors: [] };
    const draft = async () => json(await request(`/notes/${id}/draft`, alice));

    const stale = { ...confirmed, readers: ['bob', 'carol'] };
    const refused = await putVisibility(id, alice, 'public', { confirmed: stale });
    expect(refused.status).toBe(409);
    expect(await refused.json()).toMatchObject({
      code: 'PUBLISH_TARGET_CHANGED',
      data: { current: { visibility: 'restricted', readers: [{ handle: 'bob' }] } },
    });
    const changed = await putVisibility(id, alice, 'restricted', {
      confirmed: { ...confirmed, coEditors: ['carol'] },
      readers: [],
    });
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({
      code: 'PUBLISH_TARGET_CHANGED',
      data: { current: { readers: [{ handle: 'bob' }], coEditors: [] } },
    });
    const missing = await putVisibility(id, alice, 'restricted', { readers: ['carol', 'nobody'] });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({
      code: 'READERS_NOT_FOUND',
      data: { handles: ['nobody'] },
    });
    const pointless = await putVisibility(id, alice, 'public', { readers: ['carol'] });
    expect(pointless.status).toBe(400);
    expect(await draft()).toMatchObject({ visibility: 'restricted', readers: [{ handle: 'bob' }] });

    // 持ち主はいつも読めるので、送っても一覧には入らない
    const readers = ['carol', 'alice'];
    expect(
      await json(await putVisibility(id, alice, 'restricted', { readers, confirmed })),
    ).toMatchObject({ readers: [{ handle: 'carol' }] });
    await expectProblem(await request(`/notes/${id}`, bob.token()), 404, 'NOT_FOUND');
    await json(await request(`/notes/${id}`, carol.token()));
  });

  it('初めての公開と一緒に、公開範囲と読める人を変える。公開を止められたら、共同編集者も含めて何も変えない', async () => {
    const { app, request, createNote, publish, alice, bob, carol } = await withNote();
    const id = await createNote(alice, { title: '相談', markdown: '本文' });
    await json(
      await app.request(`/api/v1/notes/${id}/co-editors/bob`, {
        method: 'PUT',
        headers: { ...credential(alice), 'content-type': 'application/json' },
        body: '{}',
      }),
    );
    const seen = { visibility: 'public', publishedRevision: null, coEditors: ['bob'] };
    const audience = { visibility: 'private' };
    const before = { visibility: 'public', coEditors: [{ handle: 'bob' }] };

    const refusals = [
      [await publish(`/notes/${id}`, alice, '9', { ...seen, audience }), 409, 'CONFLICT'],
      [
        await publish(`/notes/${id}`, alice, '0', { ...seen, coEditors: [], audience }),
        409,
        'PUBLISH_TARGET_CHANGED',
      ],
      [await publish(`/notes/${id}`, bob.token(), '0', { ...seen, audience }), 403, 'FORBIDDEN'],
    ] as const;
    for (const [res, status, code] of refusals) {
      expect(res.status).toBe(status);
      expect(await res.json()).toMatchObject({ code });
      expect(await json(await request(`/notes/${id}/draft`, bob.token()))).toMatchObject(before);
    }

    const chosen = { ...seen, audience: { visibility: 'restricted', readers: ['carol'] } };
    expect(await json(await publish(`/notes/${id}`, alice, '0', chosen))).toMatchObject({
      visibility: 'restricted',
      publishedRevision: 1,
      readers: [{ handle: 'carol' }],
      coEditors: [{ handle: 'bob' }],
    });
    await json(await request(`/notes/${id}`, carol.token()));
  });

  it('公開し直しても「この情報は古い」の印と新しいノートは残り、clearOutdated を付けて公開したときだけ外れる。止められたときと、変更がなくて公開しなかったときは残る', async () => {
    const { request, patch, publish, putStatus, createPublished, alice } = await withNote();
    const id = await createPublished(alice, { title: '手順書', markdown: '手順' });
    const newer = await createPublished(alice, { title: '新しい手順書' });
    await json(await putStatus(id, alice, 'outdated', newer));
    const mark = async () => {
      const { status, successor } = await json(await request(`/notes/${id}`, alice));
      return [status, successor?.id ?? null];
    };
    const target = { visibility: 'public' };
    await json(await patch(`/notes/${id}`, alice, '0', { markdown: '誤字を直した本文' }));
    await json(await publish(`/notes/${id}`, alice, '1', { ...target, publishedRevision: 1 }));
    expect(await mark()).toEqual(['outdated', newer]);

    const clear = { ...target, clearOutdated: true, expectedSuccessorId: newer };
    await json(await publish(`/notes/${id}`, alice, '1', { ...clear, publishedRevision: 2 }));
    expect(await mark()).toEqual(['outdated', newer]);

    await json(await patch(`/notes/${id}`, alice, '1', { markdown: 'いまの手順に直した本文' }));
    expect(
      (await publish(`/notes/${id}`, alice, '2', { ...clear, publishedRevision: 1 })).status,
    ).toBe(409);
    expect(await mark()).toEqual(['outdated', newer]);
    const latest = await createPublished(alice, { title: 'さらに新しい手順書' });
    await json(await putStatus(id, alice, undefined, latest, { expectedSuccessorId: newer }));
    for (const expectedSuccessorId of [undefined, null, newer]) {
      await expectProblem(
        await publish(`/notes/${id}`, alice, '2', {
          ...clear,
          publishedRevision: 2,
          expectedSuccessorId,
        }),
        409,
        'SUCCESSOR_CHANGED',
      );
      expect(await mark()).toEqual(['outdated', latest]);
      expect(await json(await request(`/notes/${id}?format=markdown`, alice))).toMatchObject({
        revision: 2,
        markdown: '誤字を直した本文',
      });
      expect(await json(await request(`/notes/${id}/draft`, alice))).toMatchObject({
        version: 2,
        markdown: 'いまの手順に直した本文',
      });
    }
    await json(
      await publish(`/notes/${id}`, alice, '2', {
        ...clear,
        publishedRevision: 2,
        expectedSuccessorId: latest,
      }),
    );
    expect(await mark()).toEqual(['normal', null]);
  });

  it('公開は、確かめた読める人がいまと違えば 409。省くと、だれも指定していないと確かめたことにする', async () => {
    const { patch, publish, addReader, alice, id } = await withNote();
    await json(await addReader(id, alice, 'bob'));
    await json(await patch(`/notes/${id}`, alice, '0', { markdown: '書き足した本文' }));
    const target = { visibility: 'restricted', publishedRevision: 1 };
    for (const body of [target, { ...target, readers: ['bob', 'carol'] }]) {
      const res = await publish(`/notes/${id}`, alice, '1', body);
      expect(res.status).toBe(409);
      expect(await res.json()).toMatchObject({
        code: 'PUBLISH_TARGET_CHANGED',
        data: { current: { readers: [{ handle: 'bob' }] } },
      });
    }
    await json(await publish(`/notes/${id}`, alice, '1', { ...target, readers: ['bob'] }));
  });

  it('足せないときは理由を分けて返す。いない人・無効な人は 404 USER_NOT_FOUND、範囲か公開中の版が違えば 409', async () => {
    const { user, createPublished, addReader, removeReader, alice, id } = await withNote();
    user('gone', { disabled: true });
    for (const handle of ['nobody', 'gone', 'BOB']) {
      await expectProblem(await addReader(id, alice, handle), 404, 'USER_NOT_FOUND');
    }
    await expectProblem(await addReader(id, alice, 'bob', 9), 409, 'PUBLISH_TARGET_CHANGED');
    const open = await createPublished(alice, { title: 'みんな用' });
    await expectProblem(await addReader(open, alice, 'bob'), 409, 'PUBLISH_TARGET_CHANGED');
    await expectProblem(await removeReader('no-such-note', alice, 'bob'), 404, 'NOT_FOUND');
    // 重ねて足しても外しても同じ結果になる
    for (let i = 0; i < 2; i++) {
      expect((await json(await addReader(id, alice, 'bob'))).readers).toHaveLength(1);
    }
    for (let i = 0; i < 2; i++) {
      expect((await json(await removeReader(id, alice, 'bob'))).readers).toEqual([]);
    }
  });

  it('全公開ノートの書き出しと、キャッシュする HTML には、指定した人がいても入れない', async () => {
    const { app, request, addReader, alice, user, id } = await withNote();
    const admin = user('admin', { role: 'admin' });
    await json(await addReader(id, alice, 'admin'));
    const zip = await request('/notes.zip', await admin.session());
    expect(zip.status).toBe(200);
    const texts = [...readZip(await zip.arrayBuffer()).values()].map((file) => file.text);
    expect(texts.join('\n')).not.toContain('限定の手順');
    const html = await app.request(`/api/v1/internal/notes/${id}/html`, {
      headers: { authorization: `Bearer ${WEB_READER_SECRET}` },
    });
    expect(html.status).toBe(404);
  });
});

describe('DELETE /notes/{id}', () => {
  /** alice が書き込みのトークンで作って公開したノート */
  const withNote = async () => {
    const s = setup();
    const alice = s.user('alice');
    const token = alice.token();
    const id = await s.createPublished(token, { title: 'みんな用', markdown: '本文' });
    return { ...s, alice, token, id };
  };

  it.each(['復元', '共同編集者'] as const)(
    '%sの変更前の確認では移さず、確認し直したら移せる',
    async (change) => {
      const { app, id, token, request, trash, alice, user } = await withNote();
      const reader = user('bob').token();
      const path = `/notes/${id}`;
      const draft = await (await request(`${path}/draft`, token)).json();
      const tag = `"${draft.version}:${draft.publishedRevision}:${draft.trashScope}"`;
      const session = await alice.session();
      if (change === '復元') {
        expect((await trash(id, token)).status).toBe(204);
        expect((await request(`${path}/restore`, session, { trashGeneration: 1 })).status).toBe(
          200,
        );
      } else {
        expect(
          (
            await app.request(`/api/v1${path}/co-editors/bob`, {
              method: 'PUT',
              headers: { ...credential(session), 'content-type': 'application/json' },
              body: '{}',
            })
          ).status,
        ).toBe(200);
      }
      const stale = () =>
        app.request(`/api/v1${path}`, {
          method: 'DELETE',
          headers: { ...credential(token), 'if-match': tag },
        });
      for (let n = 0; n < 2; n++) await expectProblem(await stale(), 409, 'CONFLICT');
      expect((await request(path, reader)).status).toBe(200);
      expect((await trash(id, token)).status).toBe(204);
      expect((await request(path, reader)).status).toBe(404);
    },
  );

  it('下書きと公開版を両方確認したときだけ移す', async () => {
    const { app, id, token, request } = await withNote();
    const move = (tag?: string) =>
      app.request(`/api/v1/notes/${id}`, {
        method: 'DELETE',
        headers: { ...credential(token), ...(tag && { 'if-match': tag }) },
      });
    const { trashScope } = await (await request(`/notes/${id}/draft`, token)).json();
    await expectProblem(await move(), 428, 'PRECONDITION_REQUIRED');
    for (const malformed of ['0:1', '"0"', 'W/"0:1"', '"0:1", "0:2"', '"9007199254740992:1"'])
      await expectProblem(await move(malformed), 400, 'BAD_REQUEST');
    await expectProblem(await move(`"0:0:${trashScope}"`), 409, 'CONFLICT');
    await expectProblem(await move(`"1:1:${trashScope}"`), 409, 'CONFLICT');
    expect((await request(`/notes/${id}`, token)).status).toBe(200);
    expect((await move(`"0:1:${trashScope}"`)).status).toBe(204);
  });

  it('持ち主は 204 でゴミ箱に移す。本人にもほかの人にも、取得・下書き・一覧・バックリンク・更新・公開・公開範囲の変更で見つからなくなる', async () => {
    const { request, patch, publish, putVisibility, trash, user, token, id } = await withNote();
    const bob = user('bob').token();
    const res = await trash(id, token);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');

    for (const viewer of [token, bob]) {
      await expectProblem(await request(`/notes/${id}`, viewer), 404, 'NOT_FOUND');
      await expectProblem(await request(`/notes/${id}/backlinks`, viewer), 404, 'NOT_FOUND');
      const list = (await (await request('/notes', viewer)).json()) as { notes: unknown[] };
      expect(list.notes).toEqual([]);
    }
    await expectProblem(await request(`/notes/${id}/draft`, token), 404, 'NOT_FOUND');
    await expectProblem(await patch(`/notes/${id}`, token, '0', { title: 'x' }), 404, 'NOT_FOUND');
    await expectProblem(await publish(`/notes/${id}`, token, '0'), 404, 'NOT_FOUND');
    await expectProblem(await putVisibility(id, token, 'private'), 404, 'NOT_FOUND');
    // もうゴミ箱にあるので、二度目は 404
    await expectProblem(await trash(id, token), 404, 'NOT_FOUND');
  });

  it('Content-Type も本文もない DELETE を、画面のログインからも受け付ける（DELETE はほかのサイトのフォームからは送れない）', async () => {
    const { request, trash, alice, token, id } = await withNote();
    expect((await trash(id, await alice.session())).status).toBe(204);
    await expectProblem(await request(`/notes/${id}`, token), 404, 'NOT_FOUND');
  });

  it('トークンがなければ 401、読み取りだけのトークンと他人の公開ノートは 403 で、移さない。他人の非公開ノートと存在しない ID は 404', async () => {
    const { request, trash, createNote, user, alice, token, id } = await withNote();
    const bob = user('bob').token();
    const privateId = await createNote(token, { title: '自分用', visibility: 'private' });

    const unauthorized = await trash(id, undefined);
    expect(unauthorized.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(unauthorized, 401, 'UNAUTHORIZED');
    await expectProblem(await trash(id, alice.token({ scopes: ['notes:read'] })), 403, 'FORBIDDEN');
    await expectProblem(await trash(id, bob), 403, 'FORBIDDEN');
    await expectProblem(await trash(privateId, bob), 404, 'NOT_FOUND');
    await expectProblem(await trash('id-999', token), 404, 'NOT_FOUND');
    expect((await request(`/notes/${id}`, bob)).status).toBe(200);
  });
});

describe('POST /notes/{id}/restore', () => {
  it('日付を指定して戻すときは元の日と空きを確認し、失敗したらゴミ箱に残す', async () => {
    const s = setup();
    const alice = await s.user('alice').session();
    const bob = await s.user('bob').session();
    const dailyDate = '2026-11-26';
    const id = await s.createNote(alice, { dailyDate, title: '訪問' });
    await s.trash(id, alice);
    const path = `/notes/${id}/restore`;
    expect((await s.request(path, bob, { trashGeneration: 1, dailyDate })).status).toBe(404);
    expect(
      (await s.request(path, alice, { trashGeneration: 1, dailyDate: '2026-11-25' })).status,
    ).toBe(409);
    const other = await s.createNote(alice, { dailyDate });
    expect((await s.request(path, alice, { trashGeneration: 1, dailyDate })).status).toBe(409);
    expect(await (await s.request('/trash', alice)).json()).toMatchObject({
      notes: [{ id, dailyDate }],
    });
    await s.trash(other, alice);
    for (const _ of [1, 2])
      expect((await s.request(path, alice, { trashGeneration: 1, dailyDate })).status).toBe(200);
    expect(await (await s.request(`/me/notes?dailyDate=${dailyDate}`, alice)).json()).toMatchObject(
      { notes: [{ id, title: '訪問' }] },
    );
  });

  /** alice が書き込みのトークンで作って公開し、ゴミ箱に移したノート */
  const withTrashed = async () => {
    const s = setup();
    const alice = s.user('alice');
    const token = alice.token();
    const id = await s.createPublished(token, { title: '戻す', markdown: '本文' });
    const before = savedPart(await (await s.request(`/notes/${id}/draft`, token)).json());
    expect((await s.trash(id, token)).status).toBe(204);
    return { ...s, alice, token, id, before };
  };

  it('持ち主は 200 で戻し、移す前と同じ下書きを返す。ほかの人にもまた見える', async () => {
    const { request, restore, user, token, id, before } = await withTrashed();
    const res = await restore(id, token);
    expect(res.status).toBe(200);
    const restored = await res.json();
    expect(restored).toEqual({ ...before, trashScope: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(restored.trashScope).not.toBe(before.trashScope);
    expect(await (await request(`/notes/${id}`, user('bob').token())).json()).toMatchObject({
      id,
      title: '戻す',
      revision: 1,
    });
  });

  it('ゴミ箱になければ、何もせずに 200 で下書きを返す', async () => {
    const { restore, token, id, before } = await withTrashed();
    expect((await restore(id, token)).status).toBe(200);
    const res = await restore(id, token);
    expect(res.status).toBe(200);
    const restored = await res.json();
    expect(restored).toEqual({ ...before, trashScope: expect.stringMatching(/^[0-9a-f]{64}$/) });
    expect(restored.trashScope).not.toBe(before.trashScope);
  });

  it('持ち主でなければ、ゴミ箱にあってもなくても、管理者でも 404 で、戻さない', async () => {
    const { request, restore, createPublished, user, token, id } = await withTrashed();
    const shown = await createPublished(token, { title: 'ゴミ箱にない' });
    const admin = user('admin', { role: 'admin' });
    for (const viewer of [user('bob').token(), admin.token(), await admin.session()]) {
      await expectProblem(await restore(id, viewer), 404, 'NOT_FOUND');
      await expectProblem(await restore(shown, viewer), 404, 'NOT_FOUND');
    }
    await expectProblem(await request(`/notes/${id}`, token), 404, 'NOT_FOUND');
  });

  it('トークンがなければ 401、読み取りだけのトークンなら 403 で、戻さない', async () => {
    const { request, restore, alice, token, id } = await withTrashed();
    await expectProblem(await restore(id, undefined), 401, 'UNAUTHORIZED');
    await expectProblem(
      await restore(id, alice.token({ scopes: ['notes:read'] })),
      403,
      'FORBIDDEN',
    );
    await expectProblem(await request(`/notes/${id}`, token), 404, 'NOT_FOUND');
  });
});

describe('GET /trash', () => {
  interface Trash {
    notes: { id: string; provisionalTitle: string | null }[];
  }

  it('自分のゴミ箱のノートを、下書きの題・移した日時・完全に消す予定の日時（30 日後）とともに、移した日時の新しい順に返す。ほかの人のものは管理者でも返さない', async () => {
    const { request, createNote, patch, trash, user, setNow } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const admin = user('admin', { role: 'admin' });
    const first = await createNote(alice, { title: '先に捨てる' });
    // ゴミ箱は本人だけが見るので、題は下書きのもの
    await patch(`/notes/${first}`, alice, '0', { title: '下書きの題' });
    const second = await createNote(alice, { title: 'あとで捨てる' });
    const bobs = await createNote(bob, { title: 'bob の' });
    expect((await trash(first, alice)).status).toBe(204);
    expect((await trash(bobs, bob)).status).toBe(204);
    const later = new Date('2026-11-26T11:00:00+09:00');
    setNow(later);
    expect((await trash(second, alice)).status).toBe(204);

    const res = await request('/trash', alice);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      notes: [
        {
          id: second,
          number: 2,
          title: 'あとで捨てる',
          provisionalTitle: null,
          opening: null,
          visibility: 'public',
          readers: [],
          coEditors: [],
          publishedRevision: null,
          deletedAt: later.toISOString(),
          trashGeneration: 1,
          purgeAfter: new Date('2026-12-26T11:00:00+09:00').toISOString(),
        },
        {
          id: first,
          number: 1,
          title: '下書きの題',
          provisionalTitle: null,
          opening: null,
          visibility: 'public',
          readers: [],
          coEditors: [],
          publishedRevision: null,
          deletedAt: now.toISOString(),
          trashGeneration: 1,
          purgeAfter: new Date('2026-12-26T10:00:00+09:00').toISOString(),
        },
      ],
    });
    expect(((await (await request('/trash', bob)).json()) as Trash).notes.map((n) => n.id)).toEqual(
      [bobs],
    );
    for (const viewer of [admin.token(), await admin.session()]) {
      expect(await (await request('/trash', viewer)).json()).toEqual({ notes: [] });
    }
  });

  it('題のないノートには本文から作った仮見出しを付ける。本文の断片なので no-store', async () => {
    const { request, createNote, trash, user } = setup();
    const alice = user('alice').token();
    const id = await createNote(alice, { title: '', markdown: '# 打ち合わせのメモ\n次回は木曜' });
    expect((await trash(id, alice)).status).toBe(204);
    const res = await request('/trash', alice);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(((await res.json()) as Trash).notes).toMatchObject([
      { id, title: '', provisionalTitle: '打ち合わせのメモ' },
    ]);
  });

  it('戻したノートは並ばない', async () => {
    const { request, createNote, trash, restore, user } = setup();
    const alice = user('alice').token();
    const id = await createNote(alice, { title: '戻す' });
    expect((await trash(id, alice)).status).toBe(204);
    expect((await restore(id, alice)).status).toBe(200);
    expect(await (await request('/trash', alice)).json()).toEqual({ notes: [] });
  });

  it('トークンがなければ 401、スコープのないトークンは 403。読み取りだけのトークンで読める', async () => {
    const { request, user } = setup();
    const alice = user('alice');
    await expectProblem(await request('/trash'), 401, 'UNAUTHORIZED');
    await expectProblem(await request('/trash', alice.token({ scopes: [] })), 403, 'FORBIDDEN');
    expect((await request('/trash', alice.token({ scopes: ['notes:read'] }))).status).toBe(200);
  });
});

describe('DELETE /trash/{id}', () => {
  /** alice が画面から作って公開し、ゴミ箱に移したノート */
  const withTrashed = async () => {
    const s = setup();
    const alice = s.user('alice');
    const session = await alice.session();
    const id = await s.createPublished(session, { title: '消す', markdown: '本文' });
    expect((await s.trash(id, session)).status).toBe(204);
    const trashed = async () =>
      (
        (await (await s.request('/trash', session)).json()) as { notes: { id: string }[] }
      ).notes.map((n) => n.id);
    return { ...s, alice, session, id, trashed };
  };

  it('同じノートを再び移したら、古い要求でも世代を省いた要求でも復元・完全削除できない', async () => {
    const { id, session, request, trash, app } = await withTrashed();
    const path = `/notes/${id}/restore`;
    const remove = (generation?: string) =>
      app.request(`/api/v1/trash/${id}`, {
        method: 'DELETE',
        headers: { ...credential(session), ...(generation && { 'If-Match': generation }) },
      });
    expect((await request(path, session, { trashGeneration: 1 })).status).toBe(200);
    expect((await trash(id, session)).status).toBe(204);
    await expectProblem(await remove('1'), 409, 'CONFLICT');
    await expectProblem(await request(path, session, { trashGeneration: 1 }), 409, 'CONFLICT');
    expect((await remove()).status).toBe(428);
    expect((await request(path, session, {})).status).toBe(400);
    expect(await (await request('/trash', session)).json()).toMatchObject({
      notes: [{ id, trashGeneration: 2 }],
    });
    expect((await request(path, session, { trashGeneration: 2 })).status).toBe(200);
  });

  it('画面のログインの持ち主は、30 日を待たずに 204 で消せる。ゴミ箱に並ばず、もう戻せない', async () => {
    const { purge, restore, session, id, trashed } = await withTrashed();
    const res = await purge(id, session);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(await trashed()).toEqual([]);
    await expectProblem(await restore(id, session), 404, 'NOT_FOUND');
    // もう消えているので、二度目は 404
    await expectProblem(await purge(id, session), 404, 'NOT_FOUND');
  });

  it('ログインしていなければ 401、書き込みのトークンでも 403 で、消さない（元に戻せないので、AI やスクリプトにはさせない）', async () => {
    const { purge, alice, id, trashed } = await withTrashed();
    await expectProblem(await purge(id, undefined), 401, 'UNAUTHORIZED');
    await expectProblem(await purge(id, alice.token()), 403, 'FORBIDDEN');
    expect(await trashed()).toEqual([id]);
  });

  it('ほかの人のノートは管理者でも、ゴミ箱にないノートとないノートは持ち主でも 404 で、何も変えない', async () => {
    const { request, purge, createPublished, user, session, id, trashed } = await withTrashed();
    const shown = await createPublished(session, { title: 'ゴミ箱にない' });
    const admin = await user('admin', { role: 'admin' }).session();
    for (const viewer of [await user('bob').session(), admin]) {
      await expectProblem(await purge(id, viewer), 404, 'NOT_FOUND');
    }
    await expectProblem(await purge(shown, session), 404, 'NOT_FOUND');
    await expectProblem(await purge('id-999', session), 404, 'NOT_FOUND');
    expect(await trashed()).toEqual([id]);
    expect((await request(`/notes/${shown}`, session)).status).toBe(200);
  });
});

describe('GET /me/notes', () => {
  interface OwnNotes {
    notes: { id: string; title: string; opening: string | null; excerpt: string | null }[];
    nextCursor: string | null;
    highlights: string[];
  }
  const read = async (res: Response) => {
    expect(res.status).toBe(200);
    return (await res.json()) as OwnNotes;
  };

  it('今日のメモは改題しても持ち主と日付で見つかり、日付を題にした通常のノートとは混ざらない', async () => {
    const { request, createNote, createPublished, createWithKey, patch, user } = setup();
    const alice = await user('alice').session();
    const bob = await user('bob').session();
    const dailyDate = '2026-11-26';
    const path = `/me/notes?dailyDate=${dailyDate}`;
    await createPublished(alice, { title: dailyDate });
    await createNote(bob, { dailyDate });
    await createNote(alice, { dailyDate: '2026-11-25' });
    expect((await read(await request(path, alice))).notes).toEqual([]);

    const key = crypto.randomUUID();
    const body = { dailyDate, title: dailyDate };
    const first = await createWithKey(alice, key, body);
    expect(first.status).toBe(201);
    const { id } = (await first.json()) as { id: string };
    expect((await createWithKey(alice, key, body)).status).toBe(201);
    expect((await createWithKey(alice, key, { title: dailyDate })).status).toBe(422);
    const title = 'シフトメモ';
    expect((await patch(`/notes/${id}`, alice, '0', { title })).status).toBe(200);
    const other = await request('/notes', alice, body);
    expect(other.status).toBe(409);
    expect(await other.json()).toMatchObject({
      code: 'CONFLICT',
      data: { current: { id, title } },
    });
    const copy = await createNote(alice, { title: dailyDate, markdown: '別の下書き' });
    expect((await patch(`/notes/${copy}`, alice, '0', { title: 'B社向け' })).status).toBe(200);
    expect((await read(await request(path, alice))).notes).toMatchObject([
      { id, title, dailyDate },
    ]);
    const listed = (await read(await request('/me/notes', alice))).notes;
    expect(listed.filter((note) => 'dailyDate' in note)).toHaveLength(2);
    expect(listed.find((note) => note.id === copy)).not.toHaveProperty('dailyDate');
  });

  it('AI が公開のあとに下書きを変えたことを、一覧と書く画面で本人に知らせ、公開したら下ろす', async () => {
    const { request, createPublished, patch, publish, user } = setup();
    const alice = user('alice');
    const session = await alice.session();
    const id = await createPublished(session, { title: '手順', markdown: '本文' });
    const seen = async () => {
      const { notes } = (await read(await request('/me/notes', session))) as unknown as {
        notes: { hasUnpublishedAgentEdits: boolean }[];
      };
      const draft = await (await request(`/notes/${id}/draft`, session)).json();
      return [notes[0]?.hasUnpublishedAgentEdits, draft.hasUnpublishedAgentEdits];
    };
    expect(await seen()).toEqual([false, false]);
    expect((await patch(`/notes/${id}`, alice.token(), '0', { markdown: 'AI' })).status).toBe(200);
    // 人が続きを書いても、AI の変更が入った下書きであることは変わらない
    expect((await patch(`/notes/${id}`, session, '1', { title: '新手順' })).status).toBe(200);
    expect(await seen()).toEqual([true, true]);
    expect((await publish(`/notes/${id}`, session, '2')).status).toBe(200);
    expect(await seen()).toEqual([false, false]);
  });

  it('公開したかによらず自分のノートを下書きの内容で返し、state と tag で絞れ、counts が同じ範囲の数を返す', async () => {
    const { request, createNote, createPublished, patch, trash, user, setNow } = setup();
    const alice = await user('alice').session();
    const admin = await user('admin', { role: 'admin' }).session();
    setNow(new Date('2026-11-24T10:00:00+09:00'));
    const manual = await createPublished(alice, { title: '手順書', markdown: '手順' });
    const hidden = await createPublished(alice, { title: '評価', visibility: 'private' });
    expect((await trash(await createNote(alice, { title: '捨てた' }), alice)).status).toBe(204);
    await createNote(user('bob').token(), { title: 'bob のメモ' });
    const revisedAt = new Date('2026-11-25T18:00:00+09:00');
    setNow(revisedAt);
    expect((await patch(`/notes/${manual}`, alice, '0', { title: '新手順' })).status).toBe(200);
    const today = new Date('2026-11-26T09:00:00+09:00');
    setNow(today);
    const memo = await createNote(alice, { markdown: '# 今日のメモ\n- 予算', tags: ['API'] });

    const res = await request('/me/notes', alice);
    // 本文の断片を含むので、どのキャッシュにも残させない
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const { notes } = await read(res);
    expect(notes.map((n) => n.id)).toEqual([memo, manual, hidden]);
    expect(notes[0]).toEqual({
      id: memo,
      number: 5,
      version: 0,
      title: '',
      tags: ['API'],
      emoji: null,
      aiGenerated: false,
      visibility: 'public',
      provisionalTitle: '今日のメモ',
      opening: '予算',
      excerpt: null,
      publishedRevision: null,
      hasUnpublishedChanges: true,
      hasUnpublishedAgentEdits: false,
      pinned: false,
      status: 'normal',
      owner: null,
      readers: 0,
      views: 0,
      lastEditedByType: 'human',
      updatedAt: today.toISOString(),
    });
    expect(notes[1]).toMatchObject({
      title: '新手順',
      opening: '手順',
      publishedRevision: 1,
      hasUnpublishedChanges: true,
    });

    const idsOf = async (query: string) =>
      (await read(await request(`/me/notes?${query}`, alice))).notes.map((n) => n.id);
    expect(await idsOf('state=unpublished')).toEqual([memo]);
    expect(await idsOf('state=public')).toEqual([manual]);
    expect(await idsOf('state=private')).toEqual([hidden]);
    expect(await idsOf('state=changed')).toEqual([manual]);
    // 題は下書きのもので、そのまま同じものだけ
    expect(await idsOf(`title=${encodeURIComponent('新手順')}`)).toEqual([manual]);
    expect(await idsOf(`title=${encodeURIComponent('手順')}`)).toEqual([]);
    expect(await idsOf(new URLSearchParams({ tag: 'ＡＰＩ' }).toString())).toEqual([memo]);

    const counts = await request('/me/notes/counts', alice);
    expect(counts.headers.get('cache-control')).toBe('private, no-store');
    expect(await counts.json()).toEqual({
      all: 3,
      unpublished: 1,
      changed: 1,
      public: 1,
      restricted: 0,
      private: 1,
      co_editing: 0,
      tags: [{ name: 'API', count: 1 }],
    });
    // 管理者でも、ほかの人のノートは返さず、数えない
    expect((await read(await request('/me/notes', admin))).notes).toEqual([]);
    expect(await (await request('/me/notes/counts', admin)).json()).toMatchObject({ all: 0 });
  });

  it('q を付けると、公開したノートも下書きの内容で探し、抜粋と印を返す。state・tag と一緒に絞れ、ほかの人のノートは返さない', async () => {
    const { request, createNote, createPublished, patch, user, setNow } = setup();
    const alice = user('alice').token();
    setNow(new Date('2026-11-26T09:00:00+09:00'));
    const manual = await createPublished(alice, { title: '手順書', markdown: '古い手順' });
    const revised = { markdown: '準備\n\nアルパカの 予算' };
    expect((await patch(`/notes/${manual}`, alice, '0', revised)).status).toBe(200);
    setNow(new Date('2026-11-26T10:00:00+09:00'));
    const memo = await createNote(alice, { title: 'アルパカの予算', tags: ['定例'] });
    await createNote(alice, { title: '予算だけ' });
    const search = async (params: Record<string, string>, viewer = alice) =>
      read(await request(`/me/notes?${new URLSearchParams(params)}`, viewer));
    const idsOf = async (params: Record<string, string>) =>
      (await search(params)).notes.map((n) => n.id);

    const found = await search({ q: '予算 アルパカ' });
    expect(found.notes.map((n) => n.id)).toEqual([memo, manual]);
    expect(found.notes[1]).toMatchObject({
      opening: '準備 アルパカの 予算',
      excerpt: expect.stringContaining('アルパカの 予算'),
    });
    expect(found.highlights).toEqual(['予算', 'アルパカ']);
    // 公開中の版にだけある言葉では見つからない
    expect(await idsOf({ q: '古い手順' })).toEqual([]);
    expect(await idsOf({ q: 'アルパカの 予算', match: 'literal' })).toEqual([manual]);
    expect(await idsOf({ q: 'アルパカ', state: 'changed' })).toEqual([manual]);
    expect(await idsOf({ q: 'アルパカ', tag: '定例' })).toEqual([memo]);
    expect(await idsOf({ q: 'アルパカ', tag: '定例', state: 'changed' })).toEqual([]);
    for (const other of [user('bob').token(), user('admin', { role: 'admin' }).token()]) {
      expect((await search({ q: 'アルパカ' }, other)).notes).toEqual([]);
    }
    // 付けられないタグ（長すぎる）で絞っても断らず、GET /notes と同じく 0 件にする
    expect(await idsOf({ tag: 'あ'.repeat(51) })).toEqual([]);
    // 探していなければ、抜粋も印もない
    const all = await search({});
    expect(all.highlights).toEqual([]);
    expect(all.notes.map((n) => n.excerpt)).toEqual([null, null, null]);
  });

  it('counts のタグは数の多い順に並べ、同じなら名前の順にする', async () => {
    const { request, createNote, user, setNow } = setup();
    const alice = user('alice').token();
    // 新しいノートから読むと b, c, a の順に出てくるので、名前で並べなければ b が a の前に残る
    setNow(new Date('2026-11-26T10:00:00+09:00'));
    await createNote(alice, { tags: ['a', 'c'] });
    setNow(new Date('2026-11-26T10:01:00+09:00'));
    await createNote(alice, { tags: ['b', 'c'] });
    const { tags } = (await (await request('/me/notes/counts', alice)).json()) as {
      tags: { name: string; count: number }[];
    };
    expect(tags).toEqual([
      { name: 'c', count: 2 },
      { name: 'a', count: 1 },
      { name: 'b', count: 1 },
    ]);
  });

  it('nextCursor で続きを読む。知らない state と壊れた cursor は 400', async () => {
    const { request, createNote, user } = setup();
    const alice = user('alice').token();
    const ids = [
      await createNote(alice, {}),
      await createNote(alice, {}),
      await createNote(alice, {}),
    ];
    const first = await read(await request('/me/notes?limit=2', alice));
    const rest = await read(
      await request(
        `/me/notes?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? '')}`,
        alice,
      ),
    );
    expect(new Set([...first.notes, ...rest.notes].map((n) => n.id))).toEqual(new Set(ids));
    expect(rest.nextCursor).toBeNull();
    for (const query of ['state=x', 'cursor=broken', 'title=']) {
      await expectProblem(await request(`/me/notes?${query}`, alice), 400, 'BAD_REQUEST');
    }
  });

  it('ログインしていなければ 401、読み取りのスコープがなければ 403', async () => {
    const { request, user } = setup();
    for (const path of ['/me/notes', '/me/notes/counts']) {
      await expectProblem(await request(path), 401, 'UNAUTHORIZED');
      await expectProblem(
        await request(path, user('alice').token({ scopes: [] })),
        403,
        'FORBIDDEN',
      );
    }
  });
});

describe('GET /me/tasks', () => {
  it('下書きのタグで絞り、完了した親と続きも返す', async () => {
    const { request, createNote, user } = setup();
    const alice = await user('alice').session();
    await createNote(alice, { markdown: '- [ ] 対象外' });
    for (const title of ['A棟', 'B棟']) {
      await createNote(alice, {
        title,
        tags: ['巡回'],
        markdown: '- [x] ドア\n  - [ ] 外観\n    傷を確認',
      });
    }
    const { notes } = await read(
      await request(`/me/tasks?tag=${encodeURIComponent('巡回')}`, alice),
    );
    expect(notes).toHaveLength(2);
    for (const note of notes)
      expect(note).toMatchObject({
        taskDetails: [{ line: 2, text: '外観', parent: 'ドア', continuation: '傷を確認' }],
      });
  });
  interface OpenTasks {
    notes: { id: string; tasks: string[] | null }[];
    nextCursor: string | null;
  }
  const read = async (res: Response) => {
    expect(res.status).toBe(200);
    return (await res.json()) as OpenTasks;
  };

  it('公開したかによらず、済んでいないタスクのある自分のノートを新しい順に返し、続きも読める', async () => {
    const { request, createNote, createPublished, patch, trash, user, setNow } = setup();
    const alice = await user('alice').session();
    setNow(new Date('2026-11-24T10:00:00+09:00'));
    const published = await createPublished(alice, { title: '定例', markdown: '- [ ] 予算' });
    // コードの中だけのノート、済んだもの、ひな形、ゴミ箱、ほかの人のものは返さない
    await createNote(alice, { title: '記法', markdown: '```\n- [ ] 例\n```' });
    await createNote(alice, { title: '済み', markdown: '- [x] 済み' });
    await createNote(alice, { title: '日報', markdown: '- [ ] 勤怠', tags: ['ひな形'] });
    expect((await trash(await createNote(alice, { markdown: '- [ ] 捨てた' }), alice)).status).toBe(
      204,
    );
    await createNote(user('bob').token(), { markdown: '- [ ] bob の用事' });
    const today = new Date('2026-11-26T09:00:00+09:00');
    setNow(today);
    const memo = await createNote(alice, { markdown: '買い物\n- [ ] 牛乳\n- [ ] 卵' });

    const res = await request('/me/tasks', alice);
    // 本文の断片を含むので、どのキャッシュにも残させない
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await read(res)).toEqual({
      notes: [
        {
          id: memo,
          title: '',
          owner: null,
          published: false,
          updatedAt: today.toISOString(),
          provisionalTitle: '買い物',
          tasks: ['牛乳', '卵'],
          version: 0,
          taskLines: [2, 3],
          taskDetails: [
            { text: '牛乳', line: 2 },
            { text: '卵', line: 3 },
          ],
          moreTasks: false,
        },
        expect.objectContaining({ id: published, title: '定例', tasks: ['予算'] }),
      ],
      nextCursor: null,
    });

    const first = await read(await request('/me/tasks?limit=1', alice));
    expect(first.notes.map((n) => n.id)).toEqual([memo]);
    // 続く 2 ページはひな形とコードの中だけのノートなので 0 件だが、その続きから次の公開したノートを読める
    const next = async (page: OpenTasks) =>
      read(
        await request(
          `/me/tasks?limit=1&cursor=${encodeURIComponent(page.nextCursor ?? '')}`,
          alice,
        ),
      );
    const second = await next(first);
    expect(second.notes).toEqual([]);
    const third = await next(second);
    expect(third.notes).toEqual([]);
    expect((await next(third)).notes.map((n) => n.id)).toEqual([published]);

    // 済ませると、公開しなくても消える
    expect((await patch(`/notes/${memo}`, alice, '0', { markdown: '- [x] 牛乳' })).status).toBe(
      200,
    );
    expect((await read(await request('/me/tasks', alice))).notes.map((n) => n.id)).toEqual([
      published,
    ]);
  });

  it('assignee で、本文の @ で決まる担当ごとに絞る。ほかの人のノートは、自分を呼んでいるタスクだけを公開中の版から返す', async () => {
    const { request, createNote, createPublished, patch, user } = setup();
    const alice = await user('alice').session();
    const bob = await user('bob').session();
    const own = await createNote(alice, {
      markdown: '- [ ] @alice 議事録\n- [ ] _@bob_ 会場\n- [ ] 掃除\n- [ ] @nobody へ連絡',
    });
    const meeting = await createPublished(bob, {
      title: '定例',
      markdown: '- [ ] @alice 資料\n- [ ] @bob 予約\n- [ ] 片付け',
    });
    const { version } = (await (await request(`/notes/${meeting}/draft`, bob)).json()) as {
      version: number;
    };
    // 公開していない書きかけは、呼んだ相手にもまだ見せない
    expect(
      (await patch(`/notes/${meeting}`, bob, `${version}`, { markdown: '- [ ] @alice 秘密' }))
        .status,
    ).toBe(200);

    const list = async (query = '') =>
      Object.fromEntries(
        (await read(await request(`/me/tasks${query}`, alice))).notes.map((n) => [n.id, n.tasks]),
      );
    const mine = { [meeting]: ['@alice 資料'] };
    expect(await list()).toEqual({
      [own]: ['@alice 議事録', '_@bob_ 会場', '掃除', '@nobody へ連絡'],
      ...mine,
    });
    expect(await list('?assignee=me')).toEqual({ [own]: ['@alice 議事録'], ...mine });
    expect(await list('?assignee=others')).toEqual({ [own]: ['_@bob_ 会場'] });
    expect(await list('?assignee=none')).toEqual({ [own]: ['掃除', '@nobody へ連絡'] });
    const { notes } = await read(await request('/me/tasks?assignee=me', alice));
    expect(notes.find((n) => n.id === meeting)).toMatchObject({
      owner: { handle: 'bob' },
      published: true,
      version: null,
      taskLines: [1],
    });
    await expectProblem(await request('/me/tasks?assignee=bob', alice), 400, 'BAD_REQUEST');
  });

  it('管理者でもほかの人のタスクは返さない。壊れた cursor は 400、認証がなければ 401', async () => {
    const { request, createNote, user } = setup();
    await createNote(user('alice').token(), { markdown: '- [ ] @admin 用事' });
    const admin = await user('admin', { role: 'admin' }).session();
    expect((await read(await request('/me/tasks', admin))).notes).toEqual([]);
    await expectProblem(await request('/me/tasks?cursor=abc', admin), 400, 'BAD_REQUEST');
    await expectProblem(await request('/me/tasks'), 401, 'UNAUTHORIZED');
  });
});

describe('PUT / DELETE /notes/{id}/pin', () => {
  it('留めた自分のノートは GET /me/notes の先頭に集まり、続きも読める。何度送っても同じで、外すと元の位置に戻る', async () => {
    const { app, request, createNote, user, setNow } = setup();
    const alice = user('alice').token();
    const pin = (method: 'PUT' | 'DELETE', id: string) =>
      app.request(`/api/v1/notes/${id}/pin`, { method, headers: credential(alice) });
    const ids: string[] = [];
    for (const day of [1, 2, 3]) {
      setNow(new Date(`2026-11-0${day}T09:00:00+09:00`));
      ids.push(await createNote(alice, {}));
    }
    const [oldest, middle, newest] = ids as [string, string, string];
    /** 1 件ずつ続きを読んだ、ノートの ID と留めているか */
    const list = async () => {
      const found: [string, boolean][] = [];
      let cursor: string | null = '';
      while (cursor !== null) {
        const query: string = cursor === '' ? '' : `&cursor=${encodeURIComponent(cursor)}`;
        const res = await request(`/me/notes?limit=1${query}`, alice);
        const page = (await res.json()) as {
          notes: { id: string; pinned: boolean }[];
          nextCursor: string | null;
        };
        found.push(...page.notes.map((n): [string, boolean] => [n.id, n.pinned]));
        cursor = page.nextCursor;
      }
      return found;
    };

    for (let i = 0; i < 2; i++) {
      const res = await pin('PUT', oldest);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ pinned: true });
    }
    expect(await list()).toEqual([
      [oldest, true],
      [newest, false],
      [middle, false],
    ]);
    for (let i = 0; i < 2; i++) {
      expect(await (await pin('DELETE', oldest)).json()).toEqual({ pinned: false });
    }
    expect((await list()).map(([id]) => id)).toEqual([newest, middle, oldest]);
  });

  it('ほかの人のノートは管理者でも 404、ゴミ箱のノートも 404。読み取りだけのトークンは 403、ログインしていなければ 401', async () => {
    const { app, createPublished, trash, user } = setup();
    const alice = user('alice');
    const id = await createPublished(alice.token(), { title: '手順書' });
    const admin = await user('admin', { role: 'admin' }).session();
    for (const method of ['PUT', 'DELETE']) {
      const pin = (authorization?: string) =>
        app.request(`/api/v1/notes/${id}/pin`, { method, headers: credential(authorization) });
      await expectProblem(await pin(user('bob').token()), 404, 'NOT_FOUND');
      await expectProblem(await pin(admin), 404, 'NOT_FOUND');
      await expectProblem(await pin(alice.token({ scopes: ['notes:read'] })), 403, 'FORBIDDEN');
      await expectProblem(await pin(), 401, 'UNAUTHORIZED');
    }
    expect((await trash(id, alice.token())).status).toBe(204);
    const res = await app.request(`/api/v1/notes/${id}/pin`, {
      method: 'PUT',
      headers: credential(alice.token()),
    });
    await expectProblem(res, 404, 'NOT_FOUND');
  });
});

describe('PUT /notes/{id}/status', () => {
  const read = async (res: Response) => {
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  };

  it('持ち主が付けた「古い」の印を、読む人の取得・一覧と持ち主の一覧に出す。内容・日時・バージョン番号は変えず、公開し直しても残り、外すと元に戻る', async () => {
    const { request, createPublished, patch, publish, putStatus, user, setNow } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const id = await createPublished(alice, { title: '手順書', markdown: '手順' });
    const before = {
      note: await read(await request(`/notes/${id}`, bob)),
      draft: await read(await request(`/notes/${id}/draft`, alice)),
    };
    expect(before.note).toMatchObject({ status: 'normal' });
    const statuses = async () => {
      const listed = async (path: string, auth: string) =>
        ((await read(await request(path, auth))).notes as { status: string }[]).map(
          (note) => note.status,
        );
      return [...(await listed('/notes', bob)), ...(await listed('/me/notes', alice))];
    };

    setNow(new Date('2026-11-27T10:00:00+09:00'));
    for (let i = 0; i < 2; i++) {
      expect(await read(await putStatus(id, alice, 'outdated'))).toEqual({
        status: 'outdated',
        successor: null,
      });
    }
    expect(await read(await request(`/notes/${id}`, bob))).toEqual({
      ...before.note,
      status: 'outdated',
    });
    expect(await read(await request(`/notes/${id}/draft`, alice))).toEqual(before.draft);
    expect(await statuses()).toEqual(['outdated', 'outdated']);

    // 新しいノートへの案内を書き足して公開し直しても、印は残る
    await read(await patch(`/notes/${id}`, alice, '0', { markdown: '新しい手順書へ' }));
    await read(await publish(`/notes/${id}`, alice, '1'));
    expect(await read(await request(`/notes/${id}`, bob))).toMatchObject({
      revision: 2,
      status: 'outdated',
    });

    expect(await read(await putStatus(id, alice, 'normal'))).toEqual({
      status: 'normal',
      successor: null,
    });
    expect(await statuses()).toEqual(['normal', 'normal']);
  });

  it('選んだ新しいノートは、それを読める人にだけ見える。非公開やゴミ箱に移ると、題もあることも見えず、戻すとまた見える', async () => {
    const { request, createPublished, putStatus, putVisibility, trash, restore, user } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const old = await createPublished(alice, { title: '手順書', markdown: '手順' });
    const current = await createPublished(alice, { title: '新しい手順書', markdown: '手順' });
    const successor = { id: current, title: '新しい手順書', status: 'normal' };
    const seenBy = async (who: string) =>
      (await read(await request(`/notes/${old}`, who))).successor;
    expect(await seenBy(bob)).toBeNull();

    expect(await read(await putStatus(old, alice, 'outdated', current))).toEqual({
      status: 'outdated',
      successor,
    });
    expect(await seenBy(bob)).toEqual(successor);

    await read(await putVisibility(current, alice, 'private'));
    expect(await seenBy(bob)).toBeNull();
    expect(await seenBy(alice)).toEqual(successor);
    await read(await putVisibility(current, alice, 'public'));
    expect((await trash(current, alice)).ok).toBe(true);
    expect([await seenBy(alice), await seenBy(bob)]).toEqual([null, null]);
    expect((await restore(current, alice)).ok).toBe(true);
    expect(await seenBy(bob)).toEqual(successor);
  });

  it('持ち主が読めなくなった新しいノートは、読める人にも出さない', async () => {
    const { request, createPublished, putStatus, putVisibility, user } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const old = await createPublished(alice, { title: '手順書' });
    const current = await createPublished(bob, { title: '新しい手順書' });
    await read(await putStatus(old, alice, 'outdated', current));
    const seenBy = async (who: string) =>
      (await read(await request(`/notes/${old}`, who))).successor;
    expect(await seenBy(alice)).toMatchObject({ id: current });
    expect(await seenBy(bob)).toMatchObject({ id: current });
    await read(await putVisibility(current, bob, 'private'));
    expect([await seenBy(alice), await seenBy(bob)]).toEqual([null, null]);
  });

  it('途中か終点を読めない間は近道を示さない。終点にも古い印が付けば直接の案内だけを残す', async () => {
    const { request, createPublished, putStatus, putVisibility, user } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const a = await createPublished(alice, { title: '旧規程' });
    const b = await createPublished(alice, { title: '追補' });
    const c = await createPublished(alice, { title: '新年度' });
    const direct = { id: b, title: '追補', status: 'outdated' };
    const linked = { ...direct, current: { id: c, title: '新年度' } };
    const see = async () => (await read(await request(`/notes/${a}`, bob))).successor;
    await read(await putStatus(b, alice, 'outdated', c));
    expect((await read(await putStatus(a, alice, 'outdated', b))).successor).toEqual(linked);
    for (const id of [b, c]) {
      await read(await putVisibility(id, alice, 'private'));
      expect(await see()).toEqual(id === b ? null : direct);
      await read(await putVisibility(id, alice, 'public'));
      expect(await see()).toEqual(linked);
    }
    await read(await putStatus(c, alice, 'outdated'));
    expect(await see()).toEqual(direct);
  });

  it('案内が17件目で終わるときも保存の応答で閲覧時と同じ上限を知らせる', async () => {
    const { request, createPublished, putStatus, user } = setup();
    const alice = user('alice').token();
    const end = await createPublished(alice, { title: '17' });
    let next = end;
    for (let i = 16; i >= 1; i--) {
      const previous = await createPublished(alice, { title: String(i) });
      const saved = await read(await putStatus(previous, alice, 'outdated', next));
      expect(saved.successor).toEqual({
        id: next,
        title: String(i + 1),
        status: i === 16 ? 'normal' : 'outdated',
        ...(i < 16 ? { current: { id: end, title: '17' } } : {}),
      });
      next = previous;
    }
    const id = await createPublished(alice, { title: '起点' });
    const saved = await read(await putStatus(id, alice, 'outdated', next));
    const shown = await read(await request(`/notes/${id}`, alice));
    expect(shown.successor).toEqual({ id: next, title: '1', status: 'outdated', stop: 'limit' });
    expect(saved.successor).toEqual(shown.successor);
  });

  it('非公開だった途中の案内が見える間だけ、同じノートへ戻ることを伝える', async () => {
    const { request, createPublished, putStatus, putVisibility, user } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const a = await createPublished(alice, { title: '春' });
    const b = await createPublished(bob, { title: '夏' });
    const c = await createPublished(bob, { title: '秋' });
    await read(await putVisibility(c, bob, 'private'));
    await read(await putStatus(b, bob, 'outdated', c));
    await read(await putStatus(c, bob, 'outdated', a));
    await read(await putStatus(a, alice, 'outdated', b));
    const seen = async (who: string) => (await read(await request(`/notes/${a}`, who))).successor;
    const summer = { id: b, title: '夏', status: 'outdated' };
    expect(await seen(alice)).toEqual(summer);
    expect(await seen(bob)).toEqual({ ...summer, stop: 'cycle' });
    await read(await putVisibility(c, bob, 'public'));
    expect(await seen(alice)).toEqual({ ...summer, stop: 'cycle' });
    await read(await putVisibility(c, bob, 'private'));
    expect(await seen(alice)).toEqual(summer);
    await read(await putStatus(a, alice, undefined, null, { expectedSuccessorId: b }));
    expect(await seen(bob)).toBeNull();
  });

  it('読めない案内の先が元のノートでも、行き止まりでも、保存の応答は同じ', async () => {
    const { createPublished, putStatus, putVisibility, user } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const a = await createPublished(alice, { title: '古い手順' });
    const b = await createPublished(bob, { title: '新しい手順' });
    const c = await createPublished(bob, { title: '補足' });
    await read(await putVisibility(c, bob, 'private'));
    await read(await putStatus(b, bob, 'outdated', c));
    const saved = await read(await putStatus(a, alice, 'outdated', b));
    expect(saved.successor).toMatchObject({ id: b });
    await read(await putStatus(a, alice, 'normal', undefined, { expectedSuccessorId: b }));
    await read(await putStatus(c, bob, 'outdated', a));
    expect(await read(await putStatus(a, alice, 'outdated', b))).toEqual(saved);
  });

  it('印を外す前に案内先が変わると、古い指定でも省略でも新しい案内を消さない', async () => {
    const { createPublished, putStatus, request, user } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const id = await createPublished(alice, { title: '手順' });
    const first = await createPublished(alice, { title: '案内1' });
    const second = await createPublished(alice, { title: '案内2' });
    await read(await putStatus(id, alice, 'outdated', first));
    await read(await putStatus(id, alice, undefined, second, { expectedSuccessorId: first }));
    for (const check of [
      undefined,
      { expectedSuccessorId: null },
      { expectedSuccessorId: first },
    ]) {
      await expectProblem(
        await putStatus(id, alice, 'normal', undefined, check),
        409,
        'SUCCESSOR_CHANGED',
      );
      expect(await read(await request(`/notes/${id}`, bob))).toMatchObject({
        status: 'outdated',
        successor: { id: second },
      });
    }
    for (let attempt = 0; attempt < 2; attempt++)
      expect(
        await read(
          await putStatus(id, alice, 'normal', undefined, { expectedSuccessorId: second }),
        ),
      ).toEqual({ status: 'normal', successor: null });
  });

  it('印がないときはリンクだけを変える要求で版の違い・循環・削除先の違いを返さない', async () => {
    const { createPublished, putStatus, user } = setup();
    const alice = user('alice').token();
    const a = await createPublished(alice, { title: '手順' });
    const b = await createPublished(alice, { title: '補足' });
    await read(await putStatus(b, alice, 'outdated', a));
    const unchanged = { status: 'normal', successor: null };
    expect(await read(await putStatus(a, alice, undefined, b))).toEqual(unchanged);
    expect(await read(await putStatus(a, alice, undefined, b, { successorRevision: 2 }))).toEqual(
      unchanged,
    );
    expect(
      await read(await putStatus(a, alice, undefined, null, { expectedSuccessorId: b })),
    ).toEqual(unchanged);
  });

  it('案内の差し替え、候補の再公開、元に戻る案内を検知し、読者には直前の案内が残る', async () => {
    const { request, createPublished, putStatus, user, patch, publish } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const old = await createPublished(alice, { title: '提出先' });
    const first = await createPublished(alice, { title: '受付' });
    const last = await createPublished(alice, { title: '確定' });
    await expectProblem(
      await putStatus(old, alice, 'outdated', first, { successorRevision: 0 }),
      400,
      'BAD_REQUEST',
    );
    await expectProblem(
      await putStatus(old, alice, 'outdated', undefined, { expectedSuccessorId: first }),
      400,
      'BAD_REQUEST',
    );
    await expectProblem(
      await putStatus(old, alice, undefined, null, { successorRevision: 1 }),
      400,
      'BAD_REQUEST',
    );
    await read(await putStatus(old, alice, 'outdated', first, { expectedSuccessorId: null }));
    await read(
      await putStatus(old, alice, undefined, last, {
        successorRevision: 1,
        expectedSuccessorId: first,
      }),
    );
    const other = await createPublished(alice, { title: '別の窓口' });
    for (const expectedSuccessorId of [first, null]) {
      const conflict = await putStatus(old, alice, undefined, other, {
        expectedSuccessorId,
        successorRevision: 1,
      });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toMatchObject({
        code: 'SUCCESSOR_CHANGED',
        data: { reason: 'link' },
      });
      expect((await read(await request(`/notes/${old}`, bob))).successor).toMatchObject({
        id: last,
      });
    }
    const removal = await putStatus(old, alice, undefined, null, { expectedSuccessorId: first });
    await expectProblem(removal.clone(), 409, 'SUCCESSOR_CHANGED');
    expect(await removal.json()).toMatchObject({ data: { reason: 'link' } });
    await read(await patch(`/notes/${first}`, alice, '0', { title: '別地域', markdown: '対象外' }));
    await read(await publish(`/notes/${first}`, alice, '1'));
    const revision = await putStatus(old, alice, undefined, first, { successorRevision: 1 });
    await expectProblem(revision.clone(), 409, 'SUCCESSOR_CHANGED');
    expect(await revision.json()).toMatchObject({ data: { reason: 'revision' } });
    await expectProblem(await putStatus(last, alice, 'outdated', old), 422, 'SUCCESSOR_CYCLE');
    expect((await read(await request(`/notes/${old}`, bob))).successor).toMatchObject({
      id: last,
      title: '確定',
    });
    await read(
      await putStatus(old, alice, undefined, first, {
        successorRevision: 2,
        expectedSuccessorId: last,
      }),
    );
    expect((await read(await request(`/notes/${old}`, bob))).successor).toMatchObject({
      id: first,
      title: '別地域',
    });
  });

  it('successorId だけを送ると、印のないノートには付け直さない。ID は大文字でも同じノートを選ぶ', async () => {
    const { createPublished, putStatus, user } = setup();
    const alice = user('alice').token();
    const id = await createPublished(alice, { title: '手順書' });
    const current = await createPublished(alice, { title: '新しい手順書' });
    const choose = async (status?: string) =>
      read(await putStatus(id, alice, status, current.toUpperCase()));
    expect(await choose()).toEqual({ status: 'normal', successor: null });
    expect(await choose('outdated')).toMatchObject({ successor: { id: current } });
    expect(await choose()).toMatchObject({ successor: { id: current } });
    await expectProblem(await putStatus(id, alice, undefined), 400, 'BAD_REQUEST');
    await expectProblem(
      await putStatus(id.toUpperCase(), alice, 'outdated', id),
      422,
      'SUCCESSOR_UNAVAILABLE',
    );
  });

  it('自分自身・読めないノート・公開していないノートは 422 で何も変えない。印を付けずに選ぶのと、ID でない値は 400', async () => {
    const { request, createNote, createPublished, putStatus, user } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const id = await createPublished(alice, { title: '手順書' });
    const hidden = await createPublished(bob, { title: '秘密の題', visibility: 'private' });
    for (const wrong of [id, hidden, await createNote(alice, {}), crypto.randomUUID()]) {
      const res = await putStatus(id, alice, 'outdated', wrong);
      expect(await res.clone().text()).not.toContain('秘密の題');
      await expectProblem(res, 422, 'SUCCESSOR_UNAVAILABLE');
    }
    await expectProblem(await putStatus(id, alice, 'normal', hidden), 400, 'BAD_REQUEST');
    await expectProblem(await putStatus(id, alice, 'outdated', 'n-1'), 400, 'BAD_REQUEST');
    // 選べるかは、持ち主や印より先に確かめる
    await expectProblem(
      await putStatus(id, alice, undefined, hidden),
      422,
      'SUCCESSOR_UNAVAILABLE',
    );
    await expectProblem(await putStatus(hidden, alice, 'outdated', id), 404, 'NOT_FOUND');
    await expectProblem(
      await putStatus(hidden, alice, 'outdated', hidden),
      422,
      'SUCCESSOR_UNAVAILABLE',
    );
    expect(await read(await request(`/notes/${id}`, alice))).toMatchObject({
      status: 'normal',
      successor: null,
    });
  });

  it('ほかの人のノートは管理者でも 404、ゴミ箱のノートも 404。読み取りだけのトークンは 403、ログインしていなければ 401、知らない値は 400', async () => {
    const { request, createPublished, putStatus, trash, user } = setup();
    const alice = user('alice');
    const token = alice.token();
    const id = await createPublished(token, { title: '手順書' });
    const admin = await user('admin', { role: 'admin' }).session();
    for (const other of [user('bob').token(), admin]) {
      await expectProblem(await putStatus(id, other, 'outdated'), 404, 'NOT_FOUND');
    }
    const reader = alice.token({ scopes: ['notes:read'] });
    await expectProblem(await putStatus(id, reader, 'outdated'), 403, 'FORBIDDEN');
    await expectProblem(await putStatus(id, undefined, 'outdated'), 401, 'UNAUTHORIZED');
    await expectProblem(await putStatus(id, token, 'verified'), 400, 'BAD_REQUEST');
    expect(await read(await request(`/notes/${id}`, token))).toMatchObject({ status: 'normal' });
    expect((await trash(id, token)).status).toBe(204);
    await expectProblem(await putStatus(id, token, 'outdated'), 404, 'NOT_FOUND');
  });
});

describe('PUT /notes/{id}/accepts-comments', () => {
  const read = async (res: Response) => {
    expect(res.status).toBe(200);
    return (await res.json()) as Record<string, unknown>;
  };

  it('持ち主が変えた値を、読む人の取得と下書きに出す。内容・日時・バージョン番号と変更の一覧は変えず、公開し直しても残り、戻すと元どおり', async () => {
    const { request, createPublished, patch, publish, putAcceptsComments, user, setNow } = setup();
    const owner = user('alice');
    const alice = owner.token();
    const bob = user('bob').token({ scopes: ['notes:read'] });
    const id = await createPublished(alice, { title: '手順', markdown: '本文' });
    const seen = async () => ({
      note: await read(await request(`/notes/${id}`, bob)),
      draft: await read(await request(`/notes/${id}/draft`, alice)),
      changes: await read(await request('/changes', bob)),
    });
    const before = await seen();
    expect(before.note).toMatchObject({ acceptsComments: true });
    expect(before.draft).toMatchObject({ acceptsComments: true });

    setNow(new Date('2026-11-26T18:00:00+09:00'));
    // 何度送っても同じ。トークンでも画面のログインでも変えられる
    for (const auth of [alice, await owner.session()]) {
      expect(await read(await putAcceptsComments(id, auth, false))).toEqual({
        acceptsComments: false,
      });
    }
    expect(await seen()).toEqual({
      note: { ...before.note, acceptsComments: false },
      draft: { ...before.draft, acceptsComments: false },
      changes: before.changes,
    });

    expect((await patch(`/notes/${id}`, alice, '0', { markdown: '改訂' })).status).toBe(200);
    expect(await read(await publish(`/notes/${id}`, alice, '1'))).toMatchObject({
      publishedRevision: 2,
      acceptsComments: false,
    });

    expect(await read(await putAcceptsComments(id, alice, true))).toEqual({
      acceptsComments: true,
    });
    expect((await seen()).note).toMatchObject({ revision: 2, acceptsComments: true });
  });

  it('まだ公開していないノートでも変えられ、公開しても変えたまま', async () => {
    const { request, createNote, publish, putAcceptsComments, user } = setup();
    const alice = user('alice').token();
    const id = await createNote(alice, { title: '手順', markdown: '本文' });
    expect((await putAcceptsComments(id, alice, false)).status).toBe(200);
    expect(await read(await request(`/notes/${id}/draft`, alice))).toMatchObject({
      publishedRevision: null,
      acceptsComments: false,
    });
    expect((await publish(`/notes/${id}`, alice, '0')).status).toBe(200);
    expect(await read(await request(`/notes/${id}`, user('bob').token()))).toMatchObject({
      acceptsComments: false,
    });
  });

  it('ほかの人のノートは管理者でも 404、ゴミ箱のノートも 404。読み取りだけのトークンは 403、ログインしていなければ 401、真偽値でなければ 400 で、どれも変えない', async () => {
    const { request, createPublished, putAcceptsComments, trash, restore, user } = setup();
    const alice = user('alice');
    const token = alice.token();
    const id = await createPublished(token, { title: '手順' });
    const admin = await user('admin', { role: 'admin' }).session();
    for (const auth of [user('bob').token(), admin]) {
      await expectProblem(await putAcceptsComments(id, auth, false), 404, 'NOT_FOUND');
    }
    const reader = alice.token({ scopes: ['notes:read'] });
    await expectProblem(await putAcceptsComments(id, reader, false), 403, 'FORBIDDEN');
    await expectProblem(await putAcceptsComments(id, undefined, false), 401, 'UNAUTHORIZED');
    for (const wrong of ['false', null, undefined]) {
      await expectProblem(await putAcceptsComments(id, token, wrong), 400, 'BAD_REQUEST');
    }
    expect((await trash(id, token)).status).toBe(204);
    await expectProblem(await putAcceptsComments(id, token, false), 404, 'NOT_FOUND');
    expect((await restore(id, token)).status).toBe(200);
    expect(await read(await request(`/notes/${id}`, token))).toMatchObject({
      acceptsComments: true,
    });
  });
});

describe('GET /me/drafts', () => {
  interface Drafts {
    drafts: {
      id: string;
      title: string;
      provisionalTitle: string | null;
      excerpt: string | null;
    }[];
    nextCursor: string | null;
  }
  const idsOf = async (res: Response) => ((await res.json()) as Drafts).drafts.map((d) => d.id);

  it('前に公開して昨日改訂したノートと、今日書いた無題のメモを、下書きを更新した日時の新しい順に返す。変更のない公開済み・ゴミ箱・ほかの人のノートは含めない', async () => {
    const { request, createNote, createPublished, patch, publish, trash, user, setNow } = setup();
    const alice = await user('alice').session();
    const bob = user('bob').token();
    const admin = user('admin', { role: 'admin' });
    setNow(new Date('2026-08-26T10:00:00+09:00'));
    const manual = await createPublished(alice, { title: '手順書', markdown: '手順' });
    await createPublished(alice, { title: '変えていない', markdown: '本文' });
    const yesterday = new Date('2026-11-25T18:00:00+09:00');
    setNow(yesterday);
    expect((await patch(`/notes/${manual}`, alice, '0', { markdown: '改訂中' })).status).toBe(200);
    const today = new Date('2026-11-26T09:00:00+09:00');
    setNow(today);
    const memo = await createNote(alice, { markdown: '```sh\nls\n```\n## 今日のメモ\n続き' });
    expect((await trash(await createNote(alice, { title: '捨てた' }), alice)).status).toBe(204);
    await createNote(bob, { title: 'bob の下書き' });

    const res = await request('/me/drafts', alice);
    expect(res.status).toBe(200);
    // 本文の断片（仮見出し）を含むので、共有のキャッシュにもブラウザーのキャッシュにも残させない
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({
      drafts: [
        {
          id: memo,
          number: 3,
          title: '',
          provisionalTitle: '今日のメモ',
          excerpt: null,
          publishedRevision: null,
          aiGenerated: false,
          lastEditedByType: 'human',
          updatedAt: today.toISOString(),
        },
        {
          id: manual,
          number: 1,
          title: '手順書',
          provisionalTitle: null,
          excerpt: null,
          publishedRevision: 1,
          aiGenerated: false,
          lastEditedByType: 'human',
          updatedAt: yesterday.toISOString(),
        },
      ],
      nextCursor: null,
      highlights: [],
    });
    // 管理者でも、ほかの人の下書きは返さない
    for (const viewer of [admin.token(), await admin.session()]) {
      expect(await idsOf(await request('/me/drafts', viewer))).toEqual([]);
    }

    // 公開し直して公開していない変更がなくなれば、一覧から外れる
    expect((await publish(`/notes/${manual}`, alice, '1')).status).toBe(200);
    expect(await idsOf(await request('/me/drafts', alice))).toEqual([memo]);
  });

  it('無題の下書きでも、本文がコードだけか、秘密情報のおそれがあれば、仮見出しは null', async () => {
    const { request, createNote, user, setNow } = setup();
    const alice = user('alice').token({ scopes: ['notes:write'] });
    await createNote(alice, { markdown: `接続のメモ\ntoken = ${githubToken}` });
    setNow(new Date('2026-11-26T10:01:00+09:00'));
    await createNote(alice, { markdown: '```sql\nSELECT 1;\n```' });

    const { drafts } = (await (await request('/me/drafts', alice)).json()) as Drafts;
    expect(drafts.map((d) => [d.title, d.provisionalTitle])).toEqual([
      ['', null],
      ['', null],
    ]);
  });

  it('limit 件ずつ返し、nextCursor を cursor に付けると続きを返す。形の正しくない cursor は 400', async () => {
    const { request, createNote, user, setNow } = setup();
    const alice = user('alice').token();
    const ids: string[] = [];
    for (const minute of [1, 2, 3]) {
      setNow(new Date(`2026-11-26T10:0${minute}:00+09:00`));
      ids.unshift(await createNote(alice, { title: `下書き ${minute}` }));
    }
    const first = (await (await request('/me/drafts?limit=2', alice)).json()) as Drafts;
    expect(first.drafts.map((d) => d.id)).toEqual(ids.slice(0, 2));
    expect(first.nextCursor).not.toBeNull();
    const rest = await request(
      `/me/drafts?limit=2&cursor=${encodeURIComponent(first.nextCursor ?? '')}`,
      alice,
    );
    expect(await rest.json()).toMatchObject({ drafts: [{ id: ids[2] }], nextCursor: null });
    await expectProblem(await request('/me/drafts?cursor=broken', alice), 400, 'BAD_REQUEST');
  });

  it('q を付けると、自分の下書きのうち、どの語も題か本文に含むものだけを抜粋つきで返す。ほかの人（管理者も）の q には出ない', async () => {
    const { request, createNote, createPublished, user } = setup();
    const alice = user('alice').token();
    const memo = await createNote(alice, { title: '定例', markdown: 'アルパカ計画の 予算' });
    await createNote(alice, { title: '別のメモ', markdown: '予算' });
    await createPublished(alice, { title: '公開したアルパカ', markdown: '予算' });
    const search = async (params: Record<string, string>, viewer = alice) =>
      request(`/me/drafts?${new URLSearchParams(params)}`, viewer);

    const res = (await (await search({ q: '予算 アルパカ' })).json()) as Drafts;
    expect(res.drafts.map((d) => [d.id, d.excerpt])).toEqual([[memo, 'アルパカ計画の 予算']]);
    // 番号の語は、ノートの検索と同じく番号全体で照合する。partial なら途中にも一致し、印と抜粋も同じ決まりで付く
    const numbered = await createNote(alice, { title: '', markdown: 'ERR_420 の調査' });
    expect(await idsOf(await search({ q: 'ERR_42' }))).toEqual([]);
    expect(await (await search({ q: 'ERR_420' })).json()).toMatchObject({
      drafts: [{ id: numbered, excerpt: 'ERR_420 の調査' }],
      highlights: [wholeTermPattern('ERR_420')],
    });
    expect(await (await search({ q: 'ERR_42', match: 'partial' })).json()).toMatchObject({
      drafts: [{ id: numbered, excerpt: 'ERR_420 の調査' }],
      highlights: ['ERR_42'],
    });
    // 連続一致は q をそのまま含むものだけ
    expect(await idsOf(await search({ q: '予算 アルパカ', match: 'literal' }))).toEqual([]);
    expect(await idsOf(await search({ q: '計画の 予算', match: 'literal' }))).toEqual([memo]);
    for (const other of [user('bob').token(), user('admin', { role: 'admin' }).token()]) {
      expect(await idsOf(await search({ q: 'アルパカ' }, other))).toEqual([]);
    }
    // 読める人のノートを探す検索（GET /search）には、下書きを混ぜない
    const found = await request(`/search?${new URLSearchParams({ q: '定例' })}`, alice);
    expect(await found.json()).toMatchObject({ results: [] });
  });

  it('state=unpublished なら、公開したあとに変更があるノートを除く。知らない値は 400', async () => {
    const { request, createNote, createPublished, patch, user } = setup();
    const alice = user('alice').token();
    const memo = await createNote(alice, { title: 'メモ', markdown: '本文' });
    const revised = await createPublished(alice, { title: '手順', markdown: '本文' });
    expect((await patch(`/notes/${revised}`, alice, '0', { markdown: '改訂中' })).status).toBe(200);
    expect(await idsOf(await request('/me/drafts', alice))).toHaveLength(2);
    expect(await idsOf(await request('/me/drafts?state=unpublished', alice))).toEqual([memo]);
    expect((await request('/me/drafts?state=x', alice)).status).toBe(400);
  });

  it.each(['/me/drafts', '/me/notes'])(
    '%s の q が空白だけか長すぎるか、すべての語で 8 語を超えれば 400。連続一致なら語の数によらず探せる',
    async (path) => {
      const { request, user } = setup();
      const alice = user('alice').token();
      const many = 'a b c d e f g h i';
      const status = async (params: Record<string, string>) =>
        (await request(`${path}?${new URLSearchParams(params)}`, alice)).status;
      expect(await status({ q: ' ' })).toBe(400);
      expect(await status({ q: 'あ'.repeat(201) })).toBe(400);
      expect(await status({ q: many })).toBe(400);
      expect(await status({ q: many, match: 'literal' })).toBe(200);
    },
  );

  it('トークンがなければ 401、スコープのないトークンは 403。読み取りだけのトークンで読める', async () => {
    const { request, user } = setup();
    const alice = user('alice');
    await expectProblem(await request('/me/drafts'), 401, 'UNAUTHORIZED');
    await expectProblem(await request('/me/drafts', alice.token({ scopes: [] })), 403, 'FORBIDDEN');
    expect((await request('/me/drafts', alice.token({ scopes: ['notes:read'] }))).status).toBe(200);
  });
});

describe('版の履歴と復元', () => {
  /**
   * alice が画面で書いて公開し（版 1）、書き足している途中に AI（alice のトークン）が書いたノート。
   * 版 2 は割り込まれた人の版、版 3 は AI の版。下書きは版 3 と同じで、バージョン番号は 2
   */
  const withHistory = async () => {
    const s = setup();
    const alice = s.user('alice');
    const cookie = await alice.session();
    const token = alice.token();
    const id = await s.createNote(cookie, { title: '手順', tags: ['運用'], markdown: '一行目' });
    expect((await s.publish(`/notes/${id}`, cookie, '0')).status).toBe(200);
    expect(
      (await s.patch(`/notes/${id}`, cookie, '0', { markdown: '一行目\n二行目' })).status,
    ).toBe(200);
    const written = await s.patch(`/notes/${id}`, token, '1', {
      title: 'AI が直した手順',
      tags: ['運用', 'AI'],
      aiGenerated: true,
      markdown: '一行目\nAI の行',
    });
    expect(written.status).toBe(200);
    return { ...s, alice, cookie, token, id };
  };

  const at = now.toISOString();
  /** 版を書いた人が handle の人か */
  const writtenBy = (handle: string) => expect.objectContaining({ handle });
  /** withHistory の版。文字数は空白を除いて、前の版と比べる */
  const summaries = [
    {
      author: writtenBy('alice'),
      number: 3,
      title: 'AI が直した手順',
      authorType: 'agent',
      copiedAgentEdits: false,
      trigger: 'agent',
      charsAdded: 4,
      charsRemoved: 3,
      startedAt: at,
      endedAt: at,
      createdAt: at,
    },
    {
      author: writtenBy('alice'),
      number: 2,
      title: '手順',
      authorType: 'human',
      copiedAgentEdits: false,
      trigger: 'interrupted',
      charsAdded: 3,
      charsRemoved: 0,
      startedAt: at,
      endedAt: at,
      createdAt: at,
    },
    {
      author: writtenBy('alice'),
      number: 1,
      title: '手順',
      authorType: 'human',
      copiedAgentEdits: false,
      trigger: 'publish',
      charsAdded: 3,
      charsRemoved: 0,
      startedAt: at,
      endedAt: at,
      createdAt: at,
    },
  ];

  /** 過去の版に戻す。本文がなくても空の JSON を送る */
  const restoreRevision = (
    s: ReturnType<typeof setup>,
    id: string,
    number: number | string,
    auth: string | undefined,
    ifMatch = '2',
  ) =>
    s.app.request(`/api/v1/notes/${id}/revisions/${number}/restore`, {
      method: 'POST',
      headers: { ...credential(auth), 'content-type': 'application/json', 'if-match': ifMatch },
      body: '{}',
    });

  describe('GET /notes/{id}/revisions', () => {
    it('本人には、公開中の版より新しい版もすべて、番号の大きい順に公開中の版の番号とともに返す。本文は返さない', async () => {
      const { request, alice, token, id } = await withHistory();
      for (const viewer of [
        token,
        alice.token({ scopes: ['notes:read'] }),
        await alice.session(),
      ]) {
        const res = await request(`/notes/${id}/revisions`, viewer);
        expect(res.status).toBe(200);
        expect(await res.json()).toEqual({ publishedRevision: 1, revisions: summaries });
      }
    });

    it('ほかの人には、ノートを読めれば公開した版だけを返す。管理者も同じで、非公開にすると管理者にも 404', async () => {
      const { request, putVisibility, user, token, id } = await withHistory();
      const bob = user('bob').token({ scopes: ['notes:read'] });
      const admin = user('admin', { role: 'admin' });
      const viewers = [bob, admin.token(), await admin.session()];
      for (const viewer of viewers) {
        expect(await (await request(`/notes/${id}/revisions`, viewer)).json()).toEqual({
          publishedRevision: 1,
          revisions: summaries.slice(2),
        });
      }
      expect((await putVisibility(id, token, 'private')).status).toBe(200);
      for (const viewer of viewers) {
        await expectProblem(await request(`/notes/${id}/revisions`, viewer), 404, 'NOT_FOUND');
      }
    });

    it('まだ公開していないノートは本人にだけ見え、版がなければ空', async () => {
      const { request, createNote, user, token } = await withHistory();
      const id = await createNote(token, {});
      expect(await (await request(`/notes/${id}/revisions`, token)).json()).toEqual({
        publishedRevision: null,
        revisions: [],
      });
      await expectProblem(
        await request(`/notes/${id}/revisions`, user('bob').token()),
        404,
        'NOT_FOUND',
      );
    });

    it('ないノートと、ゴミ箱のノート（本人にも）は 404。トークンがなければ 401、スコープのないトークンは 403', async () => {
      const { request, trash, alice, token, id } = await withHistory();
      await expectProblem(await request('/notes/id-999/revisions', token), 404, 'NOT_FOUND');
      await expectProblem(await request(`/notes/${id}/revisions`), 401, 'UNAUTHORIZED');
      await expectProblem(
        await request(`/notes/${id}/revisions`, alice.token({ scopes: [] })),
        403,
        'FORBIDDEN',
      );
      expect((await trash(id, token)).status).toBe(204);
      await expectProblem(await request(`/notes/${id}/revisions`, token), 404, 'NOT_FOUND');
    });
  });

  describe('GET /notes/{id}/revisions/{number}', () => {
    it('版の全文を返す', async () => {
      const { request, token, id } = await withHistory();
      const res = await request(`/notes/${id}/revisions/2`, token);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        ...summaries[1],
        tags: ['運用'],
        emoji: null,
        aiGenerated: false,
        markdown: '一行目\n二行目',
      });
    });

    it('diff に版の番号を付けると、その版からこの版への行ごとの差分と、その版の題を添える', async () => {
      const { request, token, id } = await withHistory();
      expect(await (await request(`/notes/${id}/revisions/3?diff=2`, token)).json()).toEqual({
        ...summaries[0],
        // タグは表記をそろえたもの
        tags: ['運用', 'AI'],
        emoji: null,
        aiGenerated: true,
        markdown: '一行目\nAI の行',
        diff: {
          base: 2,
          title: '手順',
          tags: ['運用'],
          lines: [
            { op: 'equal', text: '一行目' },
            { op: 'delete', text: '二行目' },
            { op: 'insert', text: 'AI の行' },
          ],
        },
      });
    });

    it('引用元は公開時のHTMLからリンク先を除き、閲覧のたびに変換しない', async () => {
      const { user, createPublished, request, rendered } = setup();
      const alice = user('alice').token();
      const bob = user('bob').token({ scopes: ['notes:read'] });
      const hidden = await createPublished(alice, {
        title: '控え',
        markdown: '内容',
        visibility: 'private',
      });
      const id = await createPublished(alice, { title: '手順', markdown: '[[控え]]' });
      const published = await request(`/notes/${id}?format=html`, alice);
      expect(((await published.json()) as { html: string }).html).toContain(hidden);
      rendered.length = 0;
      const response = await request(`/notes/${id}/revisions/1?render=html`, bob);
      expect(response.status).toBe(200);
      const { html } = (await response.json()) as { html: string };
      expect(rendered).toEqual([]);
      expect(html).toContain('控え');
      expect(html).not.toContain(hidden);
      expect(html).not.toContain('href');
    });

    it('ほかの人は公開した版を読め、まだ公開していない版は、比べる版としても、ない版と同じく 404', async () => {
      const { request, user, token, id } = await withHistory();
      const bob = user('bob').token({ scopes: ['notes:read'] });
      expect(await (await request(`/notes/${id}/revisions/1`, bob)).json()).toEqual({
        ...summaries[2],
        tags: ['運用'],
        emoji: null,
        aiGenerated: false,
        markdown: '一行目',
      });
      expect(
        await (await request(`/notes/${id}/revisions/1?render=html`, bob)).json(),
      ).toMatchObject({
        number: 1,
        html: expect.stringContaining('一行目'),
      });
      await expectProblem(
        await request(`/notes/${id}/revisions/2?render=html`, bob),
        404,
        'NOT_FOUND',
      );
      await expectProblem(await request(`/notes/${id}/revisions/2`, bob), 404, 'NOT_FOUND');
      await expectProblem(await request(`/notes/${id}/revisions/1?diff=3`, bob), 404, 'NOT_FOUND');
      await expectProblem(await request(`/notes/${id}/revisions/9`, token), 404, 'NOT_FOUND');
      await expectProblem(
        await request(`/notes/${id}/revisions/3?diff=9`, token),
        404,
        'NOT_FOUND',
      );
    });

    it('版の番号と diff が 1 以上の整数でなければ 400', async () => {
      const { request, token, id } = await withHistory();
      for (const path of ['abc', '0', '-1', '1.5', '1?diff=x', '1?diff=0']) {
        await expectProblem(
          await request(`/notes/${id}/revisions/${path}`, token),
          400,
          'BAD_REQUEST',
        );
      }
    });
  });

  /**
   * 版のうち、ほかの人に見せるのは公開ノートで公開した版だけ。
   * 人が書き、編集が止まって 10 分たつと、区切りのジョブが作業途中の内容を版にする
   */
  describe('ほかの人に見せる版', () => {
    /** 書き始め（now）から minutes 分たった時刻 */
    const minutesLater = (minutes: number) => new Date(now.getTime() + minutes * 60_000);

    /**
     * alice が画面で書く。版 1 は、公開する前に編集が止まって区切られた仮説。版 2 で書き直して初めて公開する。
     * visibility を private にすると、非公開のノートとして書く
     */
    const firstPublishedAtTwo = async (visibility: 'public' | 'private' = 'public') => {
      const s = setup();
      const alice = s.user('alice');
      const cookie = await alice.session();
      const id = await s.createNote(cookie, {
        title: '仮説',
        markdown: '原因は担当者の設定ミスの可能性あり',
        visibility,
      });
      s.setNow(minutesLater(10));
      expect(await s.runCloseIdleSessions()).toBe(1);
      expect(
        (
          await s.patch(`/notes/${id}`, cookie, '0', {
            title: '原因',
            markdown: '設定ファイルの不整合が原因',
          })
        ).status,
      ).toBe(200);
      expect((await s.publish(`/notes/${id}`, cookie, '1')).status).toBe(200);
      return { ...s, alice, cookie, id, bob: s.user('bob').token({ scopes: ['notes:read'] }) };
    };

    /** firstPublishedAtTwo のあと、版 3 を作業途中で区切り、版 4 で書き直して公開する */
    const publishedAtTwoAndFour = async () => {
      const s = await firstPublishedAtTwo();
      const { patch, publish, setNow, runCloseIdleSessions, cookie, id } = s;
      setNow(minutesLater(20));
      expect(
        (
          await patch(`/notes/${id}`, cookie, '1', {
            markdown: '設定ファイルの不整合が原因\n担当者に未確認の推測',
          })
        ).status,
      ).toBe(200);
      setNow(minutesLater(30));
      expect(await runCloseIdleSessions()).toBe(1);
      expect(
        (
          await patch(`/notes/${id}`, cookie, '2', {
            markdown: '設定ファイルの不整合が原因\n再発防止に検証を足した',
          })
        ).status,
      ).toBe(200);
      expect((await publish(`/notes/${id}`, cookie, '3')).status).toBe(200);
      return s;
    };

    const numbersOf = async (res: Response) =>
      ((await res.json()) as { revisions: { number: number }[] }).revisions.map((r) => r.number);

    it('初回公開が版 2 なら、ほかの人には版 2 だけが見え、版 1 の題と本文は一覧・全文・差分のどこにも出ず、比べる版にも指定できない', async () => {
      const { request, user, bob, id } = await firstPublishedAtTwo();
      const admin = user('admin', { role: 'admin' });
      for (const viewer of [bob, admin.token(), await admin.session()]) {
        const list = await request(`/notes/${id}/revisions`, viewer);
        expect(list.status).toBe(200);
        const body = await list.text();
        expect(JSON.parse(body)).toEqual({
          publishedRevision: 2,
          revisions: [
            {
              number: 2,
              title: '原因',
              author: writtenBy('alice'),
              authorType: 'human',
              copiedAgentEdits: false,
              trigger: 'publish',
              // 最初に見せた版なので、空の本文と比べる
              charsAdded: 13,
              charsRemoved: 0,
              startedAt: minutesLater(10).toISOString(),
              endedAt: minutesLater(10).toISOString(),
              createdAt: minutesLater(10).toISOString(),
            },
          ],
        });
        expect(body).not.toContain('仮説');
        expect(body).not.toContain('設定ミス');
        const full = await request(`/notes/${id}/revisions/2`, viewer);
        expect(await full.json()).toMatchObject({ number: 2, charsAdded: 13, charsRemoved: 0 });
        await expectProblem(await request(`/notes/${id}/revisions/1`, viewer), 404, 'NOT_FOUND');
        await expectProblem(
          await request(`/notes/${id}/revisions/2?diff=1`, viewer),
          404,
          'NOT_FOUND',
        );
      }
    });

    it('版 2 と版 4 だけを公開したら、ほかの人には版 4 と版 2 だけが並び、版 4 の文字数と差分は版 2 と比べる', async () => {
      const { request, bob, id } = await publishedAtTwoAndFour();
      const list = (await (await request(`/notes/${id}/revisions`, bob)).json()) as {
        publishedRevision: number;
        revisions: { number: number; charsAdded: number; charsRemoved: number }[];
      };
      expect(list.publishedRevision).toBe(4);
      expect(list.revisions).toMatchObject([
        { number: 4, trigger: 'publish', charsAdded: 11, charsRemoved: 0 },
        { number: 2, trigger: 'publish', charsAdded: 13, charsRemoved: 0 },
      ]);
      expect(await (await request(`/notes/${id}/revisions/4?diff=2`, bob)).json()).toMatchObject({
        number: 4,
        charsAdded: 11,
        charsRemoved: 0,
        diff: {
          base: 2,
          title: '原因',
          lines: [
            { op: 'equal', text: '設定ファイルの不整合が原因' },
            { op: 'insert', text: '再発防止に検証を足した' },
          ],
        },
      });
      for (const path of ['3', '1', '4?diff=3', '2?diff=1']) {
        await expectProblem(await request(`/notes/${id}/revisions/${path}`, bob), 404, 'NOT_FOUND');
      }
    });

    it('持ち主には従来どおりすべての版を 1 つ前の版と比べて見せ、どの版にも戻せる', async () => {
      const s = await publishedAtTwoAndFour();
      const { request, cookie, id } = s;
      const list = (await (await request(`/notes/${id}/revisions`, cookie)).json()) as {
        revisions: unknown[];
      };
      expect(list.revisions).toMatchObject([
        { number: 4, trigger: 'publish', charsAdded: 11, charsRemoved: 10 },
        { number: 3, trigger: 'idle', charsAdded: 10, charsRemoved: 0 },
        { number: 2, trigger: 'publish', charsAdded: 13, charsRemoved: 17 },
        { number: 1, trigger: 'idle', charsAdded: 17, charsRemoved: 0 },
      ]);
      expect(await (await request(`/notes/${id}/revisions/3?diff=2`, cookie)).json()).toMatchObject(
        {
          markdown: '設定ファイルの不整合が原因\n担当者に未確認の推測',
          diff: { base: 2 },
        },
      );
      const restored = await restoreRevision(s, id, 1, cookie, '3');
      expect(restored.status).toBe(200);
      expect(await restored.json()).toMatchObject({
        markdown: '原因は担当者の設定ミスの可能性あり',
      });
    });

    it('非公開のうちに公開した版は、あとで公開ノートにして別の版を公開しても、ほかの人には見えない', async () => {
      const s = await firstPublishedAtTwo('private');
      const { request, patch, publish, putVisibility, setNow, cookie, bob, id } = s;
      // 非公開のまま版 3 を公開してから公開ノートにすると、そのときの公開中の版（版 3）だけを見せる
      setNow(minutesLater(20));
      expect(
        (await patch(`/notes/${id}`, cookie, '1', { markdown: '非公開のうちの書き直し' })).status,
      ).toBe(200);
      expect((await publish(`/notes/${id}`, cookie, '2')).status).toBe(200);
      expect((await putVisibility(id, cookie, 'public')).status).toBe(200);
      expect(await numbersOf(await request(`/notes/${id}/revisions`, bob))).toEqual([3]);
      // 公開ノートで版 4 を公開しても、非公開のうちに公開した版 2 は見えない
      expect(
        (await patch(`/notes/${id}`, cookie, '2', { markdown: '公開してからの書き足し' })).status,
      ).toBe(200);
      expect((await publish(`/notes/${id}`, cookie, '3')).status).toBe(200);
      expect(await numbersOf(await request(`/notes/${id}/revisions`, bob))).toEqual([4, 3]);
      await expectProblem(await request(`/notes/${id}/revisions/2`, bob), 404, 'NOT_FOUND');
      expect(await numbersOf(await request(`/notes/${id}/revisions`, cookie))).toEqual([
        4, 3, 2, 1,
      ]);
    });

    it('一度見せた版は、非公開にしてまた公開ノートにしても見える。非公開の間に公開した版は、最後に公開中だったものだけが加わる', async () => {
      const s = await firstPublishedAtTwo();
      const { request, patch, publish, putVisibility, setNow, cookie, bob, id } = s;
      expect((await putVisibility(id, cookie, 'private')).status).toBe(200);
      await expectProblem(await request(`/notes/${id}/revisions`, bob), 404, 'NOT_FOUND');
      setNow(minutesLater(20));
      for (const [version, markdown] of [
        ['1', '非公開のうちの版 3'],
        ['2', '非公開のうちの版 4'],
      ] as const) {
        expect((await patch(`/notes/${id}`, cookie, version, { markdown })).status).toBe(200);
        expect((await publish(`/notes/${id}`, cookie, String(Number(version) + 1))).status).toBe(
          200,
        );
      }
      expect((await putVisibility(id, cookie, 'public')).status).toBe(200);
      expect(await numbersOf(await request(`/notes/${id}/revisions`, bob))).toEqual([4, 2]);
      expect(await (await request(`/notes/${id}/revisions/4?diff=2`, bob)).json()).toMatchObject({
        diff: { base: 2 },
      });
    });
  });

  describe('POST /notes/{id}/revisions/{number}/restore', () => {
    it('確認後に保存したら409で原稿と履歴を保つ。確認し直すと復元できる', async () => {
      const s = await withHistory();
      const { id, cookie, request, patch } = s;
      const path = `/notes/${id}`;
      const read = async (suffix: string) => (await request(path + suffix, cookie)).json();
      expect((await patch(path, cookie, '2', { markdown: '確認後の原稿' })).status).toBe(200);
      const before = await read('/revisions');
      const old = await restoreRevision(s, id, 2, cookie, '2');
      expect(old.status).toBe(409);
      expect(await old.json()).toMatchObject({
        code: 'CONFLICT',
        data: { current: { version: 3, markdown: '確認後の原稿' } },
      });
      expect(await read('/draft')).toMatchObject({ version: 3, markdown: '確認後の原稿' });
      expect(await read('/revisions')).toEqual(before);
      const fresh = await restoreRevision(s, id, 2, cookie, '3');
      expect(fresh.status).toBe(200);
      expect(await fresh.json()).toMatchObject({ version: 4, markdown: '一行目\n二行目' });
      expect(await read('/revisions/4')).toMatchObject({
        trigger: 'interrupted',
        markdown: '確認後の原稿',
      });
      expect((await restoreRevision(s, id, 2, cookie, '3')).status).toBe(409);
      await expectProblem(await restoreRevision(s, id, 2, cookie, '*'), 400, 'BAD_REQUEST');
    });

    it('AI の書き込みの間に人が書いた版へ戻すと、AI が書いたものは下書きに残っていないと返す', async () => {
      const s = setup();
      const alice = s.user('alice');
      const cookie = await alice.session();
      const id = await s.createPublished(cookie, { title: '手順', markdown: '公開した本文' });
      const write = async (auth: string, version: string, markdown: string) =>
        expect((await s.patch(`/notes/${id}`, auth, version, { markdown })).status).toBe(200);
      const edited = async (res: Response) => {
        expect(res.status).toBe(200);
        return ((await res.json()) as { hasUnpublishedAgentEdits: boolean })
          .hasUnpublishedAgentEdits;
      };
      await write(alice.token(), '0', 'AI の 1 回目');
      expect(await edited(await restoreRevision(s, id, 1, cookie, '1'))).toBe(false);
      await write(cookie, '2', '人の本文');
      // 書く前に、人の本文が版 4 になる
      await write(alice.token(), '3', 'AI の 2 回目');
      expect(await edited(await restoreRevision(s, id, 2, cookie, '4'))).toBe(true);
      expect(await edited(await restoreRevision(s, id, 4, cookie, '5'))).toBe(false);
    });

    it('持ち主は 200 で版の題と本文に戻し、下書きを返す。戻した内容は restore の版になり、公開中の版は変えない', async () => {
      const s = await withHistory();
      const { request, user, cookie, id } = s;
      const res = await restoreRevision(s, id, 2, cookie);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({
        id,
        title: '手順',
        markdown: '一行目\n二行目',
        version: 3,
        publishedRevision: 1,
        hasUnpublishedChanges: true,
        lastEditedByType: 'human',
      });
      const history = (await (await request(`/notes/${id}/revisions`, cookie)).json()) as {
        revisions: { number: number }[];
      };
      expect(history.revisions[0]).toEqual({
        number: 4,
        title: '手順',
        author: writtenBy('alice'),
        authorType: 'human',
        copiedAgentEdits: false,
        trigger: 'restore',
        charsAdded: 3,
        charsRemoved: 4,
        startedAt: at,
        endedAt: at,
        createdAt: at,
      });
      expect(
        await (await request(`/notes/${id}?format=markdown`, user('bob').token())).json(),
      ).toMatchObject({ markdown: '一行目', revision: 1 });
    });

    it('編集中のセッションがあれば、戻す前の下書きを割り込みの版に残す。バージョン番号が上がるので、ほかの画面の自動保存は 409', async () => {
      const s = await withHistory();
      const { request, patch, cookie, id } = s;
      expect((await patch(`/notes/${id}`, cookie, '2', { markdown: '書きかけ' })).status).toBe(200);
      expect((await restoreRevision(s, id, 1, cookie, '3')).status).toBe(200);

      const history = (await (await request(`/notes/${id}/revisions`, cookie)).json()) as {
        revisions: { number: number; trigger: string; authorType: string }[];
      };
      expect(history.revisions.slice(0, 2)).toMatchObject([
        { number: 5, trigger: 'restore', authorType: 'human' },
        { number: 4, trigger: 'interrupted', authorType: 'human' },
      ]);
      expect(await (await request(`/notes/${id}/revisions/4`, cookie)).json()).toMatchObject({
        markdown: '書きかけ',
      });
      const stale = await patch(`/notes/${id}`, cookie, '3', { markdown: '古い画面の続き' });
      expect(stale.status).toBe(409);
      expect(await stale.json()).toMatchObject({
        code: 'CONFLICT',
        data: { current: { version: 4, markdown: '一行目' } },
      });
    });

    it('下書きがその版と同じなら、版を作らずに 200 でいまの下書きを返す', async () => {
      const s = await withHistory();
      const { request, token, id } = s;
      const before = savedPart(await (await request(`/notes/${id}/draft`, token)).json());
      const res = await restoreRevision(s, id, 3, token);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(before);
      expect(await (await request(`/notes/${id}/revisions`, token)).json()).toEqual({
        publishedRevision: 1,
        revisions: summaries,
      });
    });

    it('トークンで戻すと、戻した版は AI の版になる', async () => {
      const s = await withHistory();
      const { request, token, id } = s;
      expect(await (await restoreRevision(s, id, 1, token)).json()).toMatchObject({
        markdown: '一行目',
        lastEditedByType: 'agent',
      });
      const history = (await (await request(`/notes/${id}/revisions`, token)).json()) as {
        revisions: unknown[];
      };
      expect(history.revisions[0]).toMatchObject({
        number: 4,
        authorType: 'agent',
        trigger: 'restore',
      });
    });

    it('ない版は 404。持ち主でなければ、読めるノートは 403、読めないノートは 404（管理者も）。どれも戻さない', async () => {
      const s = await withHistory();
      const { request, putVisibility, user, token, id } = s;
      const bob = user('bob').token();
      const admin = user('admin', { role: 'admin' });
      await expectProblem(await restoreRevision(s, id, 9, token), 404, 'NOT_FOUND');
      for (const viewer of [bob, admin.token(), await admin.session()]) {
        await expectProblem(await restoreRevision(s, id, 1, viewer), 403, 'FORBIDDEN');
      }
      expect((await putVisibility(id, token, 'private')).status).toBe(200);
      for (const viewer of [bob, admin.token(), await admin.session()]) {
        await expectProblem(await restoreRevision(s, id, 1, viewer), 404, 'NOT_FOUND');
      }
      expect(await (await request(`/notes/${id}/draft`, token)).json()).toMatchObject({
        markdown: '一行目\nAI の行',
        version: 2,
      });
    });

    it('トークンがなければ 401、読み取りだけのトークンは 403、ゴミ箱のノートは本人にも 404、版の番号が 1 以上の整数でなければ 400', async () => {
      const s = await withHistory();
      const { trash, alice, token, id } = s;
      await expectProblem(await restoreRevision(s, id, 1, undefined), 401, 'UNAUTHORIZED');
      await expectProblem(
        await restoreRevision(s, id, 1, alice.token({ scopes: ['notes:read'] })),
        403,
        'FORBIDDEN',
      );
      await expectProblem(await restoreRevision(s, id, 'abc', token), 400, 'BAD_REQUEST');
      expect((await trash(id, token)).status).toBe(204);
      await expectProblem(await restoreRevision(s, id, 1, token), 404, 'NOT_FOUND');
    });
  });
});

it('応答は、決まりのない限りどのキャッシュにも残させない（下書き・本人の情報・管理・断った要求も）', async () => {
  const { app, user, createNote } = setup();
  const admin = user('admin', { role: 'admin' });
  const session = await admin.session();
  const id = await createNote(admin.token(), { title: '題', markdown: '本文' });
  for (const [path, status] of [
    [`/api/v1/notes/${id}/draft`, 200],
    ['/api/v1/me', 200],
    ['/api/v1/me/tokens', 200],
    ['/api/v1/me/insights', 200],
    ['/api/v1/admin/users', 200],
    ['/api/v1/usage/metrics', 200],
    ['/api/v1/notes?limit=0', 400],
    ['/files/unknown/a.png', 404],
    ['/unknown', 404],
  ] as const) {
    const res = await app.request(path, { headers: credential(session) });
    expect(res.status, path).toBe(status);
    expect(res.headers.get('cache-control'), path).toBe('private, no-store');
  }
});

/** PostgreSQL が保存できない文字。NUL は書き込みと検索の SQL が失敗し、対になっていないサロゲートは別の文字に替わる */
describe.each([
  ['NUL', '\0'],
  ['対になっていないサロゲート', '\ud83d'],
])('保存できない文字（%s）', (_name, broken) => {
  const reason =
    '保存できない文字（NUL か、絵文字などが途中で切れた文字）が入っています。取り除いて送り直してください';

  it.each([
    ['題', '/notes', { title: `題${broken}`, markdown: '' }, ['body', 'title']],
    ['本文', '/notes', { title: '', markdown: `本文${broken}` }, ['body', 'markdown']],
    ['プレビュー', '/preview', { markdown: `[[題${broken}]]` }, ['markdown']],
  ])('%sに入っていれば、理由と場所を付けて 400 で断る', async (_field, path, body, at) => {
    const { user, request } = setup();

    const res = await request(path, user('alice').token(), body);

    expect(res.status).toBe(400);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({
      code: 'BAD_REQUEST',
      title: reason,
      data: { issues: [{ path: at }] },
    });
  });
});

it.each([
  '/api/v1/notes/a%00',
  '/api/v1/notes/a%00.md',
  '/api/v1/notes?tag=a%00',
  '/files/a%00/a.png',
  '/html/a%00',
  '/avatars/a%00',
])('URL に NUL が入っていれば、手続きでないルートも 400 で断る（%s）', async (path) => {
  const { app, user } = setup();

  const res = await app.request(path, { headers: credential(user('alice').token()) });

  await expectProblem(res, 400, 'BAD_REQUEST');
});

describe('本文のプレビュー（POST /preview）', () => {
  it('送った本文を公開するときと同じ変換で HTML にして返し、ノートは作らない', async () => {
    const { request, user } = setup();
    const alice = user('alice');
    for (const auth of [await alice.session(), alice.token()]) {
      const res = await request('/preview', auth, { markdown: '# 見出し' });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ html: '<p># 見出し</p>', mentions: [] });
    }
    expect(await (await request('/notes', alice.token())).json()).toMatchObject({ notes: [] });
  });

  it('本文で呼んだ人を、sourceId のノートの持ち主（送らなければ本人）を除いて返す', async () => {
    const { request, user } = setup();
    const [alice, bob] = [user('alice'), user('bob')];
    const created = await request('/notes', alice.token(), { title: '題', markdown: '' });
    const { id } = (await created.json()) as { id: string };
    const markdown = '@alice と @bob と @nobody';
    const preview = async (auth: string, body: object) =>
      (await request('/preview', auth, { markdown, ...body })).json();

    expect(await preview(alice.token(), { sourceId: id })).toMatchObject({ mentions: [bob.owner] });
    // ノートを編集できない人には、そのノートの持ち主を基準にしない
    expect(await preview(bob.token(), { sourceId: id })).toMatchObject({ mentions: [alice.owner] });
    expect(await preview(bob.token(), {})).toMatchObject({ mentions: [alice.owner] });
  });

  it('idPrefix を送ると、HTML の id の前に付ける（コメントの書く欄のように、ほかの本文と同じページに出すとき）。使えない文字は 400', async () => {
    const { request, user } = setup();
    const token = user('alice').token();
    const res = await request('/preview', token, { markdown: 'a', idPrefix: 'comment-preview-1-' });
    expect(await res.json()).toMatchObject({ html: '<p id="comment-preview-1-">a</p>' });
    await expectProblem(
      await request('/preview', token, { markdown: 'a', idPrefix: '"><script>' }),
      400,
      'BAD_REQUEST',
    );
  });

  it('publicLinks を送ると、自分だけが読めるノートへのリンクを張らない（だれにでも見せる「このサイトについて」のプレビュー）', async () => {
    const { request, user, createPublished } = setup();
    const token = user('alice').token();
    const open = await createPublished(token, { title: '公開の手順', markdown: '本文' });
    const mine = await createPublished(token, {
      title: '自分の手順',
      markdown: '本文',
      visibility: 'private',
    });
    const html = async (body: object) =>
      ((await (await request('/preview', token, body)).json()) as { html: string }).html;
    const markdown = '[[公開の手順]] と [[自分の手順]]';
    const link = `<a href="/notes/${open}">公開の手順</a>`;
    expect(await html({ markdown })).toBe(
      `<p>${link} と <a href="/notes/${mine}">自分の手順</a></p>`,
    );
    expect(await html({ markdown, publicLinks: true })).toBe(`<p>${link} と [[自分の手順]]</p>`);
  });

  it('ログインしていなければ 401、読むだけのトークンは 403', async () => {
    const { request, user } = setup();
    await expectProblem(
      await request('/preview', undefined, { markdown: 'a' }),
      401,
      'UNAUTHORIZED',
    );
    const reader = user('alice').token({ scopes: ['notes:read'] });
    await expectProblem(await request('/preview', reader, { markdown: 'a' }), 403, 'FORBIDDEN');
  });

  it('時間の上限までに変換しきれなければ 422 BODY_TOO_COMPLEX', async () => {
    const { request, user } = setup();
    const res = await request('/preview', user('alice').token(), { markdown: 'TOO_COMPLEX' });
    await expectProblem(res, 422, 'BODY_TOO_COMPLEX');
  });
});

describe('GET /changes', () => {
  type Change = { type: string; noteId: string; note?: { title: string } };
  const read = async (
    request: ReturnType<typeof setup>['request'],
    auth: string,
    cursor?: string | null,
  ) => {
    const res = await request(`/changes${cursor ? `?cursor=${cursor}` : ''}`, auth);
    expect(res.status).toBe(200);
    return (await res.json()) as { changes: Change[]; cursor: string | null; hasMore: boolean };
  };

  it('公開・公開範囲の変更・ゴミ箱を起きた順に、読む人から見たいまの状態で返し、cursor のあとの変更だけを続きから読める', async () => {
    const { user, request, createPublished, putVisibility, trash } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token({ scopes: ['notes:read'] });
    const a = await createPublished(alice, { title: 'A' });
    const b = await createPublished(alice, { title: 'B' });

    const first = await read(request, bob);
    expect(first.changes).toEqual([
      expect.objectContaining({
        type: 'upsert',
        noteId: a,
        note: expect.objectContaining({ title: 'A' }),
      }),
      expect.objectContaining({ type: 'upsert', noteId: b }),
    ]);
    expect(first.hasMore).toBe(false);
    // いいねの付け外しとコメントは変更にならないので、写しが古くならないよう数を持たない
    expect(first.changes[0]?.note).not.toHaveProperty('likeCount');
    expect(first.changes[0]?.note).not.toHaveProperty('commentCount');

    // 変わっていなければ、同じ cursor で空
    expect(await read(request, bob, first.cursor)).toEqual({
      changes: [],
      cursor: first.cursor,
      hasMore: false,
    });

    expect((await putVisibility(a, alice, 'private')).status).toBe(200);
    expect((await trash(b, alice)).status).toBe(204);
    const next = await read(request, bob, first.cursor);
    expect(next.changes).toEqual([
      expect.objectContaining({ type: 'remove', noteId: a }),
      expect.objectContaining({ type: 'remove', noteId: b }),
    ]);
    expect(next.changes[0]).not.toHaveProperty('note');
  });

  it('「この情報は古い」の切り替えは、読める人には upsert で知らせ、読めない人には何も返さない', async () => {
    const { user, request, createNote, createPublished, putStatus } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const shown = await createPublished(alice, { title: '手順書' });
    const hidden = await createPublished(alice, { title: '自分用', visibility: 'private' });
    const draft = await createNote(alice, { title: '書きかけ' });
    const { cursor } = await read(request, bob);
    for (const id of [hidden, draft, shown, shown]) {
      expect((await putStatus(id, alice, 'outdated')).status).toBe(200);
    }
    const upsert = (noteId: string) =>
      expect.objectContaining({
        type: 'upsert',
        noteId,
        note: expect.objectContaining({ status: 'outdated' }),
      });
    // 同じ値をもう一度送っても、変更にはならない
    expect((await read(request, bob, cursor)).changes).toEqual([upsert(shown)]);
    expect((await read(request, alice, cursor)).changes).toEqual([upsert(hidden), upsert(shown)]);
  });

  it('読めないまま公開したノートは知らせない。持ち主には自分の非公開ノートも upsert で返す', async () => {
    const { user, request, createPublished } = setup();
    const alice = user('alice').token();
    const id = await createPublished(alice, { title: '自分用', visibility: 'private' });
    expect((await read(request, user('bob').token())).changes).toEqual([]);
    expect((await read(request, alice)).changes).toEqual([
      expect.objectContaining({ type: 'upsert', noteId: id }),
    ]);
  });

  it('非公開で公開を重ねたノートを公開ノートにしても、ほかの人には 1 件だけ返す', async () => {
    const { user, request, createPublished, putStatus, putVisibility } = setup();
    const alice = user('alice').token();
    const id = await createPublished(alice, { title: '手順書', visibility: 'private' });
    await putStatus(id, alice, 'outdated');
    await putStatus(id, alice, 'normal');
    expect((await putVisibility(id, alice, 'public')).status).toBe(200);
    expect((await read(request, user('bob').token())).changes).toEqual([
      expect.objectContaining({ type: 'upsert', noteId: id }),
    ]);
  });

  it('limit を超える変更は hasMore で知らせ、cursor で続きを読む。壊れた cursor は 400、認証なしは 401', async () => {
    const { user, request, createPublished } = setup();
    const alice = user('alice').token();
    for (const title of ['1', '2', '3']) await createPublished(alice, { title });
    const page = (await (await request('/changes?limit=2', alice)).json()) as {
      changes: Change[];
      cursor: string;
      hasMore: boolean;
    };
    expect(page.changes).toHaveLength(2);
    expect(page.hasMore).toBe(true);
    const rest = await read(request, alice, page.cursor);
    expect(rest.changes.map((c) => c.note?.title)).toEqual(['3']);
    expect((await request('/changes?cursor=broken', alice)).status).toBe(400);
    // 同じ形でも、この DB にない先の位置（バックアップから戻す前に受け取った cursor）
    const fresh = setup();
    const res = await fresh.request(`/changes?cursor=${rest.cursor}`, fresh.user('alice').token());
    expect(res.status).toBe(400);
    expect((await request('/changes')).status).toBe(401);
  });
});

describe('自分のノートの複製（POST /notes/{id}/duplicate）', () => {
  const withNote = async () => {
    const s = setup();
    const [alice, bob, carol] = [s.user('alice'), s.user('bob'), s.user('carol')];
    const cookies = { alice: await alice.session(), bob: await bob.session() };
    const id = await s.createPublished(alice.token(), {
      title: '第 1 回の議事録',
      markdown: '決まったこと',
      tags: ['議事録'],
      emoji: '📝',
      aiGenerated: true,
      visibility: 'restricted',
    });
    const send = (method: string, path: string, auth: string, body?: unknown, extra = {}) =>
      s.app.request(`/api/v1${path}`, {
        method,
        headers: {
          ...credential(auth),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...extra,
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const duplicate = (auth: string, key?: string, from = id) =>
      send('POST', `/notes/${from}/duplicate`, auth, {}, key && { 'idempotency-key': key });
    return { ...s, alice, bob, carol, cookies, id, send, duplicate };
  };

  it('共同編集者が書いた内部リンクは、複製も、その複製も、公開したときに持ち主だけが読めるノートを明かさない', async () => {
    const { send, duplicate, publish, createPublished, alice, cookies, id } = await withNote();
    const secret = await createPublished(alice.token(), {
      title: '人事の検討',
      markdown: '秘密',
      visibility: 'private',
    });
    expect((await send('PUT', `/notes/${id}/co-editors/bob`, cookies.alice, {})).status).toBe(200);
    const draft = await (await send('GET', `/notes/${id}/draft`, cookies.bob)).json();
    const written = await send(
      'PATCH',
      `/notes/${id}`,
      cookies.bob,
      { markdown: '[[人事の検討]]' },
      { 'if-match': `"${draft.version}"` },
    );
    expect(written.status).toBe(200);

    const copy = await (await duplicate(cookies.alice)).json();
    const second = await (await duplicate(cookies.alice, undefined, copy.id)).json();
    for (const made of [copy, second]) {
      const published = await publish(`/notes/${made.id}`, cookies.alice, `"${made.version}"`);
      expect(published.status).toBe(200);
      const { html } = await (await send('GET', `/notes/${made.id}`, cookies.alice)).json();
      expect(html).toContain('人事の検討');
      expect(html).not.toContain(secret);
    }

    // 書く画面の「別の下書きに残す」でも同じ。もとのノートを渡すと、書いた人の記録を引き継ぐ。ノートではない ID（利用者の ID）を
    // 渡しても、その人に読めるノートかどうかは分からない。誰でも読めるノートにはリンクする
    const open = await createPublished(alice.token(), { title: '公開の手順', markdown: '手順' });
    for (const sourceId of [id, alice.owner.id]) {
      const fork = { title: '残した', markdown: '[[人事の検討]] [[公開の手順]]', sourceId };
      const kept = await (await send('POST', '/notes', cookies.alice, fork)).json();
      expect((await publish(`/notes/${kept.id}`, cookies.alice, '"0"')).status).toBe(200);
      const { html } = await (await send('GET', `/notes/${kept.id}`, cookies.alice)).json();
      expect(html).toContain('人事の検討');
      expect(html).not.toContain(secret);
      expect(html).toContain(open);
    }

    // 持ち主だけが書いたノートの複製では、これまでどおりリンクになる
    const own = await createPublished(alice.token(), {
      title: '自分だけで書いた',
      markdown: '[[人事の検討]]',
    });
    const ownCopy = await (await duplicate(cookies.alice, undefined, own)).json();
    expect((await publish(`/notes/${ownCopy.id}`, cookies.alice, '"0"')).status).toBe(200);
    const { html } = await (await send('GET', `/notes/${ownCopy.id}`, cookies.alice)).json();
    expect(html).toContain(secret);
  });

  it('まだ公開していない分も含む下書きの内容と、公開範囲・読める人を引き継ぎ、公開・版・共同編集者は引き継がない', async () => {
    const { send, duplicate, addReader, cookies, id } = await withNote();
    expect((await addReader(id, cookies.alice, 'carol')).status).toBe(200);
    expect((await send('PUT', `/notes/${id}/co-editors/bob`, cookies.alice, {})).status).toBe(200);
    const before = await (await send('GET', `/notes/${id}/draft`, cookies.alice)).json();
    const edited = await send(
      'PATCH',
      `/notes/${id}`,
      cookies.alice,
      { markdown: '決まったこと\n\n書き足した' },
      { 'if-match': `"${before.version}"` },
    );
    expect(edited.status).toBe(200);

    const res = await duplicate(cookies.alice, 'copy-1');
    expect(res.status).toBe(201);
    const copy = await res.json();
    expect(copy.id).not.toBe(id);
    expect(copy).toMatchObject({
      title: '第 1 回の議事録',
      markdown: '決まったこと\n\n書き足した',
      tags: ['議事録'],
      emoji: '📝',
      aiGenerated: true,
      visibility: 'restricted',
      readers: [{ handle: 'carol' }],
      coEditors: [],
      publishedRevision: null,
      version: 0,
    });
    const revisions = await (
      await send('GET', `/notes/${copy.id}/revisions`, cookies.alice)
    ).json();
    expect(revisions.revisions).toEqual([]);
    await expectProblem(
      await send('GET', `/notes/${copy.id}/draft`, cookies.bob),
      404,
      'NOT_FOUND',
    );
  });

  it('公開していない AI の編集があれば、複製した人が続きを書いても、公開の前に分かる', async () => {
    const { send, duplicate, cookies, alice, id } = await withNote();
    const copied = async () => (await duplicate(cookies.alice)).json();
    expect((await copied()).hasUnpublishedAgentEdits).toBe(false);
    const before = await (await send('GET', `/notes/${id}/draft`, cookies.alice)).json();
    const written = await send(
      'PATCH',
      `/notes/${id}`,
      alice.token(),
      { markdown: '決まったこと\n\nAI が書き足した' },
      { 'if-match': `"${before.version}"` },
    );
    expect(written.status).toBe(200);
    const copy = await copied();
    expect(copy.hasUnpublishedAgentEdits).toBe(true);
    const edited = await send(
      'PATCH',
      `/notes/${copy.id}`,
      cookies.alice,
      { title: '第 2 回の議事録' },
      { 'if-match': `"${copy.version}"` },
    );
    expect(await edited.json()).toMatchObject({ hasUnpublishedAgentEdits: true });
    // AI の版を引き継がないので、公開の確認から開く変更履歴では、複製した版で AI の編集と分かる
    const marks = async (of: string) => {
      const res = await send('GET', `/notes/${of}/revisions`, cookies.alice);
      const { revisions } = await res.json();
      return revisions.map((r: { authorType: string; copiedAgentEdits: boolean }) => [
        r.authorType,
        r.copiedAgentEdits,
      ]);
    };
    expect(await marks(copy.id)).toEqual([['human', true]]);
    expect((await marks(id))[0]).toEqual(['agent', false]);
  });

  it('同じ key の送り直しでは 1 つだけ作り、複製を書き換えたあとでもその複製を返す。key をほかに使えば 422', async () => {
    const { send, duplicate, cookies, id } = await withNote();
    const first = await (await duplicate(cookies.alice, 'copy-1')).json();
    await send(
      'PATCH',
      `/notes/${first.id}`,
      cookies.alice,
      { title: '第 2 回の議事録' },
      { 'if-match': '"0"' },
    );
    const again = await duplicate(cookies.alice, 'copy-1');
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({ id: first.id, title: '第 2 回の議事録' });

    await expectProblem(
      await duplicate(cookies.alice, 'copy-1', first.id),
      422,
      'IDEMPOTENCY_KEY_REUSED',
    );
    const other = await (await duplicate(cookies.alice, 'copy-2')).json();
    expect(other.id).not.toBe(first.id);
    const unkeyed = await (await duplicate(cookies.alice)).json();
    expect([id, first.id, other.id]).not.toContain(unkeyed.id);
  });

  it('持ち主の画面のログインだけができる。共同編集者は 403、読めない人とゴミ箱のノートは 404、トークンは 403', async () => {
    const { send, duplicate, cookies, alice, carol, id } = await withNote();
    await send('PUT', `/notes/${id}/co-editors/bob`, cookies.alice, {});
    await expectProblem(await duplicate(cookies.bob), 403, 'FORBIDDEN');
    await expectProblem(await duplicate(await carol.session()), 404, 'NOT_FOUND');
    expect((await duplicate(alice.token())).status).toBe(403);

    const copy = await (await duplicate(cookies.alice, 'copy-1')).json();
    const trashed = await send('DELETE', `/notes/${copy.id}`, cookies.alice, undefined, {
      'if-match': `"0:0:${copy.trashScope}"`,
    });
    expect(trashed.status).toBe(204);
    await expectProblem(await duplicate(cookies.alice, 'copy-1'), 409, 'NOTE_TRASHED');
    await expectProblem(await duplicate(cookies.alice, 'copy-3', copy.id), 404, 'NOT_FOUND');
  });
});

describe('共同編集者（PUT / DELETE /notes/{id}/co-editors/{handle}、POST /notes/{id}/takeover）', () => {
  /** alice の公開ノートと、共同編集者の bob、ほかの人の carol。cookie は画面のログイン */
  const withNote = async (visibility = 'public') => {
    const s = setup();
    const [alice, bob, carol] = [s.user('alice'), s.user('bob'), s.user('carol')];
    const cookies = { alice: await alice.session(), bob: await bob.session() };
    const id = await s.createPublished(alice.token(), {
      title: '手順',
      markdown: '本文',
      visibility,
    });
    const call = (
      method: string,
      path: string,
      auth: string,
      body?: unknown,
      version?: number | string,
    ) =>
      s.app.request(`/api/v1/notes/${id}${path}`, {
        method,
        headers: {
          ...credential(auth),
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
          ...(version === undefined ? {} : { 'if-match': `"${version}"` }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    const ok = async (res: Response) => {
      expect(res.status).toBe(200);
      return res.json();
    };
    const add = async (handle: string, auth = cookies.alice) =>
      call('PUT', `/co-editors/${handle}`, auth, {});
    return { ...s, alice, bob, carol, cookies, id, call, ok, add };
  };

  it('公開を確認した後に非公開にすると招待を断り、再公開後は同じ招待で下書きを読める', async () => {
    const { add, call, ok, putVisibility, id, cookies } = await withNote();
    expect(await ok(await call('GET', '/draft', cookies.alice))).toMatchObject({
      visibility: 'public',
      coEditors: [],
    });
    await ok(await putVisibility(id, cookies.alice, 'private'));
    await expectProblem(await add('bob'), 409, 'NOTE_PRIVATE');
    await expectProblem(await call('GET', '/draft', cookies.bob), 404, 'NOT_FOUND');
    expect(await ok(await call('GET', '/draft', cookies.alice))).toMatchObject({
      visibility: 'private',
      coEditors: [],
    });
    await ok(await putVisibility(id, cookies.alice, 'public'));
    await ok(await add('bob'));
    expect(await ok(await call('GET', '/draft', cookies.bob))).toMatchObject({
      visibility: 'public',
      markdown: '本文',
    });
  });

  it('足した人は GET /me/notes?state=co_editing で、持ち主の付いたノートを読む。自分のノートの一覧と件数には混ざらず、読んだ人の数とピン留めは見えない', async () => {
    const { id, ok, add, call, request, createNote, alice, bob, cookies } = await withNote();
    const own = await createNote(bob.token(), { title: 'bob のメモ' });
    await ok(await call('PUT', '/pin', cookies.alice, {}));
    await ok(await add('bob'));
    const listed = async (query: string, auth = cookies.bob) =>
      (await ok(await request(`/me/notes${query}`, auth))).notes;

    expect(await listed('', cookies.alice)).toMatchObject([{ id, coEditors: [bob.owner] }]);
    expect((await listed('?state=co_editing'))[0]).not.toHaveProperty('coEditors');
    expect(await listed('?state=co_editing')).toEqual([
      expect.objectContaining({ id, owner: alice.owner, readers: null, pinned: false }),
    ]);
    expect(await listed('')).toEqual([
      expect.objectContaining({ id: own, owner: null, readers: 0 }),
    ]);
    expect(await ok(await request('/me/notes/counts', cookies.bob))).toMatchObject({
      all: 1,
      co_editing: 1,
    });
    expect(await listed('?state=co_editing', cookies.alice)).toEqual([]);

    await ok(await call('DELETE', '/co-editors/bob', cookies.alice));
    expect(await listed('?state=co_editing')).toEqual([]);
  });

  it('足した人は、指定した人だけのノートでも、読めて下書きを書けて公開できる。扱いを変えられるのは持ち主だけ', async () => {
    const { call, ok, add, alice, bob, cookies } = await withNote('restricted');
    await expectProblem(await call('GET', '', cookies.bob), 404, 'NOT_FOUND');
    const added = await ok(await add('bob'));
    expect(added.coEditors).toEqual([bob.owner]);

    const note = await ok(await call('GET', '', cookies.bob));
    expect(note.permissions).toEqual({ edit: true, manage: false, like: true });
    expect(note.author.handle).toBe('alice');
    expect(JSON.stringify(note)).not.toContain('coEditor');
    const { version } = await ok(await call('GET', '/draft', cookies.bob));
    const written = await ok(await call('PATCH', '', cookies.bob, { markdown: '追記' }, version));
    expect(written.editing.editor).toEqual(bob.owner);
    const { publishedRevision } = written;
    await ok(
      await call(
        'POST',
        '/publish',
        cookies.bob,
        { visibility: 'restricted', publishedRevision },
        written.version,
      ),
    );
    expect((await ok(await call('GET', '?format=markdown', alice.token()))).markdown).toBe('追記');
    // 版の履歴には、版ごとに書いた人が出る
    const { revisions } = await ok(await call('GET', '/revisions', cookies.alice));
    expect(revisions.map((r: { author: unknown }) => r.author)).toEqual([bob.owner, alice.owner]);

    // 読まれた数は持ち主だけに見せる
    await ok(await call('GET', '/insights', cookies.alice));
    await expectProblem(await call('GET', '/insights', cookies.bob), 404, 'NOT_FOUND');

    await expectProblem(await add('carol', cookies.bob), 403, 'FORBIDDEN');
    await expectProblem(
      await call('DELETE', '', cookies.bob, undefined, `0:0:${'0'.repeat(64)}`),
      403,
      'FORBIDDEN',
    );
    await expectProblem(
      await call('PUT', '/visibility', cookies.bob, {
        visibility: 'public',
        publishedRevision: publishedRevision + 1,
      }),
      403,
      'FORBIDDEN',
    );

    await ok(await call('DELETE', '/co-editors/bob', cookies.alice));
    await expectProblem(await call('GET', '', cookies.bob), 404, 'NOT_FOUND');
    await expectProblem(await call('GET', '/draft', cookies.bob), 404, 'NOT_FOUND');
  });

  it.each([
    ['public', 403, 'FORBIDDEN'],
    ['restricted', 404, 'NOT_FOUND'],
  ] as const)(
    '%s の共同編集者から外れたら、それまで書いていた人の保存も拒む',
    async (visibility, status, code) => {
      const { call, ok, add, cookies } = await withNote(visibility);
      const added = await ok(await add('bob'));
      const { version } = await ok(
        await call('PATCH', '', cookies.bob, { markdown: '交代前' }, added.version),
      );
      await ok(await call('DELETE', '/co-editors/bob', cookies.alice));
      await expectProblem(
        await call('PATCH', '', cookies.bob, { markdown: '交代後' }, version),
        status,
        code,
      );
      expect(await ok(await call('GET', '/draft', cookies.alice))).toMatchObject({
        markdown: '交代前',
        version,
      });
    },
  );

  it('別の人に交代した後や、同じ時刻に同じ人へ戻った後には、確認したときの引き継ぎを断る', async () => {
    const { call, ok, add, cookies, carol } = await withNote();
    await ok(await add('bob'));
    const { version } = await ok(await add('carol'));
    const third = await carol.session();
    const take = (auth: string, generation: number) =>
      call('POST', '/takeover', auth, { sessionGeneration: generation });
    const first = await ok(await call('PATCH', '', cookies.bob, { markdown: '追記' }, version));
    const seen = first.editing.generation;
    const changed = await ok(await take(third, seen));
    const old = await take(cookies.alice, seen);
    expect(old.status).toBe(409);
    expect(await old.json()).toMatchObject({ code: 'CONFLICT', data: { current: changed } });
    const again = await ok(await take(cookies.bob, changed.editing.generation));
    expect(again.editing.startedAt).toBe(first.editing.startedAt);
    expect(again.version).toBe(first.version);
    const before = await ok(await call('GET', '/revisions', cookies.alice));
    await expectProblem(await take(cookies.alice, seen), 409, 'CONFLICT');
    expect(await ok(await call('GET', '/draft', cookies.alice))).toEqual({
      ...again,
      openSuggestions: 0,
    });
    expect(await ok(await call('GET', '/revisions', cookies.alice))).toEqual(before);
    const taken = await ok(await take(cookies.alice, again.editing.generation));
    expect(taken.markdown).toBe('追記');
    expect(await ok(await take(cookies.alice, again.editing.generation))).toEqual(taken);
    await expectProblem(await call('POST', '/takeover', cookies.alice, {}), 400, 'BAD_REQUEST');
  });

  it('編集中の人がいれば、ほかの人の書き込みは 409 NOTE_BEING_EDITED。引き継ぐと入れ替わり、書いた分は版に残る', async () => {
    const { call, ok, add, alice, bob, cookies, id, request } = await withNote();
    const { version } = await ok(await add('bob'));
    const byBob = await ok(await call('PATCH', '', cookies.bob, { markdown: 'bob の分' }, version));

    // 持ち主も、持ち主のトークンも書けない。いまの下書きと編集している人が分かる
    for (const auth of [cookies.alice, alice.token()]) {
      const refused = await call('PATCH', '', auth, { markdown: 'alice の分' }, byBob.version);
      const { data } = await refused.clone().json();
      expect(data.current).toMatchObject({ markdown: 'bob の分', editing: { editor: bob.owner } });
      await expectProblem(refused, 409, 'NOTE_BEING_EDITED');
      await expectProblem(
        await call('POST', '/revisions/1/restore', auth, {}, byBob.version),
        409,
        'NOTE_BEING_EDITED',
      );
    }
    await expectProblem(
      await call('POST', '/takeover', alice.token(), {
        sessionGeneration: byBob.editing.generation,
      }),
      403,
      'FORBIDDEN',
    );

    const taken = await ok(
      await call('POST', '/takeover', cookies.alice, {
        sessionGeneration: byBob.editing.generation,
      }),
    );
    expect(taken).toMatchObject({
      markdown: 'bob の分',
      version: byBob.version,
      editing: { editor: alice.owner, lastEditedAt: null },
    });
    const { revisions } = await ok(await request(`/notes/${id}/revisions`, cookies.alice));
    expect(revisions[0]).toMatchObject({ trigger: 'interrupted', authorType: 'human' });

    await expectProblem(
      await call('PATCH', '', cookies.bob, { markdown: 'bob の続き' }, byBob.version),
      409,
      'NOTE_BEING_EDITED',
    );
    await ok(await call('PATCH', '', cookies.alice, { markdown: 'alice の分' }, byBob.version));
  });

  it('非公開のノートには足せず、いない人は 404 USER_NOT_FOUND', async () => {
    const hidden = await withNote('private');
    await expectProblem(await hidden.add('bob'), 409, 'NOTE_PRIVATE');
    const { add } = await withNote();
    await expectProblem(await add('nobody'), 404, 'USER_NOT_FOUND');
  });
});
