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
import { noteSummary } from '@knowledge/contract';
import { rollupViews, type TokenScope } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { seenTarget, trashDraft } from './testing.js';

/** UTC ではまだ 28 日だが、日本時間では 29 日の 0 時 30 分 */
const now = new Date('2026-11-29T00:30:00+09:00');
const today = '2026-11-29';

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

/** 認証の値を要求のヘッダーにする。Cookie（セッション）ならそのまま、それ以外は Authorization（トークン） */
const credential = (auth: string): Record<string, string> =>
  auth.startsWith(`${SESSION_COOKIE}=`) ? { cookie: auth } : { authorization: auth };

interface Insights {
  rollupStartedAt: string | null;
  contributions: { day: string; count: number }[];
  contributionPeriod: { from: string; to: string };
  months: { month: string; readers: number; aiReferences: number }[];
  notes: {
    id: string;
    title: string;
    visibility: string;
    author: { id: string };
    readers: number;
    views: number;
    aiReferences: number;
    likeCount: number;
    backlinks: number;
  }[];
}

interface YearReview {
  year: number;
  period: { from: string; to: string };
  notes: { id: string }[];
  readers: number;
  aiReferences: number;
  likes: number;
  contributions: { day: string; count: number }[];
  topNotes: { id: string; readers: number }[];
  longRead: { id: string; readers: number } | null;
}

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは、テストから直接書く */
function setup() {
  /** 時計が指す時刻。at で動かす */
  let current = now;
  const users = new MemoryUserRepository();
  const siteSettings = new MemorySiteSettingsRepository(users);
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const views = new MemoryNoteViewRepository();
  const clock = { now: () => current };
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
    siteSettings,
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
    // [[ ]] で囲んだ語を resolve で解決したリンクとして取り出す（変換そのものは markdown のテストで確かめる）
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown, resolve) => {
        const refs = [
          ...new Set([...markdown.matchAll(/\[\[(.+?)\]\]/g)].map((m) => m[1] ?? '')),
        ].map((title) => ({ kind: 'title', title }) as const);
        return {
          html: `<p>${markdown}</p>`,
          links: refs.length === 0 ? [] : await resolve.links(refs),
          headings: [],
          excerpt: '',
          linkContexts: new Map(),
          mentions: [],
        };
      },
    },
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  const trash = (id: string, auth: string) => trashDraft(app, id, credential(auth));
  const send = (
    method: string,
    path: string,
    auth?: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...headers,
        ...(auth === undefined ? {} : credential(auth)),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** ユーザーを作り、その人のセッションの Cookie とトークンを返す */
  const user = async (handle: string, { role = 'member' }: { role?: 'member' | 'admin' } = {}) => {
    const id = users.insert({ handle, displayName: `${handle} さん`, role });
    const token = (scopes: TokenScope[] = ['notes:write']) => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId: id, scopes, expiresAt: null, revokedAt: null });
      return `Bearer ${secret}`;
    };
    const session = `${SESSION_COOKIE}=${await sessions.create({ userId: id, expiresAt: new Date(now.getTime() + 86_400_000) })}`;
    return { id, session, token };
  };

  /**
   * auth でノートを作り、publish なら公開して ID を返す。画面のセッションで作ると人の編集セッションが開き、
   * 公開すると人の版になる。トークンで作ると AI の版になる
   */
  const write = async (
    auth: string,
    {
      title = '題',
      markdown = '本文',
      visibility = 'public',
      tags = [] as string[],
      publish = true,
    } = {},
  ) => {
    const created = await send('POST', '/notes', auth, {
      title,
      markdown,
      visibility,
      tags,
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    if (publish) {
      const res = await app.request(`/api/v1/notes/${id}/publish`, {
        method: 'POST',
        headers: { ...credential(auth), 'content-type': 'application/json', 'if-match': '0' },
        body: await seenTarget(app, id, {
          ...credential(auth),
          'content-type': 'application/json',
          'if-match': '0',
        }),
      });
      expect(res.status).toBe(200);
    }
    return id;
  };

  /** 画面で読んだことを送る */
  const view = async (id: string, session: string) =>
    expect((await send('POST', `/notes/${id}/views`, session, {})).status).toBe(204);

  /** トークンでノートを取得する（AI 参照として記録される） */
  const fetchByToken = async (id: string, token: string) =>
    expect((await send('GET', `/notes/${id}?format=none`, token)).status).toBe(200);

  const like = async (id: string, auth: string) =>
    expect((await send('PUT', `/notes/${id}/like`, auth)).status).toBe(200);

  /** GET /me/insights を読む */
  const insights = async (auth: string) => {
    const res = await send('GET', '/me/insights', auth);
    expect(res.status).toBe(200);
    return (await res.json()) as Insights;
  };

  return {
    user,
    send,
    trash,
    write,
    view,
    fetchByToken,
    like,
    insights,
    /** GET /me/years/{year} を読む */
    review: async (auth: string, year: number) => {
      const res = await send('GET', `/me/years/${year}`, auth);
      expect(res.status).toBe(200);
      return (await res.json()) as YearReview;
    },
    /** 時計を time に合わせる。セッションの期限は now から数えるので、now より後にはしない */
    at: (time: string) => {
      current = new Date(time);
    },
    /** ジョブ処理の集計（insights.rollup）を 1 回動かす */
    rollup: () => rollupViews({ views, siteSettings, clock }),
  };
}

describe('GET /me/insights', () => {
  it('ログインしていなければ 401', async () => {
    const s = setup();
    const res = await s.send('GET', '/me/insights');
    expect(res.status).toBe(401);
    expect(res.headers.get('content-type')).toBe('application/problem+json');
    expect(await res.json()).toMatchObject({ status: 401, code: 'UNAUTHORIZED' });
  });

  it('3人目の閲覧後も次の集計までは2人と前回の時刻を返し、同じ人の再読を数えない', async () => {
    const s = setup();
    const owner = await s.user('alice');
    const id = await s.write(owner.session);
    const read = async (name: string) => {
      const who = await s.user(name);
      await s.view(id, who.session);
      return who;
    };
    s.at('2026-11-28T15:01:00Z');
    await read('bob');
    await read('carol');
    expect((await s.insights(owner.session)).rollupStartedAt).toBeNull();
    s.at('2026-11-28T15:10:00Z');
    await s.rollup();
    const before = await s.insights(owner.session);
    expect(before.notes[0]?.readers).toBe(2);
    expect(before.rollupStartedAt).toBe('2026-11-28T15:10:00.000Z');
    s.at('2026-11-28T15:15:00Z');
    const third = await read('dave');
    await s.view(id, third.session);
    const waiting = await s.insights(owner.session);
    expect(waiting.months.at(-1)?.readers).toBe(3);
    expect(waiting.notes[0]?.readers).toBe(2);
    expect(waiting.rollupStartedAt).toBe(before.rollupStartedAt);
    s.at('2026-11-28T15:20:00Z');
    await s.rollup();
    const after = await s.insights(owner.session);
    expect(after.notes[0]?.readers).toBe(3);
    expect(after.rollupStartedAt).toBe('2026-11-28T15:20:00.000Z');
  });

  it('本人のノートごとに、集計した読者数・AI 参照回数と、いいね・バックリンクの数を、一覧と同じ並びで返す', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const carol = await s.user('carol');
    const [bobToken, carolToken] = [bob.token(['notes:read']), carol.token(['notes:read'])];
    const read = await s.write(alice.session, { title: 'よく読まれる' });
    const quiet = await s.write(alice.session, { title: '静か', visibility: 'private' });
    const byAi = await s.write(alice.token(), { title: 'AI が書いた' });
    // bob のノートから alice のノートへ 2 つリンクする
    await s.write(bob.token(), { markdown: '[[よく読まれる]] と [[AI が書いた]]' });

    // read: 画面で bob が 2 回と carol が 1 回、トークンで bob。本人の閲覧は数えない
    await s.view(read, bob.session);
    await s.view(read, bob.session);
    await s.view(read, carol.session);
    await s.view(read, alice.session);
    await s.fetchByToken(read, bobToken);
    await s.fetchByToken(read, bobToken);
    // byAi: トークンで carol（REST と MCP は別の経路だが、ここでは REST だけ）
    await s.fetchByToken(byAi, carolToken);
    await s.like(read, bob.session);
    await s.like(read, carol.session);
    await s.like(byAi, bob.session);

    // 集計のジョブが動くまでは、読まれた数は 0
    const before = await s.insights(alice.session);
    expect(before.notes.find((n) => n.id === read)).toMatchObject({
      readers: 0,
      readersPending: true,
      likeCount: 2,
    });
    expect(before.notes.find((n) => n.id === quiet)).toMatchObject({
      readers: 0,
      readersPending: false,
    });

    await s.rollup();
    const { notes, months } = await s.insights(alice.session);
    expect(notes.find((n) => n.id === read)).toMatchObject({ readers: 2, readersPending: false });
    const listed = (await (await s.send('GET', '/notes?author=alice', alice.session)).json()) as {
      notes: { id: string }[];
    };
    expect(notes.map((n) => n.id)).toEqual(listed.notes.map((n) => n.id));
    const numbers = Object.fromEntries(
      notes.map(({ id, readers, views, aiReferences, likeCount, backlinks }) => [
        id,
        { readers, views, aiReferences, likeCount, backlinks },
      ]),
    );
    expect(numbers).toEqual({
      [read]: { readers: 2, views: 3, aiReferences: 1, likeCount: 2, backlinks: 1 },
      [quiet]: { readers: 0, views: 0, aiReferences: 0, likeCount: 0, backlinks: 0 },
      [byAi]: { readers: 0, views: 0, aiReferences: 1, likeCount: 1, backlinks: 1 },
    });
    // ノートの見出しは一覧と同じ形
    expect(notes.find((n) => n.id === quiet)).toMatchObject({
      title: '静か',
      visibility: 'private',
      author: { id: alice.id },
    });
    expect(months).toHaveLength(12);
    expect(months.at(0)?.month).toBe('2025-12');
    expect(months.at(-1)).toEqual({ month: '2026-11', readers: 2, aiReferences: 2 });
    expect(months.slice(0, -1).every((m) => m.readers === 0 && m.aiReferences === 0)).toBe(true);
  });

  it('ほかの人のノートの数字は含めない。管理者でも、返すのは本人の数字だけ', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const admin = await s.user('admin', { role: 'admin' });
    const own = await s.write(admin.session);
    const others = await s.write(alice.session);
    await s.view(others, admin.session);
    await s.fetchByToken(others, admin.token(['notes:read']));
    await s.like(others, admin.session);
    await s.rollup();

    const insights = await s.insights(admin.session);
    expect(insights.notes.map((n) => n.id)).toEqual([own]);
    expect(insights.notes[0]).toMatchObject({ readers: 0, aiReferences: 0, likeCount: 0 });
    expect(insights.months.every((m) => m.readers === 0 && m.aiReferences === 0)).toBe(true);
    expect(insights.contributions).toEqual([{ day: today, count: 1 }]);
    expect(insights.contributionPeriod.to).toBe(today);
    // alice の数字は alice にだけ出る
    expect((await s.insights(alice.session)).months.at(-1)).toEqual({
      month: '2026-11',
      readers: 1,
      aiReferences: 1,
    });
  });

  it('まだ公開していないノートとゴミ箱のノートは notes に含めない。ゴミ箱に移す前に読まれた数は、月の推移に残る', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const kept = await s.write(alice.session);
    await s.write(alice.session, { publish: false });
    const trashed = await s.write(alice.session);
    await s.view(trashed, bob.session);
    expect((await s.trash(trashed, alice.session)).status).toBe(204);
    await s.rollup();

    const insights = await s.insights(alice.session);
    expect(insights.notes.map((n) => n.id)).toEqual([kept]);
    expect(insights.months.at(-1)).toEqual({ month: '2026-11', readers: 1, aiReferences: 0 });
  });

  it('草は人として作った版を日本時間の日ごとに数え、AI の版は数えない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    // トークンで作って公開したノートは AI の版だけ
    await s.write(alice.token(), { markdown: 'AI の本文' });
    expect((await s.insights(alice.session)).contributions).toEqual([]);

    // 画面で書いて公開すると、編集セッションが人の版になる
    await s.write(alice.session);
    await s.write(alice.session, { visibility: 'private' });
    expect((await s.insights(alice.session)).contributions).toEqual([{ day: today, count: 2 }]);
  });

  it('草は人として書いたコメントも 1 回に数え、AI のコメントと削除したコメントは数えない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const id = await s.write(bob.token());
    const comment = async (auth: string) => {
      const res = await s.send('POST', `/notes/${id}/comments`, auth, { body: 'よかったです' });
      expect(res.status).toBe(201);
      return ((await res.json()) as { id: string }).id;
    };

    await comment(alice.session);
    await comment(alice.token());
    const removed = await comment(alice.session);
    expect(
      (
        await s.send('DELETE', `/comments/${removed}`, alice.session, undefined, {
          'if-match': '"0"',
        })
      ).status,
    ).toBe(204);
    expect((await s.insights(alice.session)).contributions).toEqual([{ day: today, count: 1 }]);
    // コメントは書いた人の草で、ノートの持ち主の草ではない
    expect((await s.insights(bob.session)).contributions).toEqual([]);
  });

  it('トークンでも読める（スコープ notes:read）。数字は画面のセッションと同じ', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const id = await s.write(alice.session);
    await s.view(id, bob.session);
    await s.rollup();

    expect(await s.insights(alice.token(['notes:read']))).toEqual(await s.insights(alice.session));
  });
});

