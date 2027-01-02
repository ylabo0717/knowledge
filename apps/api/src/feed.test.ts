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
import { FEED_RULES, noteSummary } from '@knowledge/contract';
import {
  defaultRevisionSettings,
  deliverEvents,
  type TokenScope,
  type UserRole,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { seenTarget } from './testing.js';

const now = new Date('2026-11-26T10:00:00+09:00');

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

interface Item {
  note: { id: string; title: string };
  kind: 'new' | 'update';
  revision: number;
  publishedRevision: number;
  excerpt: string | null;
  authorType: 'human' | 'agent';
  firstPost: boolean;
  at: string;
  seq: number;
}

interface Page {
  items: Item[];
  nextCursor: string | null;
}

/** 認証の値を要求のヘッダーにする。Cookie（セッション）ならそのまま、それ以外は Authorization（トークン） */
const credential = (auth: string): Record<string, string> =>
  auth.startsWith(`${SESSION_COOKIE}=`) ? { cookie: auth } : { authorization: auth };

/**
 * メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く。
 * フィードの項目はジョブ処理がアウトボックスのイベントを配って作るので、テストでは deliver で同じ配信を動かす
 */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const notes = new MemoryNoteRepository(users);
  const search = new MemorySearchIndex(users);
  const attachments = new MemoryAttachmentRepository();
  const feed = new MemoryFeedRepository();
  const likes = new MemoryLikeRepository();
  const bookmarks = new MemoryBookmarkRepository();
  const books = new MemoryBookRepository(users);
  const follows = new MemoryFollowRepository(users);
  const comments = new MemoryCommentRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes);
  const reviews = new MemoryReviewRepository(users, notes, suggestions);
  const peerReviews = new MemoryPeerReviewRepository(users, notes, suggestions);
  const views = new MemoryNoteViewRepository();
  const outbox = new MemoryEventOutbox(notes.events);
  /** いまの時刻。setNow で進める */
  let current = now;
  const app = createApp({
    notes,
    attachments,
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search,
    outbox,
    jobs: { lastCompletedAt: async () => null },
    feed,
    linkCards: new MemoryLinkCardRepository(),
    likes,
    bookmarks,
    books,
    manual: new MemoryManualRepository(),
    follows,
    comments,
    suggestions,
    reviews,
    peerReviews,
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
    clock: { now: () => current },
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown) => ({
        html: `<p>${markdown}</p>`,
        links: [],
        headings: [],
        // 書き出しは本文の先頭の 5 文字とする（作り方は packages/markdown で確かめる）
        excerpt: markdown.slice(0, 5),
        linkContexts: new Map(),
        mentions: [],
      }),
    },
    // 秘密情報の検知は notes.test.ts で確かめる
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });
  /** now から minutes 分あとにする */
  const setNow = (minutes: number) => {
    current = new Date(now.getTime() + minutes * 60_000);
  };

  /** ジョブ処理の配信と同じく、たまったイベントを配ってフィードの項目を作る */
  const deliver = () =>
    deliverEvents({
      outbox,
      notes,
      attachments,
      search,
      // 意味検索の埋め込みの予約は、この API の応答に使わない（埋め込みはジョブ処理が作る）
      semantic: { reserve: async () => {} },
      feed,
      likes,
      bookmarks,
      follows,
      comments,
      suggestions,
      reviews,
      peerReviews,
      views,
      // 外のサイトのリンクのカードの予約は、この API の応答に使わない（ページはジョブ処理が読む）
      linkCards: { replaceNote: async () => {} },
      webOrigin: 'https://knowledge.example.com',
      notifications: new MemoryNotificationRepository(),
      users,
      ids: uuidV7Ids,
      clock: { now: () => current },
    });

  /** ユーザーを作る。token と session は、そのユーザーとしての認証の値を返す */
  const user = (handle: string, { role = 'member' }: { role?: UserRole } = {}) => {
    const id = users.insert({ handle, displayName: `${handle} さん`, role });
    const token = (scopes: TokenScope[] = ['notes:write']) => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId: id, scopes, expiresAt: null, revokedAt: null });
      return `Bearer ${secret}`;
    };
    /** 画面からログインした人。セッションを保存し、Cookie ヘッダーの値を返す */
    const session = async () =>
      `${SESSION_COOKIE}=${await sessions.create({ userId: id, expiresAt: new Date(now.getTime() + 7 * 86_400_000) })}`;
    return { token, session };
  };

  /** body を渡すと JSON の POST、渡さなければ GET */
  const request = (path: string, auth?: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...(auth === undefined ? {} : credential(auth)),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** If-Match を付けた PATCH */
  const patch = (id: string, auth: string, ifMatch: string, body: unknown) =>
    app.request(`/api/v1/notes/${id}`, {
      method: 'PATCH',
      headers: { ...credential(auth), 'content-type': 'application/json', 'if-match': ifMatch },
      body: JSON.stringify(body),
    });

  /** If-Match を付けた「公開する」。200 であること */
  const publish = async (id: string, auth: string, ifMatch: string) => {
    const res = await app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers: { ...credential(auth), 'content-type': 'application/json', 'if-match': ifMatch },
      body: await seenTarget(app, id, {
        ...credential(auth),
        'content-type': 'application/json',
        'if-match': ifMatch,
      }),
    });
    expect(res.status).toBe(200);
  };

  /** ノートを作って公開し、その ID を返す */
  const createPublished = async (auth: string, body: object) => {
    const res = await request('/notes', auth, body);
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    await publish(id, auth, '0');
    return id;
  };

  /** 番号 version の下書きの本文を書き換えて公開する */
  const republish = async (id: string, auth: string, version: number, markdown: string) => {
    expect((await patch(id, auth, `${version}`, { markdown })).status).toBe(200);
    await publish(id, auth, `${version + 1}`);
  };

  /** 公開範囲を変える。publishedRevision は、いま公開中の版の番号 */
  const setVisibility = async (
    id: string,
    auth: string,
    visibility: 'public' | 'private',
    publishedRevision: number,
  ) => {
    const res = await app.request(`/api/v1/notes/${id}/visibility`, {
      method: 'PUT',
      headers: { ...credential(auth), 'content-type': 'application/json' },
      body: JSON.stringify({ visibility, publishedRevision }),
    });
    expect(res.status).toBe(200);
  };

  const feedFor = async (auth: string, query: Record<string, string> = {}) => {
    const res = await request(`/feed?${new URLSearchParams(query)}`, auth);
    expect(res.status).toBe(200);
    return (await res.json()) as Page;
  };

  return {
    user,
    request,
    patch,
    publish,
    createPublished,
    republish,
    setVisibility,
    feedFor,
    deliver,
    setNow,
  };
}

