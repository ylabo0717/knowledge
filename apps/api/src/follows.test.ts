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
import { addToFeed, type TokenScope } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { seenTarget } from './testing.js';

let now = new Date('2026-12-17T10:00:00+09:00');

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const follows = new MemoryFollowRepository(users);
  const notes = new MemoryNoteRepository(users);
  const feed = new MemoryFeedRepository();
  const suggestions = new MemorySuggestionRepository(users, notes);
  const app = createApp({
    notes,
    attachments: new MemoryAttachmentRepository(),
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    search: new MemorySearchIndex(users),
    outbox: new MemoryEventOutbox([]),
    jobs: { lastCompletedAt: async () => null },
    feed,
    linkCards: new MemoryLinkCardRepository(),
    likes: new MemoryLikeRepository(),
    bookmarks: new MemoryBookmarkRepository(),
    books: new MemoryBookRepository(users),
    manual: new MemoryManualRepository(),
    follows,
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
    sessions: new MemorySessionRepository(users),
    loginAttempts: new MemoryLoginAttemptRepository(),
    ids: uuidV7Ids,
    clock: { now: () => now },
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      render: async (markdown) => ({
        html: `<p>${markdown}</p>`,
        links: [],
        headings: [],
        excerpt: '',
        linkContexts: new Map(),
        mentions: [],
      }),
    },
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  /** ユーザーを作り、その人のトークン（Authorization の値）を返す */
  const user = (handle: string, { disabled = false }: { disabled?: boolean } = {}) => {
    const id = users.insert({ handle, displayName: `${handle} さん`, disabled });
    const token = (scopes: TokenScope[] = ['notes:write']) => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId: id, scopes, expiresAt: null, revokedAt: null });
      return `Bearer ${secret}`;
    };
    return { id, token };
  };

  const send = (method: string, path: string, auth?: string, body?: unknown, version?: number) =>
    app.request(`/api/v1${path}`, {
      method,
      headers: {
        ...(version === undefined ? {} : { 'if-match': String(version) }),
        ...(auth === undefined ? {} : { authorization: auth }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });

  /** ノートを作って公開し、その ID を返す。公開するたびに時計を 1 秒進め、公開の順に並ぶようにする */
  const createPublished = async (
    auth: string,
    note: {
      markdown?: string;
      tags?: string[];
      visibility?: 'public' | 'private';
      aiGenerated?: boolean;
    } = {},
  ) => {
    const created = await send('POST', '/notes', auth, {
      title: '題',
      markdown: '短いメモ',
      ...note,
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    now = new Date(now.getTime() + 1000);
    const res = await app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers: { authorization: auth, 'content-type': 'application/json', 'if-match': '0' },
      body: await seenTarget(app, id, {
        authorization: auth,
        'content-type': 'application/json',
        'if-match': '0',
      }),
    });
    expect(res.status).toBe(200);
    return id;
  };

  const followTag = (tag: string, auth: string, method: 'PUT' | 'DELETE' = 'PUT') =>
    send(method, `/tags/${encodeURIComponent(tag)}/follow`, auth);
  const muteTag = (tag: string, auth: string, method: 'PUT' | 'DELETE' = 'PUT') =>
    send(method, `/tags/${encodeURIComponent(tag)}/mute`, auth);
  const followUser = (handle: string, auth: string, method: 'PUT' | 'DELETE' = 'PUT') =>
    send(method, `/users/${encodeURIComponent(handle)}/follow`, auth);
  const muteUser = (handle: string, auth: string, method: 'PUT' | 'DELETE' = 'PUT') =>
    send(method, `/users/${encodeURIComponent(handle)}/mute`, auth);
  const muteNote = (id: string, auth: string, method: 'PUT' | 'DELETE' = 'PUT') =>
    send(method, `/notes/${encodeURIComponent(id)}/mute`, auth);
  /** 持ち主が公開範囲を変える */
  const setVisibility = async (id: string, auth: string, visibility: 'public' | 'private') => {
    const change = { visibility, publishedRevision: 1 };
    expect((await send('PUT', `/notes/${id}/visibility`, auth, change)).status).toBe(200);
  };
  /** GET /notes/{id} の muted */
  const mutedOf = async (id: string, auth: string) => {
    const res = await send('GET', `/notes/${id}?format=none`, auth);
    expect(res.status).toBe(200);
    return ((await res.json()) as { muted: boolean }).muted;
  };

  /** GET /me/follows */
  const followsOf = async (auth: string) => {
    const res = await send('GET', '/me/follows', auth);
    expect(res.status).toBe(200);
    return (await res.json()) as {
      tags: { name: string; followedAt: string }[];
      mutedTags: { name: string; mutedAt: string }[];
      authors: { handle: string; displayName: string; disabled: boolean; followedAt: string }[];
      mutedAuthors: { handle: string; displayName: string; disabled: boolean; mutedAt: string }[];
      mutedNotes: { id: string; title: string; author: { handle: string }; mutedAt: string }[];
    };
  };

  /** GET /me/follows/notes の項目（ノートの ID と掲載理由）と、続きの cursor */
  const followedNotesOf = async (auth: string, query = '') => {
    const res = await send('GET', `/me/follows/notes${query}`, auth);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      items: { note: { id: string }; reasons: { author: boolean; tags: string[] } }[];
      nextCursor: string | null;
    };
    return {
      items: body.items.map(({ note, reasons }) => ({ id: note.id, reasons })),
      next: body.nextCursor,
    };
  };

  /** 一覧（/notes・/feed）のノートの ID */
  const idsOf = async (path: string, auth: string) => {
    const res = await send('GET', path, auth);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      notes?: { id: string }[];
      items?: { note: { id: string } }[];
    };
    return body.notes?.map((n) => n.id) ?? body.items?.map((i) => i.note.id);
  };

  /** これまでの公開を、公開した順にフィードへ流す（ジョブ処理の配信の代わり） */
  const flowAll = async () => {
    for (const event of notes.events) {
      if (event.type === 'note.published') await addToFeed({ feed }, event);
    }
  };

  return {
    send,
    user,
    follows,
    flowAll,
    createPublished,
    followTag,
    muteTag,
    followUser,
    muteUser,
    muteNote,
    setVisibility,
    mutedOf,
    followsOf,
    followedNotesOf,
    idsOf,
  };
}