describe('GET /me/years/{year}', () => {
  it('ログインしていなければ 401', async () => {
    expect((await setup().send('GET', '/me/years/2026')).status).toBe(401);
  });

  it('日本時間の年ごとに、書いたノート・読んだ人・AI 参照・受け取ったいいね・草と、よく読まれたノートを返す', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const carol = await s.user('carol');
    const bobToken = bob.token(['notes:read']);

    // 日本時間で 2025 年が終わる直前
    s.at('2025-12-31T23:59:59+09:00');
    const old = await s.write(alice.session, { title: '去年の手順' });
    await s.view(old, bob.session);
    await s.like(old, bob.session);
    await s.like(old, alice.session);

    // UTC ではまだ 2025 年だが、日本時間では 2026 年
    s.at('2026-01-01T00:00:00+09:00');
    const [fresh, secret, quiet] = [
      await s.write(alice.session, { title: '今年の手順' }),
      await s.write(alice.session, { title: '自分用', visibility: 'private' }),
      await s.write(alice.session, { title: 'まだ読まれていない' }),
    ];
    for (const id of [old, fresh]) await s.view(id, bob.session);
    await s.like(old, carol.session);
    s.at('2026-11-01T12:00:00+09:00');
    for (const id of [old, fresh]) await s.view(id, bob.session);
    await s.view(old, carol.session);
    await s.fetchByToken(fresh, bobToken);
    await s.fetchByToken(fresh, bobToken);
    await s.like(fresh, bob.session);
    await s.like(fresh, alice.session);

    s.at(now.toISOString());
    const res = await s.send('GET', '/me/years/2026', alice.session);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    const review = (await res.json()) as YearReview;
    const listed = (await (await s.send('GET', '/notes?author=alice', alice.session)).json()) as {
      notes: { id: string }[];
    };
    // ノートの見出しと並びは一覧と同じ
    const summaries = noteSummary.array().parse(listed.notes);
    const summaryOf = (id: string) => summaries.find((n) => n.id === id);
    const ofYear = new Set([fresh, secret, quiet]);
    expect(review).toEqual({
      inheritedCount: 0,
      year: 2026,
      period: { from: '2026-01-01', to: today },
      notes: summaries.filter((n) => ofYear.has(n.id)),
      // bob は 2 つのノートを 2 日ずつ読んだが 1 人。carol と合わせて 2 人
      readers: 2,
      aiReferences: 1,
      // 去年のノートに carol、今年のノートに bob。自分で付けた分は数えない
      likes: 2,
      contributions: [{ day: '2026-01-01', count: 3 }],
      topNotes: [
        { ...summaryOf(old), readers: 2 },
        { ...summaryOf(fresh), readers: 1 },
      ],
      longRead: { ...summaryOf(old), readers: 2 },
    });

    // 集計のジョブを動かしていなくても、閲覧はすぐに数に入る
    expect(await s.review(alice.session, 2025)).toEqual({
      inheritedCount: 0,
      year: 2025,
      period: { from: '2025-01-01', to: '2025-12-31' },
      notes: [summaryOf(old)],
      readers: 1,
      aiReferences: 0,
      likes: 1,
      contributions: [{ day: '2025-12-31', count: 1 }],
      topNotes: [{ ...summaryOf(old), readers: 1 }],
      longRead: null,
    });
  });

  it('返すのは本人の数字だけで、管理者でも同じ。まだ公開していないノートとゴミ箱のノートは数えない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const admin = await s.user('admin', { role: 'admin' });
    const kept = await s.write(alice.session);
    await s.write(alice.session, { publish: false });
    const trashed = await s.write(alice.session);
    for (const id of [kept, trashed]) {
      await s.view(id, admin.session);
      await s.like(id, bob.session);
    }
    expect((await s.trash(trashed, alice.session)).status).toBe(204);

    const own = await s.review(alice.session, 2026);
    expect(own.notes.map((n) => n.id)).toEqual([kept]);
    expect(own).toMatchObject({ readers: 1, likes: 1 });
    expect(await s.review(admin.session, 2026)).toEqual({
      inheritedCount: 0,
      year: 2026,
      period: { from: '2026-01-01', to: today },
      notes: [],
      readers: 0,
      aiReferences: 0,
      likes: 0,
      contributions: [],
      topNotes: [],
      longRead: null,
    });
  });

  it('トークンでも読める（スコープ notes:read）。中身は画面のセッションと同じ', async () => {
    const s = setup();
    const alice = await s.user('alice');
    await s.write(alice.session);
    expect(await s.review(alice.token(['notes:read']), 2026)).toEqual(
      await s.review(alice.session, 2026),
    );
  });

  it('日本時間でまだ来ていない年は 404。西暦の 2000 から 9999 までの整数でないものは 400', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const read = (year: string) => s.send('GET', `/me/years/${year}`, alice.session);
    expect((await read('2027')).status).toBe(404);
    // UTC では 2025 年でも、日本時間では 2026 年
    s.at('2026-01-01T00:00:00+09:00');
    expect((await read('2026')).status).toBe(200);
    s.at('2025-12-31T23:59:59+09:00');
    expect((await read('2026')).status).toBe(404);
    for (const year of ['1999', '10000', '-2026', '2026.5', 'abc']) {
      expect((await read(year)).status, year).toBe(400);
    }
  });
});

