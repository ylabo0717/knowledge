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
import type { MarkdownRenderer, TokenScope } from '@knowledge/core';
import { describe, expect, it, vi } from 'vitest';
import { createApp } from './app.js';
import { seenTarget, trashDraft } from './testing.js';

const start = new Date('2026-11-28T10:00:00+09:00');

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

/** 認証の値を要求のヘッダーにする。Cookie（セッション）ならそのまま、それ以外は Authorization（トークン） */
const credential = (auth: string): Record<string, string> =>
  auth.startsWith(`${SESSION_COOKIE}=`) ? { cookie: auth } : { authorization: auth };

interface Comment {
  id: string;
  deleted: false;
  parentId: string | null;
  author: { id: string; handle: string; displayName: string; disabled: boolean };
  authorType: 'human' | 'agent';
  body: string;
  html: string;
  quote: { exact: string; prefix: string; suffix: string; revision: number } | null;
  createdAt: string;
  version: number;
  editedAt: string | null;
  likes: { count: number; liked: boolean };
  permissions: { edit: boolean };
}

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは、テストから直接書く */
function setup(stepMs = 60_000) {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const comments = new MemoryCommentRepository(users);
  // 本文を <p> で囲んで HTML とし、<p> の id を idPrefix にする。[[題]] は resolve で決めたリンク先の ID（なければ「なし」）に、
  // @ユーザー名 はいる人なら「@{ユーザーの ID}」にする。
  // 「TOO_COMPLEX」を含む本文は、時間の上限までに変換しきれなかったとする（変換そのものは markdown のテストで確かめる）
  const markdown: MarkdownRenderer = {
    textBlocks: async () => ({ blocks: [], shown: [] }),
    render: async (source, resolve, options) => {
      if (source.includes('TOO_COMPLEX')) return null;
      const titles = [...source.matchAll(/\[\[(.+?)\]\]/g)].map((m) => m[1] ?? '');
      const links =
        titles.length === 0
          ? []
          : await resolve.links(titles.map((title) => ({ kind: 'title', title })));
      let html = source;
      for (const link of links) {
        if (link.kind === 'title')
          html = html.replace(`[[${link.title}]]`, link.targetId ?? 'なし');
      }
      const handles = [...source.matchAll(/@([a-z]+)/g)].map((m) => m[1] ?? '');
      const called = handles.length === 0 ? [] : await resolve.mentions(handles);
      for (const { userId, handle } of called) html = html.replace(`@${handle}`, `@${userId}`);
      html = `<p id="${options?.idPrefix ?? ''}">${html}</p>`;
      const mentions = called.map(({ userId }) => ({ userId, sentence: source }));
      return { html, links, headings: [], excerpt: '', linkContexts: new Map(), mentions };
    },
  };
  /** 呼ぶたびに 1 分進む時計。書いた順と作成日時の順をそろえる */
  let current = start;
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
    comments,
    suggestions,
    reviews: new MemoryReviewRepository(users, { forSuggestion: () => null }, suggestions),
    peerReviews: new MemoryPeerReviewRepository(
      users,
      new MemoryNoteRepository(users),
      suggestions,
    ),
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
    sessions,
    loginAttempts: new MemoryLoginAttemptRepository(),
    ids: uuidV7Ids,
    clock: {
      now: () => {
        current = new Date(current.getTime() + stepMs);
        return current;
      },
    },
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown,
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
      `${SESSION_COOKIE}=${await sessions.create({ userId: id, expiresAt: new Date(start.getTime() + 7 * 86_400_000) })}`;
    return {
      token,
      session,
      summary: { id, handle, displayName: `${handle} さん`, disabled: false },
    };
  };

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

  /** ノートの下書き（バージョン番号は version）を、いまの公開範囲で公開する */
  const publish = async (id: string, auth: string, version: number) => {
    const headers = {
      ...credential(auth),
      'content-type': 'application/json',
      'if-match': String(version),
    };
    const res = await app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers,
      body: await seenTarget(app, id, headers),
    });
    expect(res.status).toBe(200);
  };

  /** ノートを作って公開し、その ID を返す */
  const createPublished = async (auth: string, visibility: 'public' | 'private' = 'public') => {
    const created = await send('POST', '/notes', auth, {
      title: '題',
      markdown: '本文',
      visibility,
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    await publish(id, auth, 0);
    return id;
  };

  const post = (noteId: string, auth: string, body: unknown) =>
    send('POST', `/notes/${noteId}/comments`, auth, body);

  /** Idempotency-Key を付けた投稿 */
  const postWithKey = (noteId: string, auth: string, key: string, body: unknown) =>
    send('POST', `/notes/${noteId}/comments`, auth, body, { 'idempotency-key': key });

  /** コメントを書き、書いたコメントを返す */
  const comment = async (
    noteId: string,
    auth: string,
    body = 'よかったです',
    parentId?: string,
  ) => {
    const res = await post(noteId, auth, { body, ...(parentId === undefined ? {} : { parentId }) });
    expect(res.status).toBe(201);
    return (await res.json()) as Comment;
  };

  /** auth から見た、ノートのコメントの一覧 */
  const list = async (noteId: string, auth: string) => {
    const res = await send('GET', `/notes/${noteId}/comments`, auth);
    expect(res.status).toBe(200);
    return ((await res.json()) as { comments: unknown[] }).comments;
  };

  /** ノートがコメントを受け付けるかを変える */
  const accept = async (noteId: string, auth: string, acceptsComments: boolean) => {
    const res = await send('PUT', `/notes/${noteId}/accepts-comments`, auth, { acceptsComments });
    expect(res.status).toBe(200);
  };

  /** over には、書き直しのもと（baseVersion）など、本文のほかに送る値を渡す */
  const edit = (id: string, auth: string, body: string, over: Record<string, unknown> = {}) =>
    send('PATCH', `/comments/${id}`, auth, { body, baseVersion: 0, ...over });
  const remove = (id: string, auth: string, version = 0) =>
    send('DELETE', `/comments/${id}`, auth, undefined, { 'if-match': `"${version}"` });

  return {
    user,
    send,
    trash,
    publish,
    createPublished,
    post,
    postWithKey,
    comment,
    list,
    accept,
    edit,
    remove,
    markdown,
    /** コメントの保存 */
    comments,
    /** ノートを完全に消したあとに、ジョブ処理がコメントを消すのと同じこと */
    purgeComments: (noteId: string) => comments.removeAll(noteId),
    /** 通知のもとになる、コメントを書いたイベントの列 */
    events: comments.events,
  };
}

const expectProblem = async (res: Response, status: number, code: string) => {
  expect(res.status).toBe(status);
  expect(res.headers.get('content-type')).toBe('application/problem+json');
  expect(await res.json()).toMatchObject({ status, code });
};

/** 読む人から見たコメント。自分のものだけ編集できる */
const seenBy = (c: Comment, viewerId: string): Comment => ({
  ...c,
  permissions: { edit: c.author.id === viewerId },
});

it.each(['コメントを編集', '返信を編集', '削除して投稿', '投稿', '削除'])(
  '公開先の確認後に%sすると、確認し直すまで指定外の人にノートもコメントも見えない',
  async (action) => {
    const s = setup();
    const owner = s.user('alice').token();
    const reader = s.user('bob').token();
    const other = s.user('carol').token();
    const id = await s.createPublished(owner, 'private');
    const note = `/notes/${id}`;
    const change = (body: unknown) => s.send('PUT', `${note}/visibility`, owner, body);
    expect(
      (await change({ visibility: 'restricted', readers: ['bob'], publishedRevision: 1 })).status,
    ).toBe(200);
    const top = await s.comment(id, reader);
    const reply = await s.comment(id, reader, '返信', top.id);
    const check = async () => {
      const res = await s.send('GET', `${note}/comments`, owner);
      const { commentVersion } = (await res.json()) as { commentVersion: string };
      return { visibility: 'public', publishedRevision: 1, expectedCommentVersion: commentVersion };
    };
    const confirmed = await check();
    if (action === 'コメントを編集' || action === '返信を編集') {
      expect(
        (await s.edit(action === '返信を編集' ? reply.id : top.id, reader, '書き換え')).status,
      ).toBe(200);
    } else {
      if (action !== '投稿') expect((await s.remove(reply.id, reader)).status).toBe(204);
      if (action !== '削除') await s.comment(id, reader, '返信', top.id);
    }
    await expectProblem(await change(confirmed), 409, 'COMMENTS_CHANGED');
    await expectProblem(await s.send('GET', note, other), 404, 'NOT_FOUND');
    await expectProblem(await s.send('GET', `${note}/comments`, other), 404, 'NOT_FOUND');
    expect((await change(await check())).status).toBe(200);
    expect((await s.send('GET', note, other)).status).toBe(200);
    expect(await s.list(id, other)).toEqual(await s.list(id, owner));
  },
);

describe('コメントの一覧のページ送り', () => {
  interface Page {
    comments: { id: string; replies: { id: string }[] }[];
    nextCursor: string | null;
    commentCount: number;
    commentVersion: string | null;
  }
  const read = async (s: ReturnType<typeof setup>, id: string, auth: string, query: string) => {
    const res = await s.send('GET', `/notes/${id}/comments${query}`, auth);
    expect(res.status).toBe(200);
    return (await res.json()) as Page;
  };
  const shape = ({ comments }: Page) => comments.map((c) => [c.id, ...c.replies.map((r) => r.id)]);

  it('返信も数えて limit 件ずつ返す。返信の途中から続くページは、返信先をもう一度入れる。件数はどのページでも全体の数', async () => {
    const s = setup();
    const auth = s.user('alice').token();
    const id = await s.createPublished(auth);
    const a = await s.comment(id, auth);
    const b = await s.comment(id, auth);
    const a1 = await s.comment(id, auth, '返信', a.id);
    const a2 = await s.comment(id, auth, '返信', a.id);
    const first = await read(s, id, auth, '?limit=2');
    expect(shape(first)).toEqual([[a.id, a1.id]]);
    expect(first).toMatchObject({ commentCount: 4, commentVersion: expect.any(String) });
    // 前のページの最後のコメントを消しても、続きを読める
    await s.remove(a1.id, auth);
    const second = await read(s, id, auth, `?limit=2&cursor=${first.nextCursor}`);
    expect(shape(second)).toEqual([[a.id, a2.id], [b.id]]);
    expect(second).toMatchObject({ nextCursor: null, commentCount: 3, commentVersion: null });
  });

  it('長いコメントが多ければ、limit 件より少なく返して続きに回す', async () => {
    const s = setup();
    const auth = s.user('alice').token();
    const id = await s.createPublished(auth);
    // このテストの HTML は本文とほぼ同じ長さなので、1 件で約 1.8 MB
    const ids = [];
    for (let i = 0; i < 3; i++)
      ids.push((await s.comment(id, auth, 'a'.repeat(900 * 1024) + i)).id);
    const first = await read(s, id, auth, '');
    expect(shape(first)).toEqual([[ids[0]], [ids[1]]]);
    const second = await read(s, id, auth, `?cursor=${first.nextCursor}`);
    expect(shape(second)).toEqual([[ids[2]]]);
    expect(second.nextCursor).toBeNull();
  });

  it('ほかのノートの cursor と、形の正しくない cursor は 400', async () => {
    const s = setup();
    const auth = s.user('alice').token();
    const [id, other] = [await s.createPublished(auth), await s.createPublished(auth)];
    for (const note of [id, id, other, other]) await s.comment(note, auth);
    const { nextCursor } = await read(s, other, auth, '?limit=1');
    for (const cursor of [nextCursor, 'x']) {
      const res = await s.send('GET', `/notes/${id}/comments?cursor=${cursor}`, auth);
      await expectProblem(res, 400, 'BAD_REQUEST');
    }
  });

  it('件数を数える直前に付いたコメントは件数に入るが、照合の値には入らず、公開範囲を変えられない', async () => {
    const s = setup();
    const auth = s.user('alice').token();
    const id = await s.createPublished(auth, 'private');
    const listPlaces = s.comments.listPlaces.bind(s.comments);
    vi.spyOn(s.comments, 'listPlaces').mockImplementationOnce(async (noteId) => {
      await s.comment(id, auth);
      return listPlaces(noteId);
    });
    const { commentCount, commentVersion } = await read(s, id, auth, '');
    expect(commentCount).toBe(1);
    const change = { visibility: 'public', publishedRevision: 1 };
    const res = await s.send('PUT', `/notes/${id}/visibility`, auth, {
      ...change,
      expectedCommentVersion: commentVersion,
    });
    await expectProblem(res, 409, 'COMMENTS_CHANGED');
  });
});

describe('GET / POST /notes/{id}/comments', () => {
  it('書くと 201 で書いたコメントを返し、一覧は古い順で、返信は返信先の replies に入る。持ち主も書ける', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const carol = s.user('carol');
    const id = await s.createPublished(alice.token());

    const res = await s.post(id, await bob.session(), { body: '  よかったです\n次も読みたい  ' });
    expect(res.status).toBe(201);
    const top = (await res.json()) as Comment;
    expect(top).toEqual({
      id: expect.any(String),
      deleted: false,
      parentId: null,
      author: bob.summary,
      authorType: 'human',
      // 前後の空白は除き、改行はそのまま
      body: 'よかったです\n次も読みたい',
      // 本文は書いたときに HTML に変換する
      html: expect.any(String),
      quote: null,
      createdAt: expect.any(String),
      version: 0,
      editedAt: null,
      likes: { count: 0, liked: false },
      permissions: { edit: true },
    });
    // HTML の id には、同じページのノートの本文やほかのコメントと重ならないよう、コメントの ID を前に付ける
    expect(top.html).toBe(`<p id="comment-${top.id}-">よかったです\n次も読みたい</p>`);
    // トークンで書いたものは AI のコメント
    const reply = await s.comment(id, carol.token(), '同じく', top.id);
    expect(reply).toMatchObject({ parentId: top.id, author: carol.summary, authorType: 'agent' });
    const own = await s.comment(id, alice.token(), 'ありがとうございます');

    expect(await s.list(id, bob.token(['notes:read']))).toEqual([
      { ...seenBy(top, bob.summary.id), replies: [seenBy(reply, bob.summary.id)] },
      { ...seenBy(own, bob.summary.id), replies: [] },
    ]);
    expect(Date.parse(top.createdAt)).toBeLessThan(Date.parse(own.createdAt));
  });

  it('本文の改行は、書いたときも編集したときも LF にそろえる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const id = await s.createPublished(alice);
    const comment = await s.comment(id, alice, '一\r\n二\r三');
    expect(comment.body).toBe('一\n二\n三');
    const edited = await s.edit(comment.id, alice, '一\r\n二');
    expect(await edited.json()).toMatchObject({ body: '一\n二' });
  });

  it('本文の [[題]] は、書いた人に読める公開したノートへのリンクにする', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const id = await s.createPublished(alice);
    // 題は「題」。alice の非公開のノートは、bob のコメントからはリンクしない
    await s.createPublished(alice, 'private');
    expect((await s.comment(id, bob, '[[題]] を参照')).html).toContain(`>${id} を参照</p>`);
    expect((await s.comment(id, bob, '[[ない題]]')).html).toContain('>なし</p>');
  });

  it('本文の @ユーザー名 は、書いたときも編集したときも、いる人を呼んだものにする', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const id = await s.createPublished(alice.token());
    const posted = await s.comment(id, bob.token(), '@alice と @nobody へ');
    expect(posted.html).toContain(`>@${alice.summary.id} と @nobody へ</p>`);
    const edited = (await (await s.edit(posted.id, bob.token(), '@bob が見る')).json()) as Comment;
    expect(edited.html).toContain(`>@${bob.summary.id} が見る</p>`);
  });

  it('時間の上限までに変換しきれない本文は 422 BODY_TOO_COMPLEX で、何も書かない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const id = await s.createPublished(alice);
    await expectProblem(await s.post(id, alice, { body: 'TOO_COMPLEX' }), 422, 'BODY_TOO_COMPLEX');
    expect(await s.list(id, alice)).toEqual([]);
  });

  it('コメントがなければ空', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    expect(await s.list(await s.createPublished(alice), alice)).toEqual([]);
  });

  it('本文が空か空白だけなら 400 で、何も書かない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const id = await s.createPublished(alice);

    for (const body of [{ body: '' }, { body: ' \n\t ' }, {}]) {
      await expectProblem(await s.post(id, alice, body), 400, 'BAD_REQUEST');
    }
    expect(await s.list(id, alice)).toEqual([]);
  });

  it('返信先が、同じノートの削除していない返信でないコメントでなければ 422 INVALID_PARENT で、何も書かない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const [id, other] = [await s.createPublished(alice), await s.createPublished(alice)];
    const top = await s.comment(id, alice);
    const reply = await s.comment(id, alice, '返信', top.id);
    const elsewhere = await s.comment(other, alice);
    const removed = await s.comment(id, alice, '消すコメント');
    expect((await s.remove(removed.id, alice)).status).toBe(204);

    for (const parentId of [
      reply.id,
      elsewhere.id,
      removed.id,
      crypto.randomUUID(),
      'not-a-uuid',
    ]) {
      await expectProblem(
        await s.post(id, alice, { body: '返信', parentId }),
        422,
        'INVALID_PARENT',
      );
    }
    expect(await s.list(id, alice)).toEqual([{ ...top, replies: [reply] }]);
  });

  it('返信を書いている間にノートが完全に消えて、返信先のコメントもなくなったら 404 で、何も書かない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const id = await s.createPublished(alice);
    const top = await s.comment(id, alice);
    const { render } = s.markdown;
    s.markdown.render = async (...args) => {
      await s.purgeComments(id);
      return render(...args);
    };
    await expectProblem(
      await s.post(id, alice, { body: '返信', parentId: top.id }),
      404,
      'NOT_FOUND',
    );
    expect(await s.list(id, alice)).toEqual([]);
  });

  it('読めないノート（ない、他人の非公開、まだ公開していない、ゴミ箱）は、管理者でも一覧・投稿とも 404', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const admin = await s.user('admin', { role: 'admin' }).session();
    const hidden = await s.createPublished(alice, 'private');
    const draft = (await (await s.send('POST', '/notes', alice, { title: '下書き' })).json()) as {
      id: string;
    };
    const trashed = await s.createPublished(alice);
    expect((await s.trash(trashed, alice)).status).toBe(204);

    for (const id of [hidden, draft.id, trashed, crypto.randomUUID(), 'not-a-uuid']) {
      await expectProblem(await s.send('GET', `/notes/${id}/comments`, admin), 404, 'NOT_FOUND');
      await expectProblem(await s.post(id, admin, { body: '見えますか' }), 404, 'NOT_FOUND');
    }
    // 持ち主は自分の非公開ノートに書ける
    expect((await s.post(hidden, alice, { body: 'メモ' })).status).toBe(201);
  });

  it('トークンは一覧に notes:read、投稿に notes:write が要り、足りなければ 403', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token());
    const reader = s.user('bob').token(['notes:read']);

    expect(await s.list(id, reader)).toEqual([]);
    await expectProblem(await s.post(id, reader, { body: 'よかったです' }), 403, 'FORBIDDEN');
  });

  it('ログインしていなければ 401', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token());
    await expectProblem(await s.send('GET', `/notes/${id}/comments`), 401, 'UNAUTHORIZED');
    await expectProblem(
      await s.send('POST', `/notes/${id}/comments`, undefined, { body: 'x' }),
      401,
      'UNAUTHORIZED',
    );
  });
});