describe('PUT / DELETE /tags/{tag}/follow', () => {
  it('表記の違いを区別せずにタグをフォローし、何度送っても 1 つ。やめても何度送っても同じ', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    for (const tag of ['ＣＳＶ', 'csv']) {
      const res = await s.followTag(tag, alice);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ following: true });
    }
    expect(await s.followsOf(alice)).toEqual({
      tags: [{ name: 'CSV', followedAt: now.toISOString() }],
      mutedTags: [],
      authors: [],
      mutedAuthors: [],
      mutedNotes: [],
    });
    for (let i = 0; i < 2; i++) {
      const res = await s.followTag('csv', alice, 'DELETE');
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ following: false });
    }
    expect(await s.followsOf(alice)).toEqual({
      tags: [],
      mutedTags: [],
      authors: [],
      mutedAuthors: [],
      mutedNotes: [],
    });
  });

  it.each(['GitHub Copilot', 'C++', 'C#', '100%', 'CI/CD', 'なぜ?', '%2F'])(
    '空白や記号を含むタグ（%j）も、まだノートがなくてもフォローとミュートができ、送った表記で返る',
    async (tag) => {
      const s = setup();
      const alice = s.user('alice').token();
      const followed = async () => {
        const { tags, mutedTags } = await s.followsOf(alice);
        return [tags.map((t) => t.name), mutedTags.map((t) => t.name)];
      };
      expect((await s.followTag(tag, alice)).status).toBe(200);
      expect(await followed()).toEqual([[tag], []]);
      expect((await s.muteTag(tag, alice)).status).toBe(200);
      expect(await followed()).toEqual([[], [tag]]);
      expect((await s.muteTag(tag, alice, 'DELETE')).status).toBe(200);
      expect(await followed()).toEqual([[], []]);
    },
  );

  it('長すぎるタグと空のタグは 400', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    expect((await s.followTag('あ'.repeat(51), alice)).status).toBe(400);
    expect((await s.followTag('　', alice)).status).toBe(400);
  });

  it('タグの表記は、読めるノートでいちばん多いもので返し、読めないノートにだけある表記は見せない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    await s.followTag('llm', alice);
    await s.createPublished(bob, { tags: ['Llm'], visibility: 'private' });
    expect((await s.followsOf(alice)).tags).toMatchObject([{ name: 'llm' }]);
    await s.createPublished(bob, { tags: ['LLM'] });
    expect((await s.followsOf(alice)).tags).toMatchObject([{ name: 'LLM' }]);
  });

  it('読み取りだけのトークンは 403、認証なしは 401', async () => {
    const s = setup();
    const alice = s.user('alice');
    expect((await s.followTag('csv', alice.token(['notes:read']))).status).toBe(403);
    expect((await s.followTag('csv', alice.token(['notes:read']), 'DELETE')).status).toBe(403);
    expect((await s.send('PUT', '/tags/csv/follow')).status).toBe(401);
  });
});