describe('GET /notes/{id}/insights', () => {
  const read = (s: ReturnType<typeof setup>, id: string, auth?: string) =>
    s.send('GET', `/notes/${id}/insights`, auth);

  it('持ち主に、読んだ人の数・今日の数・読まれた回数・AI 参照回数・いいね・バックリンクの数を返す', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const carol = await s.user('carol');
    const id = await s.write(alice.session, { title: '手順' });
    await s.write(bob.token(), { markdown: '[[手順]]' });
    await s.view(id, bob.session);
    await s.view(id, bob.session);
    await s.view(id, carol.session);
    await s.view(id, alice.session);
    await s.fetchByToken(id, bob.token(['notes:read']));
    await s.like(id, bob.session);
    await s.rollup();

    const res = await read(s, id, alice.session);
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({
      readers: 2,
      readersToday: 2,
      views: 3,
      aiReferences: 1,
      likeCount: 1,
      backlinks: 1,
    });
  });

  it('まだ読まれていないノートは 0。まだ公開していないノートも持ち主なら 0 で返す', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const none = {
      readers: 0,
      readersToday: 0,
      views: 0,
      aiReferences: 0,
      likeCount: 0,
      backlinks: 0,
    };
    for (const publish of [true, false]) {
      const id = await s.write(alice.session, { publish });
      expect(await (await read(s, id, alice.session)).json()).toEqual(none);
    }
  });

  it('数は書いた本人だけに見せる。読める人と管理者にも 404、ログインしていなければ 401', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const admin = await s.user('admin', { role: 'admin' });
    const id = await s.write(alice.session);
    expect((await read(s, id, bob.session)).status).toBe(404);
    expect((await read(s, id, admin.session)).status).toBe(404);
    expect((await read(s, id)).status).toBe(401);
    expect((await s.trash(id, alice.session)).status).toBe(204);
    expect((await read(s, id, alice.session)).status).toBe(404);
  });
});