describe('POST /notes/{id}/comments の Idempotency-Key', () => {
  /** bob が alice のノートに書く。top は返信先にする alice のコメント */
  const prepare = async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = await s.user('bob').session();
    const id = await s.createPublished(alice);
    const top = await s.comment(id, alice, '返信先');
    return { s, alice, bob, id, top, key: crypto.randomUUID() };
  };
  type Prepared = Awaited<ReturnType<typeof prepare>>;

  /** ノートのコメントの ID。返信も含む */
  const ids = async ({ s, id, bob }: Prepared) =>
    ((await s.list(id, bob)) as (Comment & { replies: Comment[] })[]).flatMap((c) => [
      c.id,
      ...c.replies.map((r) => r.id),
    ]);

  const posted = ({ id }: Prepared, commentId: string) => ({
    type: 'comment.posted',
    noteId: id,
    commentId,
  });

  const kinds = [
    ['コメント', (_: Prepared) => ({ body: 'よかったです' })],
    ['返信', (p: Prepared) => ({ body: 'よかったです', parentId: p.top.id })],
  ] as const;

  it.each(kinds)(
    '%s: 応答を受け取れずに同じ値と同じ中身で送り直すと、201 で先のコメントを返し、投稿も通知のイベントも 1 件のまま',
    async (_, bodyOf) => {
      const p = await prepare();
      const { s, id, bob, key, top } = p;
      const first = await s.postWithKey(id, bob, key, bodyOf(p));
      expect(first.status).toBe(201);
      const comment = (await first.json()) as Comment;

      // 前後の空白を除き、既定値を当てたあとの中身で比べる
      for (const body of [bodyOf(p), { parentId: null, ...bodyOf(p), body: ' よかったです\n' }]) {
        const again = await s.postWithKey(id, bob, key, body);
        expect(again.status).toBe(201);
        expect(await again.json()).toEqual(comment);
      }
      expect((await ids(p)).toSorted()).toEqual([top.id, comment.id].toSorted());
      expect(s.events).toEqual([posted(p, top.id), posted(p, comment.id)]);
    },
  );

  it.each(kinds)(
    '%s: 同じ値と同じ中身が同時に届いても、どちらも 201 で同じコメントを返し、投稿も通知のイベントも 1 件',
    async (_, bodyOf) => {
      const p = await prepare();
      const { s, id, bob, key, top } = p;
      const responses = await Promise.all([1, 2].map(() => s.postWithKey(id, bob, key, bodyOf(p))));
      expect(responses.map((r) => r.status)).toEqual([201, 201]);
      const [a, b] = (await Promise.all(responses.map((r) => r.json()))) as Comment[];
      expect(b).toEqual(a);
      expect((await ids(p)).toSorted()).toEqual([top.id, a?.id].toSorted());
      expect(s.events).toEqual([posted(p, top.id), posted(p, a?.id ?? '')]);
    },
  );

  it('書いたあとに返信先が削除されても、本文を変換しきれなくなっても、送り直しは先のコメントを返す', async () => {
    const p = await prepare();
    const { s, id, alice, bob, key, top } = p;
    const body = { body: '同じく', parentId: top.id };
    const comment = await (await s.postWithKey(id, bob, key, body)).json();
    expect((await s.remove(top.id, alice)).status).toBe(204);
    s.markdown.render = async () => null;

    const again = await s.postWithKey(id, bob, key, body);
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(comment);
    // 書けていなければ、削除された返信先には書けない
    await expectProblem(
      await s.postWithKey(id, bob, crypto.randomUUID(), body),
      422,
      'INVALID_PARENT',
    );
  });

  it('書いたあとに編集・削除していれば、送り直しは 201 にせず、409 CONFLICT でいまのコメント（削除したなら印）を添える', async () => {
    const p = await prepare();
    const { s, id, bob, key, top } = p;
    const body = { body: 'A' };
    const comment = (await (await s.postWithKey(id, bob, key, body)).json()) as Comment;

    const edited = (await (await s.edit(comment.id, bob, 'B')).json()) as Comment;
    expect(edited.body).toBe('B');
    const afterEdit = await s.postWithKey(id, bob, key, body);
    expect(afterEdit.status).toBe(409);
    expect(await afterEdit.json()).toMatchObject({ code: 'CONFLICT', data: { current: edited } });

    expect((await s.remove(comment.id, bob, 1)).status).toBe(204);
    const afterDelete = await s.postWithKey(id, bob, key, body);
    expect(afterDelete.status).toBe(409);
    expect(((await afterDelete.json()) as { data: unknown }).data).toEqual({
      current: { id: comment.id, deleted: true, createdAt: comment.createdAt },
    });
    expect(await ids(p)).toEqual([top.id]);
    expect(s.events.filter((event) => event.type === 'comment.posted')).toHaveLength(2);
  });

  it('同じ値で本文・返信先・ノートの違う要求は 422 IDEMPOTENCY_KEY_REUSED で、何も書かない', async () => {
    const p = await prepare();
    const { s, alice, id, bob, key, top } = p;
    const other = await s.createPublished(alice);
    const first = (await (await s.postWithKey(id, bob, key, { body: 'A' })).json()) as Comment;

    for (const [noteId, body] of [
      [id, { body: 'B' }],
      [id, { body: 'A', parentId: top.id }],
      [other, { body: 'A' }],
    ] as const) {
      await expectProblem(
        await s.postWithKey(noteId, bob, key, body),
        422,
        'IDEMPOTENCY_KEY_REUSED',
      );
    }
    expect(await ids(p)).toEqual([top.id, first.id]);
    expect(await s.list(other, bob)).toEqual([]);
  });

  it('新しい値の同じ本文、ほかの人の同じ値、値のない投稿は、それぞれ別に書く', async () => {
    const p = await prepare();
    const { s, alice, id, bob, key } = p;
    const body = { body: 'よかったです' };
    const responses = [
      await s.postWithKey(id, bob, key, body),
      await s.postWithKey(id, bob, crypto.randomUUID(), body),
      await s.postWithKey(id, alice, key, body),
      await s.post(id, bob, body),
      await s.post(id, bob, body),
    ];
    expect(responses.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
    expect(await ids(p)).toHaveLength(6);
    expect(s.events).toHaveLength(6);
  });

  it('送り直すまでにノートを読めなくなれば 404', async () => {
    const { s, alice, id, bob, key } = await prepare();
    expect((await s.postWithKey(id, bob, key, { body: 'A' })).status).toBe(201);
    expect((await s.trash(id, alice)).status).toBe(204);
    await expectProblem(await s.postWithKey(id, bob, key, { body: 'A' }), 404, 'NOT_FOUND');
  });

  it('空白を含むか 255 文字を超える値は 400 で、何も書かない', async () => {
    const p = await prepare();
    const { s, id, bob, top } = p;
    for (const key of ['a b', 'x'.repeat(256)]) {
      await expectProblem(await s.postWithKey(id, bob, key, { body: 'A' }), 400, 'BAD_REQUEST');
    }
    expect(await ids(p)).toEqual([top.id]);
  });
});