describe('PUT / DELETE /tags/{tag}/mute', () => {
  it('表記の違いを区別せずにミュートし、フォローしていたタグなら入れ替えて送った表記にする。フォローすると、ミュートが外れる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    await s.followTag('csv', alice);
    const res = await s.muteTag('ＣＳＶ', alice);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ muted: true });
    expect(await s.followsOf(alice)).toEqual({
      tags: [],
      mutedTags: [{ name: 'CSV', mutedAt: now.toISOString() }],
      authors: [],
      mutedAuthors: [],
      mutedNotes: [],
    });
    await s.followTag('csv', alice);
    expect(await s.followsOf(alice)).toMatchObject({ tags: [{ name: 'csv' }], mutedTags: [] });
    // ミュートしていないタグのミュートをやめても、フォローは残る
    expect(await (await s.muteTag('csv', alice, 'DELETE')).json()).toEqual({ muted: false });
    expect(await s.followsOf(alice)).toMatchObject({ tags: [{ name: 'csv' }], mutedTags: [] });
  });

  it('ミュートしたタグの、ほかの人のノートを、フォロー中と muted=hide の一覧から除く。自分のノートと、指定しない一覧では残す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const long = '長い本文。'.repeat(40);
    const muted = await s.createPublished(bob, { tags: ['日報', 'csv'], markdown: long });
    const kept = await s.createPublished(bob, { tags: ['csv'], markdown: long });
    const own = await s.createPublished(alice, { tags: ['日報'], markdown: long });
    await s.flowAll();
    await s.followUser('bob', alice);
    await s.muteTag('日報', alice);

    expect((await s.followedNotesOf(alice)).items.map((i) => i.id)).toEqual([kept]);
    const ids = (path: string) => s.idsOf(path, alice);
    expect(await ids('/notes?muted=hide')).toEqual([own, kept]);
    expect(await ids('/feed?muted=hide')).toEqual([own, kept]);
    expect(await ids('/notes')).toEqual([own, kept, muted]);
    expect(await ids('/feed')).toEqual([own, kept, muted]);
    expect(await ids('/notes?tag=日報')).toEqual([own, muted]);
  });

  it('aiGenerated=hide は、AI 生成のノートを、自分のノートも含めて、どの一覧からも除く', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const markdown = '長い本文。'.repeat(40);
    const ai = await s.createPublished(bob, { markdown, aiGenerated: true });
    const kept = await s.createPublished(bob, { markdown });
    const ownAi = await s.createPublished(alice, { markdown, aiGenerated: true });
    await s.flowAll();
    await s.followUser('bob', alice);

    for (const path of ['/notes', '/feed']) {
      expect(await s.idsOf(path, alice)).toEqual([ownAi, kept, ai]);
      expect(await s.idsOf(`${path}?aiGenerated=hide`, alice)).toEqual([kept]);
    }
    expect((await s.followedNotesOf(alice)).items.map((i) => i.id)).toEqual([kept, ai]);
    const followed = await s.followedNotesOf(alice, '?aiGenerated=hide');
    expect(followed.items.map((i) => i.id)).toEqual([kept]);
    for (const path of ['/notes', '/feed', '/me/follows/notes']) {
      expect((await s.send('GET', `${path}?aiGenerated=only`, alice)).status).toBe(400);
    }
  });

  it('読み取りだけのトークンは 403、認証なしは 401', async () => {
    const s = setup();
    const reader = s.user('alice').token(['notes:read']);
    expect((await s.muteTag('csv', reader)).status).toBe(403);
    expect((await s.muteTag('csv', reader, 'DELETE')).status).toBe(403);
    expect((await s.send('PUT', '/tags/csv/mute')).status).toBe(401);
  });
});