/** 項目を、ノートの ID・種類・書いた人の種類・日時だけにする */
const summarize = (page: Page) =>
  page.items.map((i) => ({ id: i.note.id, kind: i.kind, authorType: i.authorType, at: i.at }));

const minutesLater = (minutes: number) => new Date(now.getTime() + minutes * 60_000).toISOString();

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ type: 'about:blank', status, code });
};

describe('GET /feed', () => {
  it('API の説明と画面の案内に出す流す決まり（契約の FEED_RULES）は、中核が流すかを決めるしきい値と同じ', () => {
    expect(FEED_RULES).toEqual({
      newNoteMinChars: defaultRevisionSettings.newNoteMinChars,
      updateMinAddedChars: defaultRevisionSettings.updateMinAddedChars,
      updateMinPercent: defaultRevisionSettings.updateMinRatio * 100,
      cooldownHours: defaultRevisionSettings.feedCooldownMs / 3_600_000,
    });
  });

  it('初めての公開で本文が 100 文字以上のノートを、一覧と同じ見出し・新規・公開した日時で返す。100 文字に足りなければ流さない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const long = await s.createPublished(alice, { title: '長い', markdown: 'あ'.repeat(100) });
    await s.createPublished(alice, { title: '短い', markdown: 'い'.repeat(99) });
    // 配るまではフィードに出ない
    expect(await s.feedFor(alice)).toEqual({ items: [], nextCursor: null });

    await s.deliver();
    const listed = (await (await s.request('/notes', alice)).json()) as {
      notes: { id: string }[];
    };
    expect(await s.feedFor(alice)).toEqual({
      items: [
        {
          note: noteSummary.parse(listed.notes.find((n) => n.id === long)),
          kind: 'new',
          revision: 1,
          publishedRevision: 1,
          excerpt: 'あああああ',
          authorType: 'agent',
          firstPost: true,
          at: now.toISOString(),
          seq: expect.any(Number),
        },
      ],
      nextCursor: null,
    });
  });

  it('その人が初めてほかの人に見せたノートの項目だけに、はじめての投稿の印（firstPost）を付ける。あとで何を公開しても変わらない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const long = 'あ'.repeat(100);
    // 非公開で公開しても、ほかの人には見えないので数えない
    await s.createPublished(alice, { title: '非公開', markdown: long, visibility: 'private' });
    const first = await s.createPublished(alice, { title: '初めて', markdown: long });
    await s.createPublished(alice, { title: '2 つ目', markdown: long });
    // 短くてフィードに流れない公開も、ほかの人に見せたノートに数える
    await s.createPublished(bob, { title: '短い', markdown: '短い' });
    await s.createPublished(bob, { title: 'bob の 2 つ目', markdown: long });
    await s.deliver();
    const { items } = await s.feedFor(alice);
    expect(items).toHaveLength(4);
    expect(items.filter((i) => i.firstPost).map((i) => i.note.id)).toEqual([first]);
  });

  it('届いた新しい順に返し、項目ごとに届いた順の番号（seq）を付ける。公開した時刻が前でもあとから届いた項目が先で、時刻の同じ項目も別の番号', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    s.setNow(5);
    const first = await s.createPublished(alice, { markdown: 'あ'.repeat(100) });
    await s.deliver();
    // 先に届いた項目より前の時刻の公開が、あとから届く（公開の処理が重なった・配信が遅れた）
    s.setNow(0);
    const late = await s.createPublished(alice, { markdown: 'い'.repeat(100) });
    const sameTime = await s.createPublished(alice, { markdown: 'う'.repeat(100) });
    await s.deliver();

    const { items } = await s.feedFor(alice);
    expect(items.map((i) => ({ id: i.note.id, at: i.at }))).toEqual([
      { id: sameTime, at: now.toISOString() },
      { id: late, at: now.toISOString() },
      { id: first, at: minutesLater(5) },
    ]);
    const seqs = items.map((i) => i.seq);
    expect(seqs).toEqual(seqs.toSorted((x, y) => y - x));
    expect(new Set(seqs).size).toBe(3);
  });

  it('同じノートが何度か流れたら、項目ごとに公開した版の番号を返し、書き出しはいまも公開中の版の項目にだけ添える', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const id = await s.createPublished(alice, { markdown: 'あ'.repeat(100) });
    s.setNow(25 * 60);
    expect(
      (await s.patch(id, alice, '0', { markdown: `いいいいい${'あ'.repeat(300)}` })).status,
    ).toBe(200);
    await s.publish(id, alice, '1');
    await s.deliver();

    const items = (await s.feedFor(alice)).items.map(
      ({ kind, revision, publishedRevision, excerpt }) => ({
        kind,
        revision,
        publishedRevision,
        excerpt,
      }),
    );
    expect(items).toEqual([
      { kind: 'update', revision: 2, publishedRevision: 2, excerpt: 'いいいいい' },
      // 前の版の項目には、いまの版の書き出しも前の版の書き出しも添えない
      { kind: 'new', revision: 1, publishedRevision: 2, excerpt: null },
    ]);
  });

  it('書き足しは、前に公開した版から 200 文字以上か 20% 以上で流し、同じノートは 24 時間に 1 回まで', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    let body = 'あ'.repeat(1000);
    const id = await s.createPublished(alice, { markdown: body });
    /** minutes 分あとに、本文に added を書き足して公開し直す。バージョン番号は書き足すたびに 1 つ上がる */
    let version = 0;
    const append = async (minutes: number, added: string) => {
      s.setNow(minutes);
      body = `${body}\n${added}`;
      expect((await s.patch(id, alice, String(version), { markdown: body })).status).toBe(200);
      version++;
      await s.publish(id, alice, String(version));
    };
    // 新規として流してから 24 時間以内は、大きく書き足しても流さない
    await append(60, 'い'.repeat(300));
    // 24 時間たっても、199 文字（前に公開した 1300 文字の 20% 未満）の書き足しは流さない
    await append(25 * 60, 'う'.repeat(199));
    await append(26 * 60, 'え'.repeat(200));
    // 書き足しとして流してから 24 時間以内も流さない
    await append(27 * 60, 'お'.repeat(600));
    await s.deliver();

    expect(summarize(await s.feedFor(alice))).toEqual([
      { id, kind: 'update', authorType: 'agent', at: minutesLater(26 * 60) },
      { id, kind: 'new', authorType: 'agent', at: now.toISOString() },
    ]);
  });

  it('画面で人が書いて公開した版は human、トークンで AI が書いた版は agent', async () => {
    const s = setup();
    const alice = s.user('alice');
    const human = await s.createPublished(await alice.session(), { markdown: 'あ'.repeat(100) });
    s.setNow(1);
    const agent = await s.createPublished(alice.token(), { markdown: 'い'.repeat(100) });
    await s.deliver();

    expect(summarize(await s.feedFor(alice.token()))).toEqual([
      { id: agent, kind: 'new', authorType: 'agent', at: minutesLater(1) },
      { id: human, kind: 'new', authorType: 'human', at: now.toISOString() },
    ]);
  });

  it('非公開のまま公開し直したノートを公開ノートにすると、ほかの人には、見せた版の項目だけを返す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const body = 'あ'.repeat(100);
    const id = await s.createPublished(alice, { markdown: body, visibility: 'private' });
    s.setNow(1);
    // 少しだけ直した版は、それだけでは流れない
    await s.republish(id, alice, 0, `${body}い`);
    await s.deliver();
    const seenBy = async (auth: string) =>
      (await s.feedFor(auth)).items.map(({ kind, revision, at }) => ({ kind, revision, at }));
    const first = { kind: 'new', revision: 1, at: minutesLater(0) };
    expect(await seenBy(alice)).toEqual([first]);

    s.setNow(2);
    await s.setVisibility(id, alice, 'public', 2);
    await s.deliver();
    const shared = { kind: 'new', revision: 2, at: minutesLater(2) };
    expect(await seenBy(bob)).toEqual([shared]);
    expect(await seenBy(alice)).toEqual([shared, first]);
  });

  it('非公開で流した版を公開ノートにすると、その項目を新しいノートとして流し直し、24 時間は更新を流さない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const body = 'あ'.repeat(100);
    const id = await s.createPublished(alice, { markdown: body, visibility: 'private' });
    const day = 24 * 60;
    s.setNow(2 * day);
    const longer = `${body}\n${'い'.repeat(300)}`;
    await s.republish(id, alice, 0, longer);
    await s.deliver();
    // 自分には、非公開の間の更新として出ている
    expect((await s.feedFor(alice)).items[0]).toMatchObject({ kind: 'update', revision: 2 });
    const other = await s.createPublished(bob, { markdown: body });

    s.setNow(4 * day);
    await s.setVisibility(id, alice, 'public', 2);
    await s.deliver();
    const seen = async () =>
      (await s.feedFor(bob)).items.map((i) => ({
        id: i.note.id,
        kind: i.kind,
        revision: i.revision,
        at: i.at,
      }));
    const items = [
      { id, kind: 'new', revision: 2, at: minutesLater(4 * day) },
      { id: other, kind: 'new', revision: 1, at: minutesLater(2 * day) },
    ];
    expect(await seen()).toEqual(items);

    s.setNow(4 * day + 1);
    const longest = `${longer}\n${'う'.repeat(500)}`;
    await s.republish(id, alice, 1, longest);
    await s.deliver();
    expect(await seen()).toEqual(items);
  });

  it('非公開で流した版を、流し直さずに公開ノートにしたら、前の項目はほかの人に返さない。流し直すときも、届くまでは返さない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const day = 24 * 60;
    const body = 'あ'.repeat(100);
    const long = `${body}\n${'い'.repeat(300)}`;
    const revisionsOf = async (auth: string, id: string) =>
      (await s.feedFor(auth)).items.filter((i) => i.note.id === id).map((i) => i.revision);

    // 版 1 を見せたあと、見せずに版 2 で減らし、版 3 で元に戻す。版 3 は版 2 と比べると大きな更新で、見せた版 1 とは同じ
    const same = await s.createPublished(alice, { markdown: long });
    const changed = await s.createPublished(alice, { markdown: body });
    await s.setVisibility(same, alice, 'private', 1);
    await s.setVisibility(changed, alice, 'private', 1);
    await s.republish(same, alice, 0, body);
    s.setNow(2 * day);
    await s.republish(same, alice, 1, long);
    await s.republish(changed, alice, 0, long);
    await s.deliver();
    expect(await revisionsOf(alice, same)).toEqual([3, 1]);
    expect(await revisionsOf(alice, changed)).toEqual([2, 1]);

    s.setNow(2 * day + 60);
    await s.setVisibility(same, alice, 'public', 3);
    await s.setVisibility(changed, alice, 'public', 2);
    expect(await revisionsOf(bob, changed)).toEqual([1]);
    await s.deliver();
    expect(await revisionsOf(bob, same)).toEqual([1]);
    expect(await revisionsOf(bob, changed)).toEqual([2, 1]);

    // 流し直さずに公開ノートにしても、更新の間隔は、最後に流したときから数え続ける
    s.setNow(3 * day - 1);
    await s.republish(same, alice, 2, `${long}\n${'う'.repeat(500)}`);
    await s.deliver();
    expect(await revisionsOf(bob, same)).toEqual([1]);
    s.setNow(3 * day);
    await s.republish(same, alice, 3, `${long}\n${'え'.repeat(900)}`);
    await s.deliver();
    expect(await revisionsOf(bob, same)).toEqual([5, 1]);
  });

  it('公開ノートと自分の非公開ノートだけを返し、他人の非公開ノートは管理者のトークンでも返さない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const admin = s.user('admin', { role: 'admin' }).token(['notes:read']);
    const body = 'あ'.repeat(100);
    const alicePublic = await s.createPublished(alice, { markdown: body });
    s.setNow(1);
    const alicePrivate = await s.createPublished(alice, { markdown: body, visibility: 'private' });
    s.setNow(2);
    const bobPrivate = await s.createPublished(bob, { markdown: body, visibility: 'private' });
    await s.deliver();

    const ids = async (auth: string) => (await s.feedFor(auth)).items.map((i) => i.note.id);
    expect(await ids(alice)).toEqual([alicePrivate, alicePublic]);
    expect(await ids(bob)).toEqual([bobPrivate, alicePublic]);
    expect(await ids(admin)).toEqual([alicePublic]);
  });

  it('limit 件ずつ返し、nextCursor を cursor に付けると続きを返す。形の正しくない cursor は 400', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      s.setNow(i);
      ids.push(await s.createPublished(alice, { markdown: 'あ'.repeat(100) }));
    }
    await s.deliver();

    const first = await s.feedFor(alice, { limit: '2' });
    expect(first.items.map((i) => i.note.id)).toEqual([ids[2], ids[1]]);
    expect(first.nextCursor).not.toBeNull();
    const rest = await s.feedFor(alice, { limit: '2', cursor: first.nextCursor ?? '' });
    expect(rest).toMatchObject({ items: [{ note: { id: ids[0] } }], nextCursor: null });

    await expectProblem(await s.request('/feed?cursor=not-a-cursor', alice), 400, 'BAD_REQUEST');
  });

  it('トークンがなければ 401、スコープのないトークンは 403。notes:read で読める', async () => {
    const s = setup();
    const alice = s.user('alice');
    const res = await s.request('/feed');
    expect(res.headers.get('www-authenticate')).toBe('Bearer');
    await expectProblem(res, 401, 'UNAUTHORIZED');
    await expectProblem(await s.request('/feed', alice.token([])), 403, 'FORBIDDEN');
    expect((await s.request('/feed', alice.token(['notes:read']))).status).toBe(200);
  });
});