describe('コメントを受け付けないノート', () => {
  /** bob のコメントが 1 つあり、そのあとに持ち主の alice が受け付けなくしたノート */
  const prepare = async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const [owner, reader] = [await alice.session(), await bob.session()];
    const id = await s.createPublished(owner);
    const key = crypto.randomUUID();
    const written = await s.postWithKey(id, reader, key, { body: '先に書いた' });
    expect(written.status).toBe(201);
    const existing = (await written.json()) as Comment;
    await s.accept(id, owner, false);
    return { s, alice, bob, owner, reader, id, key, existing };
  };

  it('本文を変換している間に、受け付けなくなるか読めなくなると、何も書かずに断る', async () => {
    const s = setup();
    const owner = await s.user('alice').session();
    const reader = await s.user('bob').session();
    const render = s.markdown.render;
    /** 変換している間に change が済む投稿 */
    const postDuring = (id: string, change: () => Promise<unknown>) => {
      s.markdown.render = async (...args) => {
        await change();
        return render(...args);
      };
      return s.post(id, reader, { body: '書きたい' });
    };

    const closed = await s.createPublished(owner);
    await expectProblem(
      await postDuring(closed, () => s.accept(closed, owner, false)),
      403,
      'COMMENTS_CLOSED',
    );
    expect(await s.list(closed, reader)).toEqual([]);

    s.markdown.render = render;
    const trashed = await s.createPublished(owner);
    await expectProblem(
      await postDuring(trashed, async () => s.trash(trashed, owner)),
      404,
      'NOT_FOUND',
    );
    expect(s.events).toEqual([]);
  });

  it('持ち主もほかの人も、画面でもトークンでも、コメントも返信も 403 COMMENTS_CLOSED で、何も書かない', async () => {
    const { s, alice, bob, owner, reader, id, existing } = await prepare();
    for (const auth of [owner, reader, alice.token(), bob.token()]) {
      for (const body of [{ body: '書きたい' }, { body: '返信したい', parentId: existing.id }]) {
        await expectProblem(await s.post(id, auth, body), 403, 'COMMENTS_CLOSED');
      }
    }
    // 返信先の確かめと本文の変換より先に断る
    await expectProblem(
      await s.post(id, reader, { body: 'TOO_COMPLEX', parentId: 'no-such-comment' }),
      403,
      'COMMENTS_CLOSED',
    );
    expect(await s.list(id, reader)).toEqual([{ ...existing, replies: [] }]);
    expect(s.events).toHaveLength(1);
  });

  it('受け付けなくする前に書けていた投稿の送り直しは、先のコメントを返す。新しい値の投稿は断る', async () => {
    const { s, reader, id, key, existing } = await prepare();
    const body = { body: '先に書いた' };
    const again = await s.postWithKey(id, reader, key, body);
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(existing);
    await expectProblem(
      await s.postWithKey(id, reader, crypto.randomUUID(), body),
      403,
      'COMMENTS_CLOSED',
    );
  });

  it('すでにあるコメントは一覧に残り、書いた人が編集・削除できる', async () => {
    const { s, reader, id, existing } = await prepare();
    expect((await s.edit(existing.id, reader, '書き直した')).status).toBe(200);
    expect(await s.list(id, reader)).toMatchObject([{ id: existing.id, body: '書き直した' }]);
    expect((await s.remove(existing.id, reader, 1)).status).toBe(204);
    expect(await s.list(id, reader)).toEqual([]);
  });

  it('また受け付けるようにすると書ける。断られた投稿も、同じ Idempotency-Key で書ける', async () => {
    const { s, owner, reader, id } = await prepare();
    const key = crypto.randomUUID();
    const body = { body: '書きたい' };
    await expectProblem(await s.postWithKey(id, reader, key, body), 403, 'COMMENTS_CLOSED');
    await s.accept(id, owner, true);
    expect((await s.postWithKey(id, reader, key, body)).status).toBe(201);
    expect(await s.list(id, reader)).toHaveLength(2);
  });

  it('読めないノートは、受け付けないことを知らせず 404', async () => {
    const { s, owner, id } = await prepare();
    expect((await s.trash(id, owner)).status).toBe(204);
    await expectProblem(await s.post(id, owner, { body: '書きたい' }), 404, 'NOT_FOUND');
  });
});