describe('PUT / DELETE /users/{handle}/follow', () => {
  it('人をフォローし、やめられる。自分のフォローの一覧に、いまの名前で出る', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    s.user('bob');
    const res = await s.followUser('bob', alice);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ following: true });
    expect((await s.followsOf(alice)).authors).toMatchObject([
      { handle: 'bob', displayName: 'bob さん', disabled: false },
    ]);
    const off = await s.followUser('bob', alice, 'DELETE');
    expect(await off.json()).toEqual({ following: false });
    expect((await s.followsOf(alice)).authors).toEqual([]);
  });

  it('いない人は 404 USER_NOT_FOUND、自分と無効になった人は 422 CANNOT_FOLLOW。無効になった人のフォローはやめられる', async () => {
    const s = setup();
    const alice = s.user('alice');
    const carol = s.user('carol', { disabled: true });
    const notFound = await s.followUser('nobody', alice.token());
    expect(notFound.status).toBe(404);
    expect(await notFound.json()).toMatchObject({ code: 'USER_NOT_FOUND' });
    for (const handle of ['alice', 'carol']) {
      const res = await s.followUser(handle, alice.token());
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: 'CANNOT_FOLLOW' });
    }
    expect((await s.followsOf(alice.token())).authors).toEqual([]);

    // 無効になる前にフォローしていた人は、一覧に無効の印で出て、やめられる
    await s.follows.add(alice.id, { kind: 'author', authorId: carol.id }, now);
    expect((await s.followsOf(alice.token())).authors).toMatchObject([
      { handle: 'carol', disabled: true },
    ]);
    expect((await s.followUser('carol', alice.token(), 'DELETE')).status).toBe(200);
    expect((await s.followsOf(alice.token())).authors).toEqual([]);
  });

  it('読み取りだけのトークンは 403、認証なしは 401', async () => {
    const s = setup();
    const alice = s.user('alice');
    s.user('bob');
    expect((await s.followUser('bob', alice.token(['notes:read']))).status).toBe(403);
    expect((await s.send('PUT', '/users/bob/follow')).status).toBe(401);
  });
});