describe('GET /me/notes の readers と views', () => {
  it('ノートごとに読んだ人の数と読まれた回数を添える。読まれていないノートとまだ公開していないノートは 0', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const read = await s.write(alice.session);
    const quiet = await s.write(alice.session);
    const memo = await s.write(alice.session, { publish: false });
    await s.view(read, bob.session);
    await s.view(read, bob.session);
    await s.rollup();

    const res = await s.send('GET', '/me/notes', alice.session);
    const { notes } = (await res.json()) as {
      notes: { id: string; readers: number; views: number }[];
    };
    expect(new Map(notes.map((n) => [n.id, [n.readers, n.views]]))).toEqual(
      new Map([
        [read, [1, 2]],
        [quiet, [0, 0]],
        [memo, [0, 0]],
      ]),
    );
  });

  it('共同編集者の一覧では、読まれていても人数と回数を返さない', async () => {
    const s = setup();
    const alice = await s.user('alice');
    const bob = await s.user('bob');
    const carol = await s.user('carol');
    const id = await s.write(alice.session);
    const added = await s.send('PUT', `/notes/${id}/co-editors/bob`, alice.session, {});
    expect(added.status).toBe(200);
    await s.view(id, carol.session);
    await s.rollup();

    const res = await s.send('GET', '/me/notes?state=co_editing', bob.session);
    expect(await res.json()).toMatchObject({ notes: [{ id, readers: null, views: null }] });
  });
});