describe('本文から選んだ文（quote）へのコメント', () => {
  const quote = { exact: '金曜に出す', prefix: '次の版は', suffix: '。', revision: 1 };

  const prepare = async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    return { s, alice, bob, id: await s.createPublished(alice.token()) };
  };

  it('書いたコメントと一覧に、選んだ文と前後の文字と版の番号を返す。選んだ文の前後の空白は除き、本文にあるかは調べない', async () => {
    const { s, bob, id } = await prepare();
    const res = await s.post(id, bob.token(), {
      body: '木曜では？',
      quote: { ...quote, exact: '\n金曜に出す ', prefix: '次の版は ' },
    });
    expect(res.status).toBe(201);
    const posted = (await res.json()) as Comment;
    expect(posted.quote).toEqual({ ...quote, prefix: '次の版は ' });
    const reply = await s.comment(id, bob.token(), 'そうでした', posted.id);
    expect(reply.quote).toBeNull();
    expect(await s.list(id, bob.token())).toEqual([{ ...posted, replies: [reply] }]);
  });

  it('同文の位置と取消線を保存し、一覧からも返す', async () => {
    const { s, bob, id } = await prepare();
    const active = { ...quote, strikes: [] };
    expect(
      await (await s.post(id, bob.token(), { body: '有効', quote: active })).json(),
    ).toMatchObject({ quote: active });
    const selected = { ...quote, start: 50, strikes: [[0, 2]] };
    const response = await s.post(id, bob.token(), { body: '確認', quote: selected });
    expect(await response.json()).toMatchObject({ quote: selected });
    expect(await s.list(id, bob.token())).toMatchObject([{ quote: active }, { quote: selected }]);
  });

  it('文字の数え方は、選んだ文が前後の空白を除いて 1〜1000 文字、前後の文字が 32 文字まで。外れるか、値が足りなければ 400', async () => {
    const { s, bob, id } = await prepare();
    const longest = {
      ...quote,
      exact: 'あ'.repeat(1000),
      prefix: 'い'.repeat(32),
      suffix: 'う'.repeat(32),
    };
    expect((await s.post(id, bob.token(), { body: '長い', quote: longest })).status).toBe(201);
    const { exact, prefix, suffix } = quote;
    for (const invalid of [
      { ...quote, exact: ' \n' },
      { ...quote, exact: 'あ'.repeat(1001) },
      { ...quote, prefix: 'い'.repeat(33) },
      { ...quote, suffix: 'う'.repeat(33) },
      { ...quote, start: -1 },
      { ...quote, start: 2 ** 40 },
      { ...quote, strikes: [[0, 20]] },
      { ...quote, strikes: [[1, 1]] },
      {
        ...quote,
        strikes: [
          [0, 3],
          [2, 4],
        ],
      },
      { ...quote, exact: '🎉', strikes: [[0, 1]] },
      { ...quote, revision: 0 },
      { ...quote, revision: 1.5 },
      { exact, prefix, suffix },
      { exact, revision: 1 },
    ]) {
      await expectProblem(
        await s.post(id, bob.token(), { body: '本文', quote: invalid }),
        400,
        'BAD_REQUEST',
      );
    }
    expect(await s.list(id, bob.token())).toHaveLength(1);
  });

  it('返信に付けるか、版の番号がこのノートの公開した版でなければ 422 INVALID_QUOTE で、何も書かない', async () => {
    const { s, alice, bob, id } = await prepare();
    const top = await s.comment(id, bob.token());
    // トークンで直すと、公開していない版 2 ができる
    const edited = await s.send(
      'PATCH',
      `/notes/${id}`,
      alice.token(),
      { markdown: '直した' },
      { 'if-match': '0' },
    );
    expect(edited.status).toBe(200);
    for (const [auth, body] of [
      [bob.token(), { body: '返信', parentId: top.id, quote }],
      [bob.token(), { body: '本文', quote: { ...quote, revision: 2 } }],
      [alice.token(), { body: '持ち主', quote: { ...quote, revision: 2 } }],
      [bob.token(), { body: '本文', quote: { ...quote, revision: 3 } }],
      [bob.token(), { body: '本文', quote: { ...quote, revision: 2 ** 40 } }],
    ] as const) {
      await expectProblem(await s.post(id, auth, body), 422, 'INVALID_QUOTE');
    }
    expect(await s.list(id, bob.token())).toHaveLength(1);

    // 公開すれば、新しい版も、公開中でなくなった版も指せる
    await s.publish(id, alice.token(), 1);
    for (const revision of [1, 2]) {
      const res = await s.post(id, bob.token(), { body: '本文', quote: { ...quote, revision } });
      expect(res.status).toBe(201);
    }
  });

  it('ほかの人に見せていない版は、持ち主だけが指せる。ほかの人には、選んだ文だけを返して前後の文字を除く', async () => {
    const { s, alice, bob } = await prepare();
    const id = await s.createPublished(alice.token(), 'private');
    const edited = await s.send(
      'PATCH',
      `/notes/${id}`,
      alice.token(),
      { markdown: '直した' },
      { 'if-match': '0' },
    );
    expect(edited.status).toBe(200);
    await s.publish(id, alice.token(), 1);
    const opened = await s.send('PUT', `/notes/${id}/visibility`, alice.token(), {
      visibility: 'public',
      publishedRevision: 2,
    });
    expect(opened.status).toBe(200);
    await expectProblem(
      await s.post(id, bob.token(), { body: '本文', quote }),
      422,
      'INVALID_QUOTE',
    );
    const privateQuote = { ...quote, start: 50 };
    expect((await s.post(id, alice.token(), { body: '本文', quote: privateQuote })).status).toBe(
      201,
    );
    const shown = await s.post(id, bob.token(), { body: '本文', quote: { ...quote, revision: 2 } });
    expect(shown.status).toBe(201);

    // 前後の文字は画面に出ないので、見せていない版の中身が、書いた人の知らないうちに伝わらないようにする
    const quotesSeenBy = async (auth: string) =>
      ((await s.list(id, auth)) as Comment[]).map((comment) => comment.quote);
    expect(await quotesSeenBy(bob.token())).toEqual([
      { ...quote, prefix: '', suffix: '' },
      { ...quote, revision: 2 },
    ]);
    expect(await quotesSeenBy(alice.token())).toEqual([privateQuote, { ...quote, revision: 2 }]);
  });

  it('読めないノートは、版の番号が正しくなくても 404。受け付けないノートは 403', async () => {
    const { s, alice, bob, id } = await prepare();
    const hidden = await s.createPublished(alice.token(), 'private');
    for (const revision of [1, 9]) {
      await expectProblem(
        await s.post(hidden, bob.token(), { body: '本文', quote: { ...quote, revision } }),
        404,
        'NOT_FOUND',
      );
    }
    await s.accept(id, alice.token(), false);
    await expectProblem(
      await s.post(id, bob.token(), { body: '本文', quote: { ...quote, revision: 9 } }),
      403,
      'COMMENTS_CLOSED',
    );
  });

  it('同じ Idempotency-Key の送り直しは、選んだ文も同じなら先のコメントを返し、違えば 422 IDEMPOTENCY_KEY_REUSED', async () => {
    const { s, bob, id } = await prepare();
    const auth = await bob.session();
    const key = crypto.randomUUID();
    const first = await s.postWithKey(id, auth, key, { body: '本文', quote });
    expect(first.status).toBe(201);
    const posted = await first.json();
    const again = await s.postWithKey(id, auth, key, { body: '本文', quote });
    expect(again.status).toBe(201);
    expect(await again.json()).toEqual(posted);
    for (const other of [
      null,
      { ...quote, start: 0 },
      { ...quote, strikes: [[0, 2]] },
      { ...quote, exact: '木曜に出す' },
      { ...quote, prefix: '前の版は' },
      { ...quote, suffix: '' },
      { ...quote, revision: 2 },
    ]) {
      await expectProblem(
        await s.postWithKey(id, auth, key, { body: '本文', quote: other }),
        422,
        'IDEMPOTENCY_KEY_REUSED',
      );
    }
    expect(await s.list(id, auth)).toHaveLength(1);
  });

  it('編集しても選んだ文は変わらず、削除して印が残っても返さない', async () => {
    const { s, alice, bob, id } = await prepare();
    const posted = (await (
      await s.post(id, bob.token(), { body: '本文', quote })
    ).json()) as Comment;
    const edited = await s.send('PATCH', `/comments/${posted.id}`, bob.token(), {
      body: '書き直した',
      baseVersion: posted.version,
      quote: { ...quote, exact: '差し替え' },
    });
    expect(edited.status).toBe(200);
    expect(await edited.json()).toMatchObject({ body: '書き直した', quote });

    const reply = await s.comment(id, alice.token(), '返信', posted.id);
    expect((await s.remove(posted.id, bob.token(), 1)).status).toBe(204);
    expect(await s.list(id, alice.token())).toEqual([
      { id: posted.id, deleted: true, createdAt: posted.createdAt, replies: [reply] },
    ]);
  });
});