describe('PUT / DELETE /users/{handle}/mute', () => {
  it('人をミュートし、フォローしていた人なら入れ替える。フォローすると、ミュートが外れる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob');
    await s.followUser('bob', alice);
    for (let i = 0; i < 2; i++) {
      const res = await s.muteUser('bob', alice);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ muted: true });
    }
    expect(await s.followsOf(alice)).toEqual({
      tags: [],
      mutedTags: [],
      authors: [],
      mutedAuthors: [
        {
          id: bob.id,
          handle: 'bob',
          displayName: 'bob さん',
          disabled: false,
          mutedAt: now.toISOString(),
        },
      ],
      mutedNotes: [],
    });
    // ミュートされた人にも、ほかの人にも見えない
    expect((await s.followsOf(bob.token())).mutedAuthors).toEqual([]);
    await s.followUser('bob', alice);
    expect(await s.followsOf(alice)).toMatchObject({
      authors: [{ handle: 'bob' }],
      mutedAuthors: [],
      mutedNotes: [],
    });
    // ミュートしていない人のミュートをやめても、フォローは残る
    expect(await (await s.muteUser('bob', alice, 'DELETE')).json()).toEqual({ muted: false });
    expect((await s.followsOf(alice)).authors).toMatchObject([{ handle: 'bob' }]);
  });

  it('ミュートした人のノートを、フォローしているタグが付いていても、フォロー中と muted=hide の一覧から除く。人とタグで絞った一覧と、指定しない一覧では残す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const carol = s.user('carol').token();
    const note = { tags: ['csv'], markdown: '長い本文。'.repeat(40) };
    const muted = await s.createPublished(bob, note);
    const kept = await s.createPublished(carol, note);
    await s.flowAll();
    await s.followTag('csv', alice);
    await s.muteUser('bob', alice);

    expect((await s.followedNotesOf(alice)).items.map((i) => i.id)).toEqual([kept]);
    expect(await s.idsOf('/notes?muted=hide', alice)).toEqual([kept]);
    expect(await s.idsOf('/feed?muted=hide', alice)).toEqual([kept]);
    for (const path of ['/notes', '/feed', '/notes?tag=csv']) {
      expect(await s.idsOf(path, alice)).toEqual([kept, muted]);
    }
    expect(await s.idsOf('/notes?author=bob', alice)).toEqual([muted]);
  });

  it('いない人は 404 USER_NOT_FOUND、自分と無効になった人は 422 CANNOT_MUTE。無効になった人のミュートはやめられる', async () => {
    const s = setup();
    const alice = s.user('alice');
    const carol = s.user('carol', { disabled: true });
    for (const method of ['PUT', 'DELETE'] as const) {
      const res = await s.muteUser('nobody', alice.token(), method);
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'USER_NOT_FOUND' });
    }
    for (const handle of ['alice', 'carol']) {
      const res = await s.muteUser(handle, alice.token());
      expect(res.status).toBe(422);
      expect(await res.json()).toMatchObject({ code: 'CANNOT_MUTE' });
    }

    // 無効になる前にミュートしていた人は、一覧に無効の印で出て、やめられる
    await s.follows.add(alice.id, { kind: 'mutedAuthor', authorId: carol.id }, now);
    expect((await s.followsOf(alice.token())).mutedAuthors).toMatchObject([
      { handle: 'carol', disabled: true },
    ]);
    expect((await s.muteUser('carol', alice.token(), 'DELETE')).status).toBe(200);
    expect((await s.followsOf(alice.token())).mutedAuthors).toEqual([]);
  });

  it('読み取りだけのトークンは 403、認証なしは 401', async () => {
    const s = setup();
    const reader = s.user('alice').token(['notes:read']);
    s.user('bob');
    expect((await s.muteUser('bob', reader)).status).toBe(403);
    expect((await s.muteUser('bob', reader, 'DELETE')).status).toBe(403);
    expect((await s.send('PUT', '/users/bob/mute')).status).toBe(401);
  });
});

