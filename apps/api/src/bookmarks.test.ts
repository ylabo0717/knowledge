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
import { rollupViews, type TokenScope } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { seenTarget, trashDraft } from './testing.js';

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

/** 認証の値を要求のヘッダーにする。Cookie（セッション）ならそのまま、それ以外は Authorization（トークン） */
const credential = (auth: string): Record<string, string> =>
  auth.startsWith(`${SESSION_COOKIE}=`) ? { cookie: auth } : { authorization: auth };

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く */
function setup() {
  let now = new Date('2026-12-15T10:00:00+09:00');
  const users = new MemoryUserRepository();
  const siteSettings = new MemorySiteSettingsRepository(users);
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
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown) => ({
        html: `<p>${markdown}</p>`,
        links: [],
        headings: [],
        excerpt: markdown,
        linkContexts: new Map(),
        mentions: [],
      }),
    },
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  /** ユーザーを作る。token と session は、そのユーザーとしての認証の値を返す */
  const user = (handle: string, { role = 'member' }: { role?: 'member' | 'admin' } = {}) => {
    const id = users.insert({ handle, displayName: `${handle} さん`, role });
    const token = (scopes: TokenScope[] = ['notes:write']) => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId: id, scopes, expiresAt: null, revokedAt: null });
      return `Bearer ${secret}`;
    };
    const session = async () =>
      `${SESSION_COOKIE}=${await sessions.create({ userId: id, expiresAt: new Date(now.getTime() + 7 * 86_400_000) })}`;
    return { token, session };
  };

  const trash = (id: string, auth: string) => trashDraft(app, id, credential(auth));
  const send = (method: string, path: string, auth?: string, body?: unknown) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...(auth === undefined ? {} : credential(auth)),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** ノートを作って公開し、その ID を返す */
  const createPublished = async (
    auth: string,
    visibility: 'public' | 'private' | 'restricted' = 'public',
  ) => {
    const created = await send('POST', '/notes', auth, {
      title: '題',
      markdown: '本文',
      visibility,
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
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
    return id;
  };

  const bookmark = (id: string, auth: string) => send('PUT', `/notes/${id}/bookmark`, auth);
  const unbookmark = (id: string, auth: string) => send('DELETE', `/notes/${id}/bookmark`, auth);
  /** GET /notes/{id} の bookmarked */
  const bookmarkedOf = async (id: string, auth: string) => {
    const res = await send('GET', `/notes/${id}?format=none`, auth);
    expect(res.status).toBe(200);
    return ((await res.json()) as { bookmarked: boolean }).bookmarked;
  };
  /** GET /me/bookmarks の項目のノートの ID と、続きの cursor */
  const listOf = async (auth: string, query = '') => {
    const res = await send('GET', `/me/bookmarks${query}`, auth);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: { note: { id: string }; bookmarkedAt: string; compareFrom: number | null }[];
      nextCursor: string | null;
    };
    return { ids: body.items.map((i) => i.note.id), items: body.items, next: body.nextCursor };
  };
  /** GET /me/bookmarks/contains の noteIds */
  const containsOf = async (auth: string, noteIds: string[]) => {
    const query = noteIds.map((id) => `noteIds[]=${encodeURIComponent(id)}`).join('&');
    const res = await send('GET', `/me/bookmarks/contains?${query}`, auth);
    expect(res.status).toBe(200);
    return ((await res.json()) as { noteIds: string[] }).noteIds;
  };
  const tick = () => {
    now = new Date(now.getTime() + 1000);
  };
  /** ジョブ処理の閲覧の集計（insights.rollup）を 1 回動かす */
  const rollup = () => rollupViews({ views, siteSettings, clock });

  return {
    send,
    trash,
    user,
    createPublished,
    republish: async (id: string, auth: string, markdown: string) => {
      const path = `/notes/${id}`;
      const draft = (await (await send('GET', `${path}/draft`, auth)).json()) as {
        version: number;
      };
      const headers = {
        ...credential(auth),
        'content-type': 'application/json',
        'if-match': String(draft.version),
      };
      const saved = await app.request(`/api/v1${path}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify({ markdown }),
      });
      expect(saved.status).toBe(200);
      headers['if-match'] = String(((await saved.json()) as { version: number }).version);
      const published = await app.request(`/api/v1${path}/publish`, {
        method: 'POST',
        headers,
        body: await seenTarget(app, id, headers),
      });
      expect(published.status).toBe(200);
    },
    bookmark,
    unbookmark,
    bookmarkedOf,
    listOf,
    containsOf,
    tick,
    rollup,
  };
}

it('更新順の一覧は自分のブックマークと著者で絞ってからページを切る', async () => {
  const s = setup();
  const alice = s.user('alice').token();
  const bob = s.user('bob').token();
  const old = await s.createPublished(alice);
  s.tick();
  const recent = await s.createPublished(alice);
  s.tick();
  const unsaved = await s.createPublished(alice);
  await s.bookmark(unsaved, alice);
  const path = '/notes?scope=bookmarks&author=alice&limit=1';
  expect(await (await s.send('GET', path, bob)).json()).toMatchObject({
    notes: [],
    nextCursor: null,
  });
  await s.bookmark(recent, bob);
  s.tick();
  await s.bookmark(old, bob);
  await s.bookmark(await s.createPublished(bob), bob);
  const first = (await (await s.send('GET', path, bob)).json()) as { nextCursor: string };
  expect(first).toMatchObject({ notes: [{ id: recent }] });
  const next = await s.send('GET', `${path}&cursor=${encodeURIComponent(first.nextCursor)}`, bob);
  expect(await next.json()).toMatchObject({ notes: [{ id: old }], nextCursor: null });
});

describe('PUT / DELETE /notes/{id}/bookmark', () => {
  it('本のIDの形式を確かめ、存在しない本を指定してもノート単体だけを保存する', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const id = await s.createPublished(alice);
    const save = (bookId: string) => s.send('PUT', `/notes/${id}/bookmark`, alice, { bookId });
    expect((await save('unknown')).status).toBe(400);
    expect(await s.bookmarkedOf(id, alice)).toBe(false);
    expect(await (await save(crypto.randomUUID())).json()).toEqual({ bookmarked: true });
    const page = (await (await s.send('GET', '/me/bookmarks', alice)).json()) as {
      items: unknown[];
    };
    expect(page.items).toHaveLength(1);
    expect(page.items[0]).not.toHaveProperty('resumeBook');
    expect(page.items[0]).not.toHaveProperty('bookId');
  });
  it('ほかの人のノートも自分のノートもブックマークでき、何度送っても同じ。GET /notes/{id} の bookmarked に出る', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const id = await s.createPublished(alice);

    expect(await s.bookmarkedOf(id, bob)).toBe(false);
    for (let i = 0; i < 2; i++) {
      const res = await s.bookmark(id, bob);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ bookmarked: true });
    }
    expect(await s.bookmarkedOf(id, bob)).toBe(true);
    // 本人だけのもので、持ち主にはブックマークされたかを見せない
    expect(await s.bookmarkedOf(id, alice)).toBe(false);
    expect((await s.bookmark(id, alice)).status).toBe(200);

    for (let i = 0; i < 2; i++) {
      const res = await s.unbookmark(id, bob);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ bookmarked: false });
    }
    expect(await s.bookmarkedOf(id, bob)).toBe(false);
  });

  it('読めないノートは 404、読み取りだけのトークンは 403、認証なしは 401', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob');
    const hidden = await s.createPublished(alice, 'private');
    expect((await s.bookmark(hidden, bob.token())).status).toBe(404);
    expect((await s.bookmark('no-such-note', bob.token())).status).toBe(404);
    const id = await s.createPublished(alice);
    expect((await s.bookmark(id, bob.token(['notes:read']))).status).toBe(403);
    expect((await s.send('PUT', `/notes/${id}/bookmark`)).status).toBe(401);
  });

  it('自分用のチェックは本人のログインだけで読み書きし、ほかの人とノートには現れない。読めなくなったら 404', async () => {
    const s = setup();
    const alice = s.user('alice');
    const [token, bob, owner] = [
      alice.token(),
      await s.user('bob').session(),
      await alice.session(),
    ];
    const id = await s.createPublished(token);
    const path = `/notes/${id}/task-marks`;
    const keysOf = async (res: Response) => {
      expect(res.status).toBe(200);
      const { keys, revision } = (await res.json()) as { keys: string[]; revision: number };
      expect(revision).toBe(1);
      return keys;
    };
    const note = async () => (await s.send('GET', `/notes/${id}`, token)).text();
    const before = await note();
    expect(await keysOf(await s.send('GET', path, bob))).toEqual([]);
    expect(await keysOf(await s.send('PATCH', path, bob, { add: ['3:a#1', '3:b#1'] }))).toEqual([
      '3:a#1',
      '3:b#1',
    ]);
    for (let i = 0; i < 2; i++) {
      expect(await keysOf(await s.send('PATCH', path, bob, { remove: ['3:a#1'] }))).toEqual([
        '3:b#1',
      ]);
    }
    expect(await keysOf(await s.send('GET', path, bob))).toEqual(['3:b#1']);
    expect(await keysOf(await s.send('GET', path, owner))).toEqual([]);
    expect(await note()).toBe(before);
    expect((await s.send('PATCH', path, bob, { add: ['<b>'] })).status).toBe(400);
    expect((await s.send('GET', path, token)).status).toBe(403);
    expect((await s.send('GET', path)).status).toBe(401);
    const hidden = `/notes/${await s.createPublished(token, 'private')}/task-marks`;
    expect((await s.send('GET', hidden, bob)).status).toBe(404);
    expect((await s.send('PATCH', hidden, bob, { add: ['3:a#1'] })).status).toBe(404);
  });

  it('ブックマークしても、閲覧にもいいねにも数えない', async () => {
    const s = setup();
    const alice = s.user('alice');
    const aliceToken = alice.token(['notes:read']);
    const id = await s.createPublished(alice.token());
    const bob = s.user('bob');
    // 画面のセッションからも、トークンからも残す（トークンでの GET /notes/{id} は閲覧に数えるが、ブックマークは数えない）
    expect((await s.bookmark(id, await bob.session())).status).toBe(200);
    expect((await s.unbookmark(id, bob.token())).status).toBe(200);
    expect((await s.bookmark(id, bob.token())).status).toBe(200);
    await s.rollup();

    const res = await s.send('GET', '/me/insights', aliceToken);
    expect(res.status).toBe(200);
    const insights = (await res.json()) as {
      notes: { id: string; readers: number; aiReferences: number; likeCount: number }[];
    };
    expect(insights.notes).toEqual([
      expect.objectContaining({ id, readers: 0, aiReferences: 0, likeCount: 0 }),
    ]);
  });

  it('画面のログインのセッションからも付けられる', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token());
    const bob = await s.user('bob').session();
    expect((await s.bookmark(id, bob)).status).toBe(200);
    expect((await s.listOf(bob)).ids).toEqual([id]);
  });
});

describe('GET /me/bookmarks', () => {
  it('ブックマークした新しい順に、一覧と同じ見出しとブックマークした日時を返し、本人のものだけを返す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const [first, second] = [await s.createPublished(alice), await s.createPublished(alice)];
    await s.bookmark(first, bob);
    s.tick();
    await s.bookmark(second, bob);

    const list = await s.listOf(bob);
    expect(list.ids).toEqual([second, first]);
    expect(list.items[0]).toMatchObject({
      note: { id: second, title: '題', author: { handle: 'alice' } },
      excerpt: '本文',
      bookmarkedAt: '2026-12-15T01:00:01.000Z',
    });
    expect(list.next).toBeNull();
    expect((await s.listOf(alice)).ids).toEqual([]);
  });

  it('非公開にされたノートとゴミ箱のノートは除き、戻れば並ぶ', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const [a, b] = [await s.createPublished(alice), await s.createPublished(alice)];
    await s.bookmark(a, bob);
    await s.bookmark(b, bob);
    expect(
      (
        await s.send('PUT', `/notes/${b}/visibility`, alice, {
          visibility: 'restricted',
          publishedRevision: 1,
        })
      ).status,
    ).toBe(200);
    expect(
      (await s.send('PUT', `/notes/${b}/readers/bob`, alice, { publishedRevision: 1 })).status,
    ).toBe(200);

    expect(
      (
        await s.send('PUT', `/notes/${a}/visibility`, alice, {
          visibility: 'private',
          publishedRevision: 1,
        })
      ).status,
    ).toBe(200);
    expect((await s.trash(b, alice)).status).toBe(204);
    expect((await s.listOf(bob)).ids).toEqual([]);

    await s.send('PUT', `/notes/${a}/visibility`, alice, {
      visibility: 'public',
      publishedRevision: 1,
    });
    expect((await s.listOf(bob)).ids).toEqual([a]);
    expect((await s.send('GET', `/notes/${b}`, bob)).status).toBe(404);
    expect(await (await s.send('GET', '/trash', alice)).json()).toMatchObject({
      notes: [
        { id: b, visibility: 'restricted', readers: [{ handle: 'bob' }], publishedRevision: 1 },
      ],
    });
    expect(
      (await s.send('POST', `/notes/${b}/restore`, alice, { trashGeneration: 1 })).status,
    ).toBe(200);
    expect((await s.send('GET', `/notes/${b}`, bob)).status).toBe(200);
    expect((await s.listOf(bob)).ids).toContain(b);
  });

  it('limit 件ずつ、nextCursor で続きを読む。壊れた cursor は 400', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const id = await s.createPublished(alice);
      ids.push(id);
      await s.bookmark(id, bob);
      s.tick();
    }
    const first = await s.listOf(bob, '?limit=2');
    expect(first.ids).toEqual([ids[2], ids[1]]);
    const second = await s.listOf(bob, `?limit=2&cursor=${first.next}`);
    expect(second).toMatchObject({ ids: [ids[0]], next: null });
    expect((await s.send('GET', '/me/bookmarks?cursor=broken', bob)).status).toBe(400);
  });
});

describe('GET /me/bookmarks/contains', () => {
  it('送ったノートのうち、本人がブックマークしているものを送った順に返す。ほかの人のブックマークは返さない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob');
    const [a, b, c] = [
      await s.createPublished(alice),
      await s.createPublished(alice),
      await s.createPublished(alice),
    ];
    await s.bookmark(a, bob.token());
    await s.bookmark(c, bob.token());
    await s.bookmark(b, s.user('carol').token());

    // 読み取りだけのトークンでも読める
    const reader = bob.token(['notes:read']);
    expect(await s.containsOf(reader, [c, b, a, 'no-such-note'])).toEqual([c, a]);
    // 1 件だけでも配列として読む
    expect(await s.containsOf(reader, [a])).toEqual([a]);
    // ほかの人が残したかは、持ち主にもほかの人にも見せない
    expect(await s.containsOf(alice, [a, b, c])).toEqual([]);
  });

  it('非公開にされたノートはブックマークが残り、公開に戻すとまた返る', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const id = await s.createPublished(alice);
    await s.bookmark(id, bob);
    await s.send('PUT', `/notes/${id}/visibility`, alice, {
      visibility: 'private',
      publishedRevision: 1,
    });
    // 一覧（GET /me/bookmarks）からは除くが、ブックマークは消さない
    expect((await s.listOf(bob)).ids).toEqual([]);
    await s.send('PUT', `/notes/${id}/visibility`, alice, {
      visibility: 'public',
      publishedRevision: 1,
    });
    expect(await s.containsOf(bob, [id])).toEqual([id]);
    expect((await s.listOf(bob)).ids).toEqual([id]);
  });

  it('noteIds は 1〜100 件で、外れれば 400。認証なしは 401', async () => {
    const s = setup();
    const bob = s.user('bob').token(['notes:read']);
    expect((await s.send('GET', '/me/bookmarks/contains', bob)).status).toBe(400);
    const tooMany = Array.from({ length: 101 }, (_, i) => `noteIds[]=${i}`).join('&');
    expect((await s.send('GET', `/me/bookmarks/contains?${tooMany}`, bob)).status).toBe(400);
    const hundred = Array.from({ length: 100 }, (_, i) => `noteIds[]=${i}`).join('&');
    expect((await s.send('GET', `/me/bookmarks/contains?${hundred}`, bob)).status).toBe(200);
    expect((await s.send('GET', '/me/bookmarks/contains?noteIds[]=x')).status).toBe(401);
  });
});

it('同じ題の3件のうち改訂した1件だけを保存版と比較し、見直し中の再改訂を消さない', async () => {
  const s = setup();
  const alice = s.user('alice').token();
  const reader = s.user('bob');
  const bob = reader.token();
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const id = await s.createPublished(alice);
    ids.push(id);
    await s.bookmark(id, bob);
    s.tick();
  }
  const id = ids[0] as string;
  const saved = await s.listOf(bob);
  expect(saved.items[2]).toMatchObject({
    savedRevision: 1,
    reviewedRevision: null,
    currentRevision: 1,
    compareFrom: null,
  });
  const bookmarkedAt = saved.items[2]?.bookmarkedAt;
  const review = async (auth: string, revision: number) =>
    s.send('PUT', `/notes/${id}/bookmark/review`, auth, { revision, bookmarkedAt });
  await s.republish(id, alice, '第2版');
  await s.bookmark(id, bob);
  const updated = await s.listOf(bob, '?sort=updated');
  expect(updated.ids[0]).toBe(id);
  expect(updated.items.map((i) => i.compareFrom)).toEqual([1, null, null]);
  const first = await s.listOf(bob, '?sort=updated&limit=1');
  const rest = await s.listOf(bob, `?sort=updated&cursor=${encodeURIComponent(first.next ?? '')}`);
  expect([...first.ids, ...rest.ids]).toEqual(updated.ids);
  expect((await review(reader.token(['notes:read']), 2)).status).toBe(403);
  expect((await review(alice, 2)).status).toBe(404);
  expect(await (await review(bob, 2)).json()).toEqual({ reviewed: true });
  expect((await s.listOf(bob)).items[2]).toMatchObject({
    savedRevision: 1,
    reviewedRevision: 2,
    currentRevision: 2,
    compareFrom: null,
  });
  s.tick();
  await s.republish(id, alice, '第3版');
  expect(await (await review(bob, 2)).json()).toEqual({ reviewed: false });
  expect((await s.listOf(bob)).items[2]).toMatchObject({
    savedRevision: 1,
    reviewedRevision: 2,
    currentRevision: 3,
    compareFrom: 2,
  });
  await s.unbookmark(id, bob);
  await s.bookmark(id, bob);
  expect((await review(bob, 3)).status).toBe(404);
  const latest = await s.listOf(bob);
  expect(latest.items[0]).toMatchObject({ savedRevision: 3, reviewedRevision: null });
  expect(
    (
      await s.send('PUT', `/notes/${id}/visibility`, alice, {
        visibility: 'private',
        publishedRevision: 3,
      })
    ).status,
  ).toBe(200);
  expect(
    (
      await s.send('PUT', `/notes/${id}/bookmark/review`, bob, {
        bookmarkedAt: latest.items[0]?.bookmarkedAt,
        revision: 3,
      })
    ).status,
  ).toBe(404);
  expect((await s.listOf(bob, '?sort=updated')).ids).not.toContain(id);
});

it.each(['private', 'restricted'] as const)(
  '本人は %s のノートをどちらの並びでも保存時と比較できる',
  async (visibility) => {
    const s = setup();
    const owner = s.user('alice').token();
    const id = await s.createPublished(owner, visibility);
    await s.bookmark(id, owner);
    await s.republish(id, owner, '改訂後');
    for (const query of ['', '?sort=updated']) {
      const { items } = await s.listOf(owner, query);
      expect(items).toMatchObject([
        { note: { id, visibility }, savedRevision: 1, currentRevision: 2, compareFrom: 1 },
      ]);
    }
  },
);

it('保存順の続きで付け直すと、先頭に移り見直しの記録は残らない', async () => {
  const s = setup();
  const owner = s.user('alice').token();
  const id = await s.createPublished(owner);
  await s.bookmark(id, owner);
  s.tick();
  const recent = await s.createPublished(owner);
  await s.bookmark(recent, owner);
  const first = await s.listOf(owner, '?limit=1');
  expect(first.ids).toEqual([recent]);
  const query = `?cursor=${encodeURIComponent(first.next ?? '')}`;
  const second = await s.listOf(owner, query);
  expect(second.ids).toEqual([id]);
  await s.republish(id, owner, '改訂後');
  const result = await s.send('PUT', `/notes/${id}/bookmark/review`, owner, {
    bookmarkedAt: second.items[0]?.bookmarkedAt,
    revision: 2,
  });
  expect(await result.json()).toEqual({ reviewed: true });
  s.tick();
  await s.unbookmark(id, owner);
  await s.bookmark(id, owner);
  expect((await s.listOf(owner, query)).ids).toEqual([]);
  const next = await s.listOf(owner);
  expect(next.ids).toEqual([id, recent]);
  expect(next.items[0]).toMatchObject({
    savedRevision: 2,
    reviewedRevision: null,
    compareFrom: null,
  });
});