describe('PATCH / DELETE /comments/{id}', () => {
  it('書いた本人は編集でき、本文と編集日時が変わる。一覧にも出る', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const id = await s.createPublished(alice);
    const c = await s.comment(id, bob);

    const res = await s.edit(c.id, bob, '  書き直しました  ');
    expect(res.status).toBe(200);
    const edited = (await res.json()) as Comment;
    expect(edited).toEqual({
      ...c,
      body: '書き直しました',
      html: `<p id="comment-${c.id}-">書き直しました</p>`,
      version: 1,
      editedAt: expect.any(String),
    });
    expect(Date.parse(edited.editedAt ?? '')).toBeGreaterThan(Date.parse(c.createdAt));
    expect(await s.list(id, bob)).toEqual([{ ...edited, replies: [] }]);
    await expectProblem(await s.edit(c.id, bob, '  '), 400, 'BAD_REQUEST');
    // 変換しきれない本文には書き直さない
    await expectProblem(await s.edit(c.id, bob, 'TOO_COMPLEX'), 422, 'BODY_TOO_COMPLEX');
    expect(await s.list(id, bob)).toEqual([{ ...edited, replies: [] }]);
  });

  it('本文を変換している間にノートを読めなくなると、404 で何も変えない', async () => {
    const s = setup();
    const alice = await s.user('alice').session();
    const bob = await s.user('bob').session();
    const id = await s.createPublished(alice);
    const c = await s.comment(id, bob);
    const render = s.markdown.render;
    s.markdown.render = async (...args) => {
      await s.trash(id, alice);
      return render(...args);
    };
    await expectProblem(await s.edit(c.id, bob, '書き直したい'), 404, 'COMMENT_NOT_FOUND');
    expect(
      (await s.send('POST', `/notes/${id}/restore`, alice, { trashGeneration: 1 })).status,
    ).toBe(200);
    expect(await s.list(id, bob)).toEqual([{ ...c, replies: [] }]);
  });

  it('同一時刻に別画面で保存した本文を、古い版で消したり書き換えたりできない', async () => {
    const s = setup(0);
    const id = await s.createPublished(s.user('alice').token());
    const bob = s.user('bob').token();
    const c = await s.comment(id, bob);
    const path = `/comments/${c.id}`;
    const first = (await (await s.edit(c.id, bob, '確認', { baseVersion: 0 })).json()) as Comment;
    const latest = (await (
      await s.edit(c.id, bob, '別画面の本文', { baseVersion: 1 })
    ).json()) as Comment;
    expect(first.editedAt).toBe(latest.editedAt);
    await expectProblem(
      await s.send('DELETE', path, bob, undefined, { 'if-match': '"1"' }),
      409,
      'CONFLICT',
    );
    await expectProblem(await s.edit(c.id, bob, '古い本文', { baseVersion: 1 }), 409, 'CONFLICT');
    expect(await s.list(id, bob)).toEqual([
      { ...latest, version: 2, body: '別画面の本文', replies: [] },
    ]);
    await expectProblem(await s.send('DELETE', path, bob), 428, 'PRECONDITION_REQUIRED');
    await expectProblem(
      await s.send('DELETE', path, bob, undefined, { 'if-match': '*' }),
      400,
      'BAD_REQUEST',
    );
    await expectProblem(await s.send('PATCH', path, bob, { body: '上書き' }), 400, 'BAD_REQUEST');
    expect((await s.remove(c.id, bob, latest.version)).status).toBe(204);
    expect((await s.remove(c.id, bob, latest.version)).status).toBe(204);
    expect(await s.list(id, bob)).toEqual([]);
  });

  it('もとにした版（baseVersion）がいまと違えば 409 CONFLICT で、何も変えずにいまのコメントを添える', async () => {
    const s = setup();
    const id = await s.createPublished(s.user('alice').token());
    const bob = s.user('bob').token();
    const c = await s.comment(id, bob);

    // 2 つの画面が同じコメントを開き、先の画面が保存する
    const first = (await (
      await s.edit(c.id, bob, '先の画面', { baseVersion: c.version })
    ).json()) as Comment;
    const second = await s.edit(c.id, bob, 'あとの画面', { baseVersion: c.version });
    expect(second.status).toBe(409);
    expect(await second.json()).toMatchObject({ code: 'CONFLICT', data: { current: first } });
    expect(await s.list(id, bob)).toEqual([{ ...first, replies: [] }]);

    // いまの版をもとにすれば書き直せる
    const merged = await s.edit(c.id, bob, 'まとめた', { baseVersion: first.version });
    expect(merged.status).toBe(200);
    await expectProblem(
      await s.edit(c.id, bob, '形が違う', { baseVersion: 'きのう' }),
      400,
      'BAD_REQUEST',
    );
    expect((await s.remove(c.id, bob, 2)).status).toBe(204);
    await expectProblem(
      await s.edit(c.id, bob, '戻したい', { baseVersion: 0 }),
      404,
      'COMMENT_NOT_FOUND',
    );
  });

  it('ほかの人は、ノートの持ち主でも管理者でも編集・削除できず 403', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob').token();
    const admin = await s.user('admin', { role: 'admin' }).session();
    const id = await s.createPublished(alice.token());
    const c = await s.comment(id, bob);

    for (const other of [alice.token(), admin]) {
      await expectProblem(await s.edit(c.id, other, '書き換え'), 403, 'FORBIDDEN');
      await expectProblem(await s.remove(c.id, other), 403, 'FORBIDDEN');
    }
    expect(await s.list(id, bob)).toEqual([{ ...c, replies: [] }]);
  });

  it('削除すると、削除していない返信があれば印だけ残り、なければ一覧から消える。削除した返信は消える。何度削除しても 204', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const id = await s.createPublished(alice);
    const kept = await s.comment(id, bob);
    const reply = await s.comment(id, alice, '返信', kept.id);
    const gone = await s.comment(id, bob, 'あとで消す');
    const goneReply = await s.comment(id, bob, '消す返信', kept.id);

    for (const c of [kept, gone, gone, goneReply]) {
      const res = await s.remove(c.id, bob);
      expect(res.status).toBe(204);
      expect(await res.text()).toBe('');
    }
    expect(await s.list(id, bob)).toEqual([
      {
        id: kept.id,
        deleted: true,
        createdAt: kept.createdAt,
        replies: [{ ...reply, permissions: { edit: false } }],
      },
    ]);
    // 削除したコメントは編集できない
    await expectProblem(await s.edit(kept.id, bob, '戻したい'), 404, 'COMMENT_NOT_FOUND');
  });

  it('ないコメントと、読めなくなったノートのコメントは 404 COMMENT_NOT_FOUND', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob').token();
    const id = await s.createPublished(alice);
    const c = await s.comment(id, bob);
    const res = await s.send('PUT', `/notes/${id}/visibility`, alice, {
      visibility: 'private',
      publishedRevision: 1,
    });
    expect(res.status).toBe(200);

    for (const commentId of [c.id, crypto.randomUUID(), 'not-a-uuid']) {
      await expectProblem(await s.edit(commentId, bob, '書き換え'), 404, 'COMMENT_NOT_FOUND');
      await expectProblem(await s.remove(commentId, bob), 404, 'COMMENT_NOT_FOUND');
    }
  });

  it('トークンは notes:write が要り、notes:read だけなら 403。ログインしていなければ 401', async () => {
    const s = setup();
    const bob = s.user('bob');
    const id = await s.createPublished(s.user('alice').token());
    const c = await s.comment(id, bob.token());
    const reader = bob.token(['notes:read']);

    await expectProblem(await s.edit(c.id, reader, '書き換え'), 403, 'FORBIDDEN');
    await expectProblem(await s.remove(c.id, reader), 403, 'FORBIDDEN');
    await expectProblem(await s.send('DELETE', `/comments/${c.id}`), 401, 'UNAUTHORIZED');
  });
});