describe('PUT / DELETE /notes/{id}/mute', () => {
  it('ノートをミュートし、やめられる。何度送っても同じ。GET /notes/{id} と自分のミュートの一覧に出て、書いた人にもほかの人にも見えない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob');
    const id = await s.createPublished(bob.token());
    expect(await s.mutedOf(id, alice)).toBe(false);
    for (let i = 0; i < 2; i++) {
      const res = await s.muteNote(id, alice);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ muted: true });
    }
    expect(await s.mutedOf(id, alice)).toBe(true);
    expect(await s.followsOf(alice)).toEqual({
      tags: [],
      mutedTags: [],
      authors: [],
      mutedAuthors: [],
      mutedNotes: [
        {
          id,
          title: '題',
          author: { id: bob.id, handle: 'bob', displayName: 'bob さん', disabled: false },
          mutedAt: now.toISOString(),
        },
      ],
    });
    expect(await s.mutedOf(id, bob.token())).toBe(false);
    expect((await s.followsOf(bob.token())).mutedNotes).toEqual([]);
    for (let i = 0; i < 2; i++) {
      expect(await (await s.muteNote(id, alice, 'DELETE')).json()).toEqual({ muted: false });
    }
    expect(await s.mutedOf(id, alice)).toBe(false);
    expect((await s.followsOf(alice)).mutedNotes).toEqual([]);
  });

  it('ミュートしたノートだけを、書いた人とタグをフォローしていても、フォロー中と muted=hide の一覧から除く。検索のように探しに行く一覧と、指定しない一覧では残す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const note = { tags: ['csv'], markdown: '長い本文。'.repeat(40) };
    const muted = await s.createPublished(bob, note);
    const kept = await s.createPublished(bob, note);
    await s.flowAll();
    await s.followTag('csv', alice);
    await s.followUser('bob', alice);
    await s.muteNote(muted, alice);

    expect((await s.followedNotesOf(alice)).items.map((i) => i.id)).toEqual([kept]);
    for (const path of ['/notes?muted=hide', '/feed?muted=hide']) {
      expect(await s.idsOf(path, alice)).toEqual([kept]);
    }
    for (const path of ['/notes', '/feed', '/notes?tag=csv', '/notes?author=bob']) {
      expect(await s.idsOf(path, alice)).toEqual([kept, muted]);
    }
    await s.muteNote(muted, alice, 'DELETE');
    expect(await s.idsOf('/notes?muted=hide', alice)).toEqual([kept, muted]);
  });

  it('自分のノートは 422 CANNOT_MUTE。ないノートと読めないノートは、する・やめるのどちらも 404', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const own = await s.createPublished(alice);
    const refused = await s.muteNote(own, alice);
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({ code: 'CANNOT_MUTE' });
    expect((await s.muteNote(own, alice, 'DELETE')).status).toBe(200);
    const hidden = await s.createPublished(s.user('bob').token(), { visibility: 'private' });
    for (const id of [hidden, crypto.randomUUID(), 'x']) {
      for (const method of ['PUT', 'DELETE'] as const) {
        const res = await s.muteNote(id, alice, method);
        expect(res.status).toBe(404);
        expect(await res.json()).toMatchObject({ code: 'NOT_FOUND' });
      }
    }
    expect((await s.followsOf(alice)).mutedNotes).toEqual([]);
  });

  it('ミュートしたノートが非公開になると、題を明かさず自分のミュートの一覧から除き、公開に戻ると、ミュートしたまままた出す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const id = await s.createPublished(bob);
    await s.muteNote(id, alice);
    await s.setVisibility(id, bob, 'private');
    expect((await s.followsOf(alice)).mutedNotes).toEqual([]);
    await s.setVisibility(id, bob, 'public');
    expect((await s.followsOf(alice)).mutedNotes).toMatchObject([{ id }]);
    expect(await s.idsOf('/notes?muted=hide', alice)).toEqual([]);
  });

  it('読み取りだけのトークンは 403、認証なしは 401', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('bob').token());
    const reader = s.user('alice').token(['notes:read']);
    expect((await s.muteNote(id, reader)).status).toBe(403);
    expect((await s.muteNote(id, reader, 'DELETE')).status).toBe(403);
    expect((await s.send('PUT', `/notes/${id}/mute`)).status).toBe(401);
  });
});

describe('GET /me/follows', () => {
  it('自分のフォローだけを、フォローした新しい順に返し、ほかの人のフォローは返さない。no-store', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    s.user('dave');
    await s.followTag('csv', alice);
    now = new Date(now.getTime() + 1000);
    await s.followTag('mysql', alice);
    await s.followUser('dave', bob);
    const res = await s.send('GET', '/me/follows', alice);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(((await res.json()) as { tags: { name: string }[] }).tags.map((t) => t.name)).toEqual([
      'mysql',
      'csv',
    ]);
    expect(await s.followsOf(bob)).toMatchObject({ tags: [], authors: [{ handle: 'dave' }] });
    // 読み取りだけのトークンでも読める
    expect((await s.send('GET', '/me/follows', s.user('erin').token(['notes:read']))).status).toBe(
      200,
    );
    expect((await s.send('GET', '/me/follows')).status).toBe(401);
  });
});

describe('GET /me/follows/notes', () => {
  it('フォロー中の公開版は公開し直したときだけ進み、タグが下書きにしかないノートは載らない', async () => {
    const s = setup();
    const reader = s.user('alice').token();
    const writer = s.user('bob').token();
    await s.followUser('bob', reader);
    await s.followTag('csv', reader);
    const draft = await s.send('POST', '/notes', reader, {
      title: '未公開',
      markdown: '下書き',
      tags: ['csv'],
    });
    expect(draft.status).toBe(201);
    const own = (await draft.json()) as { id: string };
    const id = await s.createPublished(writer);
    // 下書きのタグはフォローの対象外。自分の一覧では公開版の番号がない。
    const all = await s.send('GET', '/notes?author=alice', reader);
    expect(await all.json()).toMatchObject({ notes: [{ id: own.id, publishedRevision: null }] });
    const check = async (publishedRevision: number) => {
      const res = await s.send('GET', '/me/follows/notes', reader);
      expect(res.status).toBe(200);
      expect(await res.json()).toMatchObject({ items: [{ note: { id }, publishedRevision }] });
    };
    await check(1);
    expect(
      (await s.send('PATCH', `/notes/${id}`, writer, { markdown: '提出期限を変更' }, 0)).status,
    ).toBe(200);
    await check(1);
    expect(
      (
        await s.send(
          'POST',
          `/notes/${id}/publish`,
          writer,
          { visibility: 'public', publishedRevision: 1 },
          1,
        )
      ).status,
    ).toBe(200);
    await check(2);
  });

  it('何もフォローしていなければ空。no-store', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    await s.createPublished(s.user('bob').token(), { tags: ['csv'] });
    const res = await s.send('GET', '/me/follows/notes', alice);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({ items: [], nextCursor: null });
  });

  it('フォローした人のノートとタグのノートを、短いメモも含めて公開の新しい順に 1 件ずつ、掲載理由を添えて返す', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const dave = s.user('dave').token();
    await s.followUser('bob', alice);
    await s.followTag('csv', alice);
    await s.followTag('mysql', alice);
    const byAuthor = await s.createPublished(bob, { markdown: '36 文字ほどの短い注意事項' });
    const byTag = await s.createPublished(dave, { tags: ['excel', 'CSV'] });
    const byBoth = await s.createPublished(bob, { tags: ['mysql', 'csv'] });
    await s.createPublished(dave, { tags: ['go'] });
    // 読めない他人の非公開ノートは、当たっても出さない
    await s.createPublished(bob, { tags: ['csv'], visibility: 'private' });

    expect((await s.followedNotesOf(alice)).items).toEqual([
      { id: byBoth, reasons: { author: true, tags: ['mysql', 'csv'] } },
      { id: byTag, reasons: { author: false, tags: ['CSV'] } },
      { id: byAuthor, reasons: { author: true, tags: [] } },
    ]);
  });

  it('やめたフォローと非公開にされたノートは出さない。フォローをやめた人のノートも、フォローしているタグで当たれば出す', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob').token();
    const carol = s.user('carol');
    const dave = s.user('dave').token();
    await s.followUser('bob', alice.token());
    await s.followTag('csv', alice.token());
    const bobs = await s.createPublished(bob);
    const hidden = await s.createPublished(dave, { tags: ['csv'] });
    const carols = await s.createPublished(carol.token());
    const carolsTagged = await s.createPublished(carol.token(), { tags: ['csv'] });
    await s.followUser('carol', alice.token());

    expect((await s.followedNotesOf(alice.token())).items.map((i) => i.id)).toEqual([
      carolsTagged,
      carols,
      hidden,
      bobs,
    ]);
    expect((await s.followUser('carol', alice.token(), 'DELETE')).status).toBe(200);
    expect((await s.followUser('bob', alice.token(), 'DELETE')).status).toBe(200);
    expect(
      (
        await s.send('PUT', `/notes/${hidden}/visibility`, dave, {
          visibility: 'private',
          publishedRevision: 1,
        })
      ).status,
    ).toBe(200);
    expect((await s.followedNotesOf(alice.token())).items).toEqual([
      { id: carolsTagged, reasons: { author: false, tags: ['csv'] } },
    ]);
  });

  it('limit 件ずつ返し、nextCursor から続きを読む。壊れた cursor は 400', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    await s.followUser('bob', alice);
    const ids = [
      await s.createPublished(bob),
      await s.createPublished(bob),
      await s.createPublished(bob),
    ];
    const first = await s.followedNotesOf(alice, '?limit=2');
    expect(first.items.map((i) => i.id)).toEqual([ids[2], ids[1]]);
    expect(first.next).not.toBeNull();
    const rest = await s.followedNotesOf(
      alice,
      `?limit=2&cursor=${encodeURIComponent(first.next ?? '')}`,
    );
    expect(rest).toEqual({
      items: [{ id: ids[0], reasons: { author: true, tags: [] } }],
      next: null,
    });
    expect((await s.send('GET', '/me/follows/notes?cursor=garbage', alice)).status).toBe(400);
  });
});