describe('PUT / DELETE /comments/{id}/like', () => {
  type Setup = ReturnType<typeof setup>;
  const like = (s: Setup, id: string, auth?: string) => s.send('PUT', `/comments/${id}/like`, auth);
  const unlike = (s: Setup, id: string, auth?: string) =>
    s.send('DELETE', `/comments/${id}/like`, auth);
  /** auth から見た、ノートのコメントと返信のいいね（一覧の順） */
  const likesIn = async (s: Setup, noteId: string, auth: string) =>
    ((await s.list(noteId, auth)) as (Comment & { replies: Comment[] })[]).flatMap((c) =>
      [c, ...c.replies].map(({ likes }) => likes),
    );

  it('付けた人ごとに数え、応答と一覧で数と自分が付けたかを返す。返信にも、自分のコメントにも付けられる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = await s.user('bob').session();
    const id = await s.createPublished(alice);
    const top = await s.comment(id, bob);
    const reply = await s.comment(id, alice, 'どうも', top.id);

    const res = await like(s, top.id, alice);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 1, liked: true });
    expect(await (await like(s, top.id, bob)).json()).toEqual({ count: 2, liked: true });
    expect(await (await like(s, reply.id, bob)).json()).toEqual({ count: 1, liked: true });

    expect(await likesIn(s, id, alice)).toEqual([
      { count: 2, liked: true },
      { count: 1, liked: false },
    ]);
  });

  it('何度付けても 1 件で、取り消しも何度送っても同じ', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const id = await s.createPublished(alice);
    const { id: comment } = await s.comment(id, alice);
    await like(s, comment, alice);
    expect(await (await like(s, comment, alice)).json()).toEqual({ count: 1, liked: true });
    const res = await unlike(s, comment, alice);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ count: 0, liked: false });
    expect(await (await unlike(s, comment, alice)).json()).toEqual({ count: 0, liked: false });
    expect(await likesIn(s, id, alice)).toEqual([{ count: 0, liked: false }]);
  });

  it('コメントを編集しても、投稿を送り直しても、応答にいまのいいねが付く', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice').token(), s.user('bob').token()];
    const id = await s.createPublished(alice);
    const posted = await s.postWithKey(id, bob, 'k-1', { body: '手順' });
    const comment = (await posted.json()) as Comment;
    await like(s, comment.id, alice);
    const likes = { count: 1, liked: false };
    const resent = await s.postWithKey(id, bob, 'k-1', { body: '手順' });
    expect(await resent.json()).toMatchObject({ id: comment.id, likes });
    expect(await (await s.edit(comment.id, bob, '直した')).json()).toMatchObject({ likes });
    const conflict = await s.edit(comment.id, bob, '別の画面', { baseVersion: 0 });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toMatchObject({ data: { current: { likes } } });
  });

  it('コメントを受け付けなくしたノートでも、すでにあるコメントに付けられる', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const id = await s.createPublished(alice);
    const { id: comment } = await s.comment(id, alice);
    await s.accept(id, alice, false);
    expect((await like(s, comment, alice)).status).toBe(200);
  });

  it('ない・削除した・読めないノートのコメントは、管理者でも 404', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const admin = await s.user('admin', { role: 'admin' }).session();
    const open = await s.createPublished(alice);
    const removed = await s.comment(open, alice);
    // 返信が残っていて、一覧に印で並ぶ
    await s.comment(open, alice, '返信', removed.id);
    await s.remove(removed.id, alice);
    const hidden = await s.comment(await s.createPublished(alice, 'private'), alice);
    for (const id of [removed.id, hidden.id, crypto.randomUUID(), 'not-a-uuid']) {
      await expectProblem(await like(s, id, admin), 404, 'COMMENT_NOT_FOUND');
      await expectProblem(await unlike(s, id, admin), 404, 'COMMENT_NOT_FOUND');
    }
  });

  it('トークンは notes:write が要り、認証なしは 401', async () => {
    const s = setup();
    const alice = s.user('alice');
    const { id } = await s.comment(await s.createPublished(alice.token()), alice.token());
    for (const send of [like, unlike]) {
      await expectProblem(await send(s, id, alice.token(['notes:read'])), 403, 'FORBIDDEN');
      await expectProblem(await send(s, id), 401, 'UNAUTHORIZED');
    }
  });
});

describe('一覧の見出しのコメントの数', () => {
  interface Listed {
    id: string;
    commentCount: number;
  }
  const countsOf = (notes: Listed[]) =>
    Object.fromEntries(notes.map(({ id, commentCount }) => [id, commentCount]));

  it('一覧（ノートの一覧・ブックマーク・リンクの下見・マイページ）の見出しに、削除していないコメントの数を、返信と AI のコメントも含めて付ける。コメントのないノートとまだ公開していないノートは 0', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const bob = s.user('bob');
    const human = await bob.session();
    const commented = await s.createPublished(alice);
    const plain = await s.createPublished(alice);
    const draft = (await (await s.send('POST', '/notes', alice, { title: '下書き' })).json()) as {
      id: string;
    };
    const top = await s.comment(commented, human);
    await s.comment(commented, bob.token(), 'AI から', top.id);
    await s.comment(commented, alice);
    const deleted = await s.comment(commented, human);
    expect((await s.remove(deleted.id, human)).status).toBe(204);
    // 返信が残っているコメントを削除すると印は残るが、数には入れない
    expect((await s.remove(top.id, human)).status).toBe(204);
    const only = await s.comment(plain, human);
    expect((await s.remove(only.id, human)).status).toBe(204);
    const expected = { [commented]: 2, [plain]: 0 };
    const read = async <T>(path: string) => (await (await s.send('GET', path, alice)).json()) as T;

    // 自分のまだ公開していないノートも並ぶ
    const own = await read<{ notes: Listed[] }>('/notes?author=alice');
    expect(countsOf(own.notes)).toEqual({ ...expected, [draft.id]: 0 });

    for (const id of [commented, plain]) {
      expect((await s.send('PUT', `/notes/${id}/bookmark`, alice)).status).toBe(200);
    }
    const bookmarks = await read<{ items: { note: Listed }[] }>('/me/bookmarks');
    expect(countsOf(bookmarks.items.map((b) => b.note))).toEqual(expected);

    const previews = await read<{ notes: Listed[] }>(
      `/notes/link-previews?ids[]=${commented}&ids[]=${plain}`,
    );
    expect(countsOf(previews.notes)).toEqual(expected);

    const insights = await read<{ notes: Listed[] }>('/me/insights');
    expect(countsOf(insights.notes)).toEqual(expected);
  });

  it('一覧のノートの数によらず 1 回でまとめて数え、ノートの取得には数を付けない', async () => {
    const s = setup();
    const alice = s.user('alice').token();
    const ids = [await s.createPublished(alice), await s.createPublished(alice)];
    const countMany = vi.spyOn(s.comments, 'countMany');
    expect((await s.send('GET', '/notes', alice)).status).toBe(200);
    expect(countMany.mock.calls.map(([asked]) => asked.toSorted())).toEqual([ids.toSorted()]);

    const note = await (await s.send('GET', `/notes/${ids[0]}`, alice)).json();
    expect(note).not.toHaveProperty('commentCount');
  });
});
