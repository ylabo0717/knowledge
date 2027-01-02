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
import { deliverEvents, type NotificationTarget, type TokenScope } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { createApp } from './app.js';
import { seenTarget, trashDraft } from './testing.js';

const start = new Date('2026-12-22T10:00:00+09:00');

interface Item {
  id: string;
  kind: string;
  read: boolean;
  [key: string]: unknown;
}

/** メモリーに持つ依存で API を組み立てる。通知は、deliver で配信して作るか、テストから直接書く */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const notifications = new MemoryNotificationRepository();
  const feed = new MemoryFeedRepository();
  let now = start;
  const notes = new MemoryNoteRepository(users);
  const suggestions = new MemorySuggestionRepository(users, notes, notes.events);
  /** ジョブ処理の配信と API が、同じものを使う接続口 */
  const shared = {
    notes,
    attachments: new MemoryAttachmentRepository([], users.storageCleanups),
    search: new MemorySearchIndex(users),
    outbox: new MemoryEventOutbox(notes.events),
    feed,
    linkCards: new MemoryLinkCardRepository(),
    likes: new MemoryLikeRepository(),
    bookmarks: new MemoryBookmarkRepository(),
    follows: new MemoryFollowRepository(users),
    comments: new MemoryCommentRepository(users),
    suggestions,
    reviews: new MemoryReviewRepository(users, notes, suggestions),
    peerReviews: new MemoryPeerReviewRepository(users, notes, suggestions),
    notifications,
    views: new MemoryNoteViewRepository(),
    users,
    ids: uuidV7Ids,
    clock: { now: () => now },
  };
  const app = createApp({
    ...shared,
    storage: new MemoryObjectStorage(),
    storageCleanups: users.storageCleanups,
    jobs: { lastCompletedAt: async () => null },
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
    sessions: new MemorySessionRepository(users),
    loginAttempts: new MemoryLoginAttemptRepository(),
    webReaderSecret: 'web-reader-secret',
    version: 'dev',
    webOrigin: 'https://knowledge.example.com',
    markdown: {
      textBlocks: async () => ({ blocks: [], shown: [] }),
      // 本文の @ユーザー名 を読み、行を一文とする
      render: async (markdown, resolve) => {
        const handles = [...markdown.matchAll(/@([a-z]+)/g)].map((m) => m[1] ?? '');
        const people = await resolve.mentions(handles);
        return {
          html: `<p>${markdown}</p>`,
          links: [],
          headings: [],
          excerpt: '',
          linkContexts: new Map(),
          mentions: people.map(({ userId, handle }) => ({
            userId,
            sentence: markdown.split('\n').find((line) => line.includes(`@${handle}`)) ?? '',
          })),
        };
      },
    },
    secrets: { scan: async () => ({ findings: [], complete: true }) },
  });

  const user = (
    handle: string,
    { role = 'member', disabled }: { role?: 'member' | 'admin'; disabled?: boolean } = {},
  ) => {
    const id = users.insert({ handle, displayName: `${handle} さん`, role, disabled });
    const token = (scopes: TokenScope[] = ['notes:write']) => {
      const secret = `secret-${crypto.randomUUID()}`;
      tokens.insert({ secret, userId: id, scopes, expiresAt: null, revokedAt: null });
      return `Bearer ${secret}`;
    };
    const summary = { id, handle, displayName: `${handle} さん`, disabled: disabled ?? false };
    return { id, auth: token(), token, summary };
  };

  const trash = (id: string, auth: string) => trashDraft(app, id, { authorization: auth });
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
        ...(auth === undefined ? {} : { authorization: auth }),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const json = async (res: Response, status = 200) => {
    expect(res.status).toBe(status);
    return (await res.json()) as Record<string, unknown>;
  };

  /** auth の人が、まだ公開していないノートの本文を書き直す */
  const revise = async (auth: string, id: string, markdown: string) => {
    const res = await app.request(`/api/v1/notes/${id}`, {
      method: 'PATCH',
      headers: { authorization: auth, 'if-match': '0', 'content-type': 'application/json' },
      body: JSON.stringify({ markdown }),
    });
    expect(res.status).toBe(200);
  };

  /** auth の人が、ノートのいまの下書き（version は番号）を初めて公開する */
  const publishDraft = async (auth: string, id: string, version = 0) => {
    const res = await app.request(`/api/v1/notes/${id}/publish`, {
      method: 'POST',
      headers: {
        authorization: auth,
        'if-match': `${version}`,
        'content-type': 'application/json',
      },
      body: await seenTarget(app, id, { authorization: auth }),
    });
    expect(res.status).toBe(200);
  };

  /** ノートを作って公開し、その ID を返す */
  const publish = async (auth: string, title: string, markdown = '本文') => {
    const { id } = await json(
      await send('POST', '/notes', auth, {
        title,
        markdown,
        visibility: 'public',
        tags: ['DevOps'],
      }),
      201,
    );
    await publishDraft(auth, String(id));
    return String(id);
  };

  const comment = async (auth: string, noteId: string, body: string, exact?: string) => {
    const quote =
      exact === undefined ? null : { exact, prefix: '前の文', suffix: '後の文', revision: 1 };
    const res = await send('POST', `/notes/${noteId}/comments`, auth, { body, quote });
    return String((await json(res, 201)).id);
  };

  /** 通知を 1 つ作り、その ID を返す。作るたびに時計を 1 分進める */
  const notify = async (
    n: Pick<NotificationTarget, 'recipientId' | 'kind' | 'noteId' | 'actorId'> &
      Partial<NotificationTarget>,
  ) => {
    now = new Date(now.getTime() + 60_000);
    const id = uuidV7Ids.newId();
    const target = { commentId: null, linkedNoteIds: null, suggestionId: null, ...n };
    await notifications.add([{ ...target, id, key: id, at: now }]);
    return id;
  };

  /** ジョブ処理の配信と同じく、たまったイベントから通知を作る */
  const deliver = () =>
    deliverEvents({
      ...shared,
      semantic: { reserve: async () => {} },
      linkCards: { replaceNote: async () => {} },
      webOrigin: 'https://knowledge.example.com',
    });

  const list = async (auth: string, query = '') => {
    const page = await json(await send('GET', `/notifications${query}`, auth));
    return page as {
      items: Item[];
      followed: Record<string, unknown> | null;
      nextCursor: string | null;
    };
  };
  const unseen = async (auth: string) =>
    (await json(await send('GET', '/notifications/count', auth))).unseen;

  /** ノートの公開をフィードに流す。流すたびに時計を 1 分進める */
  const flow = async (noteId: string) => {
    now = new Date(now.getTime() + 60_000);
    await feed.add({
      revisionId: crypto.randomUUID(),
      noteId,
      kind: 'new',
      authorType: 'human',
      firstPost: false,
      shared: true,
      at: now,
    });
  };
  const follow = async (auth: string, path: string) => {
    now = new Date(now.getTime() + 60_000);
    await json(await send('PUT', `${path}/follow`, auth));
  };

  /** 読者 userId の修正提案を、決まりを確かめずに預ける。decide は、by の人が決める */
  const suggest = async (noteId: string, userId: string) => {
    const id = uuidV7Ids.newId();
    const target = { heading: null, paragraph: '本文', start: 0 };
    await shared.suggestions.create(
      noteId,
      { kind: 'text', target, original: '本文', replacement: '本文です' },
      () => ({
        ...{ id, createdAt: now, reason: null, category: null, priority: null, evidence: null },
        sender: { kind: 'reader', userId, revision: 1 },
      }),
    );
    const decide = (outcome: 'declined' | 'handled' | 'withdrawn', by: string) =>
      shared.suggestions.close(noteId, id, () => ({ outcome, reply: null, by, at: now }));
    return { decide };
  };

  /** from の人のノートを、利用を終了したときと同じく to の人に引き継ぐ。確かめるために、そのあと from の人をまた使えるようにする */
  const transfer = async (fromId: string, toId: string) => {
    const audit = { actorId: null, targetId: fromId, at: now, detail: '' };
    await users.setDisabled(fromId, true, { ...audit, action: 'user.disabled' });
    const action = 'user.notes_transferred';
    const moved = { fromId, toId, audit: { ...audit, action }, detail: () => '' } as const;
    expect(await notes.transferNotes(moved)).toBe(1);
    await users.setDisabled(fromId, false, { ...audit, action: 'user.enabled' });
  };

  return {
    app,
    user,
    transfer,
    suggest,
    send,
    trash,
    json,
    publish,
    revise,
    publishDraft,
    comment,
    notify,
    deliver,
    list,
    unseen,
    flow,
    follow,
  };
}

type Setup = ReturnType<typeof setup>;

/** alice のノートに、bob がコメントし、いいねが 2 つ付き、bob のノートからリンクされた */
async function withNotifications(s: Setup) {
  const [alice, bob] = [s.user('alice'), s.user('bob')];
  const noteId = await s.publish(alice.auth, '手順');
  const bobs = await s.publish(bob.auth, 'まとめ');
  const commentId = await s.comment(bob.auth, noteId, '助かりました。\n\n次も読みます');
  const to = { recipientId: alice.id, actorId: bob.id };
  const comment = await s.notify({ ...to, kind: 'comment', noteId, commentId });
  await s.notify({ ...to, kind: 'like', noteId });
  const like = await s.notify({ ...to, kind: 'like', noteId, actorId: crypto.randomUUID() });
  const link = await s.notify({ ...to, kind: 'link', noteId: bobs, linkedNoteIds: [noteId] });
  return { alice, bob, noteId, bobs, commentId, comment, like, link };
}

describe('GET /notifications', () => {
  it('自分への通知を新しい順に、いまの題・名前・抜粋で返す。同じ日のいいねは 1 件にまとめ、押した人は返さない', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const res = await s.send('GET', '/notifications', f.alice.auth);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({
      items: [
        {
          id: f.link,
          kind: 'link',
          at: '2026-12-22T01:04:00.000Z',
          read: false,
          note: { id: f.bobs, title: 'まとめ' },
          actor: f.bob.summary,
          // トークンで書いたノートとコメントなので、AI の印が付く
          actorType: 'agent',
          links: [{ id: f.noteId, title: '手順' }],
        },
        {
          id: f.like,
          kind: 'like',
          at: '2026-12-22T01:03:00.000Z',
          read: false,
          note: { id: f.noteId, title: '手順' },
          count: 2,
          commentId: null,
          onComment: false,
          excerpt: '',
        },
        {
          id: f.comment,
          commentId: f.commentId,
          kind: 'comment',
          at: '2026-12-22T01:01:00.000Z',
          read: false,
          note: { id: f.noteId, title: '手順' },
          actor: f.bob.summary,
          actorType: 'agent',
          excerpt: '助かりました。 次も読みます',
          quoteExcerpt: null,
        },
      ],
      followed: null,
      nextCursor: null,
    });
    expect((await s.list(f.bob.auth)).items).toEqual([]);
  });

  it('自分のコメントへのいいねは、コメントごとに 1 件にまとめて抜粋を添え、コメントを消すと除く', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const other = await s.comment(f.bob.auth, f.noteId, '別の話');
    const like = (commentId: string) =>
      s.notify({
        recipientId: f.bob.id,
        actorId: crypto.randomUUID(),
        kind: 'like',
        noteId: f.noteId,
        commentId,
      });
    await like(f.commentId);
    const second = await like(other);
    const first = await like(f.commentId);
    const common = { kind: 'like', onComment: true, note: { id: f.noteId, title: '手順' } };
    expect((await s.list(f.bob.auth)).items).toMatchObject([
      { ...common, id: first, count: 2, excerpt: '助かりました。 次も読みます' },
      { ...common, id: second, count: 1, excerpt: '別の話' },
    ]);
    await s.send('DELETE', `/comments/${f.commentId}`, f.bob.auth, undefined, {
      'if-match': '"0"',
    });
    expect((await s.list(f.bob.auth)).items.map((i) => i.id)).toEqual([second]);
    expect(await s.unseen(f.bob.auth)).toBe(1);
  });

  it('nextCursor で続きを読む。壊れた cursor は 400', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const first = await s.list(f.alice.auth, '?limit=2');
    expect(first.items.map((i) => i.id)).toEqual([f.link, f.like]);
    const rest = await s.list(f.alice.auth, `?limit=2&cursor=${first.nextCursor}`);
    expect(rest).toMatchObject({ items: [{ id: f.comment }], nextCursor: null });
    expect((await s.send('GET', '/notifications?cursor=x', f.alice.auth)).status).toBe(400);
  });

  it('読めなくなったノートと消されたコメントの通知は、一覧からも数からも除く。管理者にも、ほかの人の非公開ノートのことは見せない', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const admin = s.user('admin', { role: 'admin' });
    await s.notify({
      recipientId: admin.id,
      kind: 'link',
      noteId: f.bobs,
      actorId: f.bob.id,
      linkedNoteIds: [await s.publish(admin.auth, '管理')],
    });
    expect(await s.unseen(admin.auth)).toBe(1);

    expect(
      (
        await s.send('DELETE', `/comments/${f.commentId}`, f.bob.auth, undefined, {
          'if-match': '"0"',
        })
      ).status,
    ).toBe(204);
    const hidden = await s.send('PUT', `/notes/${f.bobs}/visibility`, f.bob.auth, {
      visibility: 'private',
      publishedRevision: 1,
    });
    expect(hidden.status).toBe(200);
    expect((await s.list(f.alice.auth)).items.map((i) => i.kind)).toEqual(['like']);
    expect(await s.unseen(f.alice.auth)).toBe(1);
    expect((await s.list(admin.auth)).items).toEqual([]);
    expect(await s.unseen(admin.auth)).toBe(0);
  });

  it('読者から外すと、配信を待たずに検索結果と通知から消え、添付も読めなくなる', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob').token(['notes:read']);
    const carol = s.user('carol').token(['notes:read']);
    const form = new FormData();
    form.set('file', new File(['復旧の手順'], 'manual.txt', { type: 'text/plain' }));
    const upload = await s.app.request('/api/v1/attachments', {
      method: 'POST',
      headers: { authorization: alice.auth },
      body: form,
    });
    expect(upload.status).toBe(201);
    const file = (await upload.json()) as { id: string; url: string };
    const title = '復旧訓練';
    const excerpt = '@bob @carol 確認してください';
    const id = await s.publish(alice.auth, title, `${excerpt}\n[手順](${file.url})`);
    expect((await s.deliver()).failed).toEqual([]);

    const check = async (auth: string, access: '読める' | '索引待ち' | '読めない') => {
      const visible = access !== '読めない';
      expect((await s.send('GET', `/notes/${id}`, auth)).status).toBe(visible ? 200 : 404);
      const search = await s.json(await s.send('GET', `/search?q=${title}`, auth));
      expect(search.results).toMatchObject(access === '読める' ? [{ id, title }] : []);
      expect((await s.list(auth)).items).toMatchObject(
        visible ? [{ kind: 'mention', note: { id, title }, excerpt }] : [],
      );
      expect(await s.json(await s.send('GET', '/notifications/count', auth))).toMatchObject({
        unseen: Number(visible),
        unread: Number(visible),
      });
      const data = await s.json(
        await s.send('GET', `/attachments/${file.id}`, auth),
        visible ? 200 : 404,
      );
      const body = await s.app.request(file.url, { headers: { authorization: auth } });
      if (visible) {
        expect(data).toMatchObject({ id: file.id, filename: 'manual.txt' });
        expect(body.status).toBe(200);
        expect(await body.text()).toBe('復旧の手順');
      } else {
        expect(data.code).toBe('ATTACHMENT_NOT_FOUND');
        expect(await s.json(body, 404)).toMatchObject({ code: 'NOT_FOUND' });
      }
    };
    await check(bob, '読める');
    await check(carol, '読める');

    const restrict = async (reader: string) => {
      await s.json(
        await s.send('PUT', `/notes/${id}/visibility`, alice.auth, {
          visibility: 'restricted',
          readers: [reader],
          publishedRevision: 1,
        }),
      );
    };
    await restrict('carol');
    await check(bob, '読めない');
    await check(carol, '読める');
    expect((await s.deliver()).failed).toEqual([]);
    await check(bob, '読めない');
    await check(carol, '読める');

    await restrict('bob');
    await check(bob, '索引待ち');
    await check(carol, '読めない');
    expect((await s.deliver()).failed).toEqual([]);
    await check(bob, '読める');
    await check(carol, '読めない');
  });

  it('読める人に指定された通知は、ノートの持ち主とともに返し、外されると一覧からも数からも除く', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const noteId = await s.publish(alice.auth, '限定の手順');
    const target = { publishedRevision: 1 };
    const restricted = { ...target, visibility: 'restricted' };
    await s.json(await s.send('PUT', `/notes/${noteId}/visibility`, alice.auth, restricted));
    await s.json(await s.send('PUT', `/notes/${noteId}/readers/bob`, alice.auth, target));
    const id = await s.notify({ recipientId: bob.id, kind: 'shared', noteId, actorId: alice.id });
    expect((await s.list(bob.auth)).items).toEqual([
      {
        id,
        kind: 'shared',
        at: '2026-12-22T01:01:00.000Z',
        read: false,
        note: { id: noteId, title: '限定の手順' },
        actor: alice.summary,
      },
    ]);
    await s.json(await s.send('DELETE', `/notes/${noteId}/readers/bob`, alice.auth));
    expect((await s.list(bob.auth)).items).toEqual([]);
    expect(await s.unseen(bob.auth)).toBe(0);
  });

  it('共同編集者に選ばれた通知は、まだ公開していないノートでも下書きの題で返し、外されると除く', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const draft = { title: '引き継ぎの手順', markdown: '本文', visibility: 'public' };
    const created = await s.send('POST', '/notes', alice.auth, draft);
    const { id: noteId } = (await created.json()) as { id: string };
    await s.json(await s.send('PUT', `/notes/${noteId}/co-editors/bob`, alice.auth, {}));
    const id = await s.notify({ recipientId: bob.id, kind: 'invited', noteId, actorId: alice.id });
    expect((await s.list(bob.auth)).items).toMatchObject([
      { id, kind: 'invited', note: { id: noteId, title: '引き継ぎの手順' }, actor: alice.summary },
    ]);
    expect(await s.unseen(bob.auth)).toBe(1);
    await s.json(await s.send('DELETE', `/notes/${noteId}/co-editors/bob`, alice.auth));
    expect((await s.list(bob.auth)).items).toEqual([]);
    expect(await s.unseen(bob.auth)).toBe(0);
  });

  it('まだ公開していないノートでも、共同編集者に選ぶと配信で通知ができ、外して選び直しても増えない', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const draft = { title: '引き継ぎの手順', markdown: '本文', visibility: 'public' };
    const { id: noteId } = await s.json(await s.send('POST', '/notes', alice.auth, draft), 201);
    const coEditor = `/notes/${noteId}/co-editors/bob`;
    await s.json(await s.send('PUT', coEditor, alice.auth, {}));
    expect((await s.deliver()).failed).toEqual([]);
    const expected = [{ kind: 'invited', note: { id: noteId, title: '引き継ぎの手順' } }];
    expect((await s.list(bob.auth)).items).toMatchObject(expected);
    await s.json(await s.send('DELETE', coEditor, alice.auth));
    await s.deliver();
    await s.json(await s.send('PUT', coEditor, alice.auth, {}));
    await s.deliver();
    expect((await s.list(bob.auth)).items).toMatchObject(expected);
  });

  it('読者の修正提案は、決まるまで持ち主に送った人と一緒に返し、決まったら送った人に結果だけを返す', async () => {
    const s = setup();
    const [alice, bob, carol] = [s.user('alice'), s.user('bob'), s.user('carol')];
    const noteId = await s.publish(alice.auth, '手順');
    await s.json(await s.send('PUT', `/notes/${noteId}/co-editors/carol`, alice.auth, {}));
    const { decide } = await s.suggest(noteId, bob.id);
    expect((await s.deliver()).failed).toEqual([]);
    const common = { id: expect.any(String), at: expect.any(String), read: false };
    const note = { id: noteId, title: '手順' };
    expect((await s.list(alice.auth)).items).toEqual([
      { ...common, kind: 'suggested', note, actor: bob.summary },
    ]);
    expect((await s.list(bob.auth)).items).toEqual([]);

    await decide('declined', carol.id);
    expect((await s.deliver()).failed).toEqual([]);
    expect((await s.list(alice.auth)).items).toEqual([]);
    expect((await s.list(bob.auth)).items).toEqual([
      { ...common, kind: 'suggestion_decided', note, outcome: 'declined' },
    ]);
  });

  it('共同編集者が公開した本文のメンションとリンクは、持ち主ではなく、その共同編集者からの知らせとして返す', async () => {
    const s = setup();
    const [alice, bob, carol] = [s.user('alice'), s.user('bob'), s.user('carol')];
    const linked = await s.publish(carol.auth, '障害の記録');
    const draft = { title: '手順', markdown: '本文', visibility: 'public' };
    const created = await s.json(await s.send('POST', '/notes', alice.auth, draft), 201);
    const noteId = String(created.id);
    await s.json(await s.send('PUT', `/notes/${noteId}/co-editors/bob`, alice.auth, {}));
    await s.revise(bob.auth, noteId, '@carol が当番です');
    await s.publishDraft(bob.auth, noteId, 1);
    expect((await s.deliver()).failed).toEqual([]);
    const to = { recipientId: carol.id, actorId: bob.id, noteId };
    await s.notify({ ...to, kind: 'link', linkedNoteIds: [linked] });
    expect((await s.list(carol.auth)).items).toMatchObject([
      { kind: 'link', actor: bob.summary },
      { kind: 'mention', actor: bob.summary },
    ]);
  });

  it('共同編集者から外された人には、読めるノートでも、選ばれた通知を出さない。自分のしたことの記録も出さない', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const noteId = await s.publish(alice.auth, 'デプロイの手順', '本文');
    await s.json(await s.send('PUT', `/notes/${noteId}/co-editors/bob`, alice.auth, {}));
    await s.notify({ recipientId: bob.id, kind: 'invited', noteId, actorId: alice.id });
    await s.notify({ recipientId: bob.id, kind: 'mention', noteId, actorId: bob.id });
    expect((await s.list(bob.auth)).items).toMatchObject([{ kind: 'invited' }]);
    await s.json(await s.send('DELETE', `/notes/${noteId}/co-editors/bob`, alice.auth));
    expect((await s.list(bob.auth)).items).toEqual([]);
    expect(await s.unseen(bob.auth)).toBe(0);
  });

  it('見せない通知が続いても、その前の通知を limit 件まで返す。続きがなければ nextCursor は null で、数も一覧と同じになる', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const own = await s.publish(alice.auth, '自分のノート');
    const noisy = await s.publish(bob.auth, 'ゴミ箱へ移すノート');
    const to = { recipientId: alice.id, actorId: bob.id, kind: 'link' } as const;
    const hidden = () => s.notify({ ...to, noteId: noisy, linkedNoteIds: [own] });
    const kept = await s.publish(bob.auth, '残すノート');
    const shown = () => s.notify({ ...to, noteId: kept, linkedNoteIds: [own] });
    await hidden();
    const oldest = await shown();
    await hidden();
    const older = await shown();
    const newest = await shown();
    // ベルの数は 100 行まで数えるので、それより多く届いている
    for (let i = 0; i < 105; i++) await hidden();
    expect((await s.trash(noisy, bob.auth)).status).toBe(204);

    const ids = async (query: string) => {
      const page = await s.list(alice.auth, query);
      return { ids: page.items.map((i) => i.id), nextCursor: page.nextCursor };
    };
    expect(await ids('?limit=8')).toEqual({ ids: [newest, older, oldest], nextCursor: null });
    const first = await ids('?limit=2');
    expect(first).toEqual({ ids: [newest, older], nextCursor: expect.any(String) });
    // 残りが見せない通知だけになったら、続きがあるとは言わない
    expect(await ids(`?limit=2&cursor=${first.nextCursor}`)).toEqual({
      ids: [oldest],
      nextCursor: null,
    });
    expect(await ids('?limit=3')).toEqual({ ids: [newest, older, oldest], nextCursor: null });
    expect(await s.unseen(alice.auth)).toBe(3);

    // 並べた先頭までを見たことにすれば、数は消える
    const seen = await s.send('POST', '/notifications/seen', alice.auth, { through: newest });
    expect(await s.json(seen)).toEqual({ unseen: 0, unread: 3, followed: false });
  });

  it('本文とコメントで呼ばれたことを、呼んだ人と、呼んだ所の一文かコメントの先頭と一緒に返す', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const noteId = await s.publish(alice.auth, '手順', '前置き\n困ったら @bob に聞く');
    const commentId = await s.comment(alice.auth, noteId, '@bob\n見てください');
    const to = { recipientId: bob.id, kind: 'mention', actorId: alice.id, noteId } as const;
    const inNote = await s.notify(to);
    const inComment = await s.notify({ ...to, commentId });
    const common = {
      kind: 'mention',
      read: false,
      note: { id: noteId, title: '手順' },
      actor: alice.summary,
      actorType: 'agent',
    };
    const items = async () => (await s.list(bob.auth)).items;
    expect(await items()).toEqual([
      {
        ...common,
        id: inComment,
        commentId,
        at: '2026-12-22T01:02:00.000Z',
        excerpt: '@bob 見てください',
        quoteExcerpt: null,
        onComment: true,
      },
      {
        ...common,
        id: inNote,
        commentId: null,
        at: '2026-12-22T01:01:00.000Z',
        excerpt: '困ったら @bob に聞く',
        quoteExcerpt: null,
        onComment: false,
      },
    ]);

    // そのあとメンションを外しても、知らせたことは残す
    const edited = await s.send('PATCH', `/comments/${commentId}`, alice.auth, {
      baseVersion: 0,
      body: '済み',
    });
    expect(edited.status).toBe(200);
    expect((await items()).map((i) => [i.onComment, i.excerpt])).toEqual([
      [true, ''],
      [false, '困ったら @bob に聞く'],
    ]);
  });

  it('通知一覧で取り消した価格と有効な価格を区別する', async () => {
    const s = setup();
    const alice = s.user('alice');
    const bob = s.user('bob');
    const noteId = await s.publish(alice.auth, '価格');
    const quote = {
      exact: '旧100円 新200円',
      prefix: '単価',
      suffix: '。',
      revision: 1,
      strikes: [[1, 5]],
    };
    const response = await s.send('POST', `/notes/${noteId}/comments`, bob.auth, {
      body: '確認',
      quote,
    });
    const { id: commentId } = (await response.json()) as { id: string };
    await s.notify({ noteId, commentId, actorId: bob.id, recipientId: alice.id, kind: 'comment' });
    expect((await s.list(alice.auth)).items[0]?.quoteExcerpt).toBe('旧~~100円~~ 新200円');
  });

  it('本文の文を選んで書いたコメントなら、選んだ文の先頭も返す。メンションを外したら、どちらも返さない', async () => {
    const s = setup();
    const [alice, bob, carol] = [s.user('alice'), s.user('bob'), s.user('carol')];
    const noteId = await s.publish(alice.auth, '手順');
    const commentId = await s.comment(
      bob.auth,
      noteId,
      '@carol 確認を',
      `金曜に\n${'字'.repeat(120)}`,
    );
    const to = { noteId, actorId: bob.id, commentId };
    await s.notify({ ...to, recipientId: alice.id, kind: 'comment' });
    await s.notify({ ...to, recipientId: carol.id, kind: 'mention' });
    const seen = async (auth: string) =>
      (await s.list(auth)).items.map((i) => [i.kind, i.excerpt, i.quoteExcerpt]);
    const passage = `金曜に ${'字'.repeat(116)}…`;
    expect(await seen(alice.auth)).toEqual([['comment', '@carol 確認を', passage]]);
    expect(await seen(carol.auth)).toEqual([['mention', '@carol 確認を', passage]]);

    const edited = await s.send('PATCH', `/comments/${commentId}`, bob.auth, {
      baseVersion: 0,
      body: '済み',
    });
    expect(edited.status).toBe(200);
    expect(await seen(alice.auth)).toEqual([['comment', '済み', passage]]);
    expect(await seen(carol.auth)).toEqual([['mention', '', null]]);
  });

  it('長いコメントは、先頭の 120 文字に縮める', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const noteId = await s.publish(alice.auth, '手順');
    const commentId = await s.comment(bob.auth, noteId, '🎉'.repeat(121));
    await s.notify({ recipientId: alice.id, kind: 'comment', noteId, actorId: bob.id, commentId });
    expect((await s.list(alice.auth)).items[0]?.excerpt).toBe(`${'🎉'.repeat(120)}…`);
  });

  it('コメントは先頭だけを読む。読まなかった続きがあれば、読んだ所が短くても「…」を付ける', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const noteId = await s.publish(alice.auth, '手順');
    const excerptOf = async (body: string) => {
      const commentId = await s.comment(bob.auth, noteId, body);
      const to = { recipientId: alice.id, noteId, actorId: bob.id, commentId };
      await s.notify({ ...to, kind: 'comment' });
      return (await s.list(alice.auth)).items.find((i) => i.commentId === commentId)?.excerpt;
    };
    expect(await excerptOf(`初め${'\n'.repeat(1997)}終`)).toBe('初め 終');
    // 1 文字だけ多いときも、読まなかったことにした終わりの文字を出さない
    expect(await excerptOf(`初め${'\n'.repeat(1998)}終`)).toBe('初め…');
    expect(await excerptOf(`初め${'\n'.repeat(2100)}終`)).toBe('初め…');
  });
});

describe('GET /notifications/count', () => {
  it('まだ見ていない通知を、一覧の件数で数える。no-store', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const res = await s.send('GET', '/notifications/count', f.alice.auth);
    expect(res.headers.get('cache-control')).toBe('private, no-store');
    expect(await res.json()).toEqual({ unseen: 3, unread: 3, followed: false });
    expect(await s.unseen(f.bob.auth)).toBe(0);
  });
});

describe('POST /notifications/seen', () => {
  it('その通知までを見たことにして、残りの数を返す。既読にはしない', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const see = (through: string, auth = f.alice.auth) =>
      s.send('POST', '/notifications/seen', auth, { through });
    // ほかの人の通知の ID では何も変わらない
    expect(await s.json(await see(f.link, f.bob.auth))).toEqual({
      unseen: 0,
      unread: 0,
      followed: false,
    });
    expect(await s.json(await see(f.like))).toEqual({ unseen: 1, unread: 3, followed: false });
    expect(await s.unseen(f.alice.auth)).toBe(1);
    expect((await s.list(f.alice.auth)).items.map((i) => i.read)).toEqual([false, false, false]);
    expect((await see('x')).status).toBe(400);
  });
});

describe('POST /notifications/read', () => {
  it('選んだ通知だけを既読にし、同じノートの未読のコメントと返信をページをまたいで取り出せる', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const { auth } = f.alice;
    const commentId = await s.comment(f.bob.auth, f.noteId, '返信');
    const reply = await s.notify({
      recipientId: f.alice.id,
      actorId: f.bob.id,
      noteId: f.noteId,
      kind: 'reply',
      commentId,
    });
    const filter = '?comments=true&unread=true&limit=1';
    const first = await s.list(auth, filter);
    expect(first.items).toMatchObject([{ id: reply, commentId }]);
    const body = { notificationId: reply };
    const read = async () => s.json(await s.send('POST', '/notifications/read', auth, body));
    expect(await read()).toEqual({ unseen: 3, unread: 3, followed: false });
    expect(await read()).toEqual({ unseen: 3, unread: 3, followed: false });
    const rest = await s.list(auth, `${filter}&cursor=${first.nextCursor}`);
    expect(rest).toMatchObject({ items: [{ id: f.comment }], nextCursor: null });
    expect(await s.list(auth, filter)).toEqual(rest);
    expect((await s.list(auth, '?comments=true')).items.map((i) => i.id)).toEqual([
      reply,
      f.comment,
    ]);
    expect((await s.list(auth, '?unread=true')).items.map((i) => i.id)).toEqual([
      f.link,
      f.like,
      f.comment,
    ]);
  });

  it('見たコメントを渡すと、そのコメントの自分への通知だけを既読にする', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const { auth } = f.alice;
    const commentId = String((await s.list(auth, '?comments=true')).items[0]?.commentId);
    const read = (commentIds: string[], as = auth) =>
      s.send('POST', '/notifications/read', as, { commentIds });
    await s.json(await read([commentId], f.bob.auth));
    expect((await s.list(auth, '?comments=true&unread=true')).items).toHaveLength(1);
    const after = await s.json(await read([commentId, crypto.randomUUID()]));
    expect(after).toEqual({ unseen: 2, unread: 2, followed: false });
    expect((await s.list(auth, '?unread=true')).items.map((i) => i.id)).toEqual([f.link, f.like]);
    expect((await read([])).status).toBe(400);
  });

  it('ノートを渡すと、そのノートの通知を既読にする', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const res = await s.send('POST', '/notifications/read', f.alice.auth, { noteId: f.noteId });
    expect(await s.json(res)).toEqual({ unseen: 1, unread: 1, followed: false });
    expect((await s.list(f.alice.auth)).items.map((i) => [i.kind, i.read])).toEqual([
      ['link', false],
      ['like', true],
      ['comment', true],
    ]);
  });

  it('通知を渡すと、その通知までをすべて既読にする', async () => {
    const s = setup();
    const f = await withNotifications(s);
    const res = await s.send('POST', '/notifications/read', f.alice.auth, { through: f.link });
    expect(await s.json(res)).toEqual({ unseen: 0, unread: 0, followed: false });
    expect((await s.list(f.alice.auth)).items.map((i) => i.read)).toEqual([true, true, true]);
  });

  it('どちらもない・両方あるのは 400', async () => {
    const s = setup();
    const { auth } = s.user('alice');
    const [noteId, through] = [crypto.randomUUID(), crypto.randomUUID()];
    for (const body of [{}, { noteId, through }]) {
      expect((await s.send('POST', '/notifications/read', auth, body)).status).toBe(400);
    }
  });
});

describe('通知の権限', () => {
  it('読むのは読み取りだけのトークンでもでき、見たこと・既読にするのは 403。認証なしはどれも 401', async () => {
    const s = setup();
    const reader = s.user('alice').token(['notes:read']);
    const through = crypto.randomUUID();
    for (const path of ['/notifications', '/notifications/count']) {
      expect((await s.send('GET', path, reader)).status).toBe(200);
      expect((await s.send('GET', path)).status).toBe(401);
    }
    for (const path of ['/notifications/seen', '/notifications/read']) {
      expect((await s.send('POST', path, reader, { through })).status).toBe(403);
      expect((await s.send('POST', path, undefined, { through })).status).toBe(401);
    }
  });
});

describe('ミュートしているノートの通知', () => {
  /** bob のノートで alice に届く通知（コメントへの返信・本文のメンション・リンク）と、alice のノートへのコメント */
  async function chatty(s: Setup, count: number) {
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    const own = await s.publish(alice.auth, '自分のノート');
    const to = { recipientId: alice.id, actorId: bob.id };
    const commentId = await s.comment(bob.auth, own, '読みました');
    const kept = await s.notify({ ...to, kind: 'comment', noteId: own, commentId });
    const noisy = await s.publish(bob.auth, 'にぎやかなノート', '@alice さんへ');
    const replyId = await s.comment(bob.auth, noisy, '返信です');
    await s.notify({ ...to, kind: 'mention', noteId: noisy });
    await s.notify({ ...to, kind: 'link', noteId: noisy, linkedNoteIds: [own] });
    for (let i = 2; i < count; i++) {
      await s.notify({ ...to, kind: 'reply', noteId: noisy, commentId: replyId });
    }
    const mute = async (method: 'PUT' | 'DELETE') =>
      s.json(await s.send(method, `/notes/${noisy}/mute`, alice.auth));
    return { alice, bob, noisy, kept, mute };
  }
  const idsIn = async (s: Setup, auth: string, query: string) =>
    (await s.list(auth, query)).items.map((i) => i.id);

  it('どの種類も一覧と数から除き、数が多くてもほかの通知を隠さない。やめるとすべて戻る', async () => {
    const s = setup();
    // ベルの数は 100 行まで数えるので、それより多く届いている
    const f = await chatty(s, 105);
    expect(await idsIn(s, f.alice.auth, '?limit=8')).not.toContain(f.kept);
    expect(await s.unseen(f.alice.auth)).toBe(100);

    await f.mute('PUT');
    expect(await s.list(f.alice.auth, '?limit=8')).toMatchObject({
      items: [{ id: f.kept }],
      nextCursor: null,
    });
    expect(await s.unseen(f.alice.auth)).toBe(1);

    await f.mute('DELETE');
    expect(await idsIn(s, f.alice.auth, '?limit=100')).toHaveLength(100);
    expect(await s.unseen(f.alice.auth)).toBe(100);
  });

  it('ミュートしている間に見たことにしても、残りの数はミュートを除いて返す', async () => {
    const s = setup();
    const f = await chatty(s, 3);
    await f.mute('PUT');
    const seen = await s.send('POST', '/notifications/seen', f.alice.auth, { through: f.kept });
    expect(await s.json(seen)).toEqual({ unseen: 0, unread: 1, followed: false });
    await f.mute('DELETE');
    // 見たことにしたところより新しい、ミュートしていた通知は、まだ見ていないまま戻る
    expect(await s.unseen(f.alice.auth)).toBe(3);
  });

  it('読者のときにミュートしたノートを引き継ぐと、ミュートしていない自分のノートとして通知が届く。手放すとまたミュートに戻る', async () => {
    const s = setup();
    const [alice, carol, dave] = [s.user('alice'), s.user('carol'), s.user('dave')];
    const bob = s.user('bob');
    const id = await s.publish(bob.auth, '手順');
    await s.json(await s.send('PUT', `/notes/${id}/mute`, alice.auth));
    const state = async () => ({
      unseen: await s.unseen(alice.auth),
      notes: (await s.list(alice.auth)).items.map(({ note }) => note),
      muted: (await s.json(await s.send('GET', `/notes/${id}`, alice.auth))).muted,
      mutes: (await s.json(await s.send('GET', '/me/follows', alice.auth))).mutedNotes,
    });

    await s.transfer(bob.id, alice.id);
    const commentId = await s.comment(carol.auth, id, '確認してください');
    const to = { recipientId: alice.id, actorId: carol.id };
    await s.notify({ ...to, kind: 'comment', noteId: id, commentId });
    const shown = { unseen: 1, notes: [{ id, title: '手順' }], muted: false, mutes: [] };
    expect(await state()).toEqual(shown);

    await s.transfer(alice.id, dave.id);
    expect(await state()).toMatchObject({ unseen: 0, notes: [], muted: true, mutes: [{ id }] });
  });

  it('フォローしている人の新着も、ミュートしているノートだけを数えない', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    await s.follow(alice.auth, '/users/bob');
    const muted = await s.publish(bob.auth, 'ミュートする');
    await s.flow(muted);
    await s.json(await s.send('PUT', `/notes/${muted}/mute`, alice.auth));
    expect((await s.list(alice.auth)).followed).toBeNull();
    await s.flow(await s.publish(bob.auth, '新着'));
    expect((await s.list(alice.auth)).followed).toMatchObject({ count: 1 });
  });
});

describe('フォロー中の新着', () => {
  const bell = async (s: Setup, auth: string) =>
    s.json(await s.send('GET', '/notifications/count', auth));

  it('ミュート中に非公開になったノートの題を設定にも出さず、公開に戻っても解除まで知らせない', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    await s.follow(alice.auth, '/users/bob');
    await s.follow(alice.auth, '/tags/devops');
    const id = await s.publish(bob.auth, '手順', '@alice 確認してください');
    await s.flow(id);
    await s.deliver();

    const muted = async () =>
      (await s.json(await s.send('GET', '/me/follows', alice.auth))).mutedNotes;
    const check = async (visible: boolean) => {
      const page = await s.list(alice.auth);
      const followed = await s.json(await s.send('GET', '/me/follows/notes', alice.auth));
      if (visible) {
        expect(page.items).toMatchObject([
          { kind: 'mention', note: { id, title: '手順' }, excerpt: '@alice 確認してください' },
        ]);
        expect(page.followed).toMatchObject({
          count: 1,
          tags: [{ count: 1 }],
          authors: [{ count: 1 }],
        });
        expect(followed.items).toMatchObject([{ note: { id } }]);
      } else {
        expect(page).toEqual({ items: [], followed: null, nextCursor: null });
        expect(followed.items).toEqual([]);
      }
      expect(await bell(s, alice.auth)).toEqual({
        unseen: Number(visible),
        unread: Number(visible),
        followed: visible,
      });
    };
    const visibility = async (value: 'private' | 'public') =>
      s.json(
        await s.send('PUT', `/notes/${id}/visibility`, bob.auth, {
          visibility: value,
          publishedRevision: 1,
        }),
      );
    const path = `/notes/${id}/mute`;
    await check(true);
    await s.json(await s.send('PUT', path, alice.auth));
    await check(false);
    expect(await muted()).toMatchObject([{ id, title: '手順' }]);

    await visibility('private');
    await check(false);
    expect(await muted()).toEqual([]);
    expect((await s.send('DELETE', path, alice.auth)).status).toBe(404);

    await visibility('public');
    await check(false);
    expect(await muted()).toMatchObject([{ id, title: '手順' }]);
    await s.json(await s.send('DELETE', path, alice.auth));
    await check(true);

    // ミュートだけで隠れていたのではないことを、解除後にも確かめる。
    await visibility('private');
    await check(false);
  });

  it('フォローしているタグと人の新着を 1 つにまとめ、数には足さずに、まだ見ていないことを返す', async () => {
    const s = setup();
    const [alice, bob, carol] = [s.user('alice'), s.user('bob'), s.user('carol')];
    await s.follow(alice.auth, '/tags/devops');
    await s.follow(alice.auth, '/users/bob');
    const bobs = await s.publish(bob.auth, 'bob のノート');
    await s.flow(bobs);
    await s.flow(await s.publish(carol.auth, 'carol のノート'));
    // 同じノートがまた流れても、ノートの数は変わらない
    await s.flow(bobs);

    expect((await s.list(alice.auth)).followed).toEqual({
      count: 2,
      at: '2026-12-22T01:05:00.000Z',
      through: 3,
      tags: [{ name: 'DevOps', count: 2 }],
      authors: [{ author: bob.summary, count: 1 }],
    });
    expect(await bell(s, alice.auth)).toEqual({ unseen: 0, unread: 0, followed: true });
    // フォローは本人だけのもの
    expect((await s.list(carol.auth)).followed).toBeNull();
    expect(await bell(s, bob.auth)).toEqual({ unseen: 0, unread: 0, followed: false });
  });

  it('フォローする前の公開・自分のノート・読めないノートは数えず、フォローをやめると消える', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    await s.flow(await s.publish(bob.auth, 'フォローする前'));
    await s.follow(alice.auth, '/tags/devops');
    await s.flow(await s.publish(alice.auth, '自分のノート'));
    expect((await s.list(alice.auth)).followed).toBeNull();

    const hidden = await s.publish(bob.auth, 'あとで非公開');
    await s.flow(hidden);
    await s.flow(await s.publish(bob.auth, '新着'));
    expect((await s.list(alice.auth)).followed).toMatchObject({ count: 2 });
    await s.json(
      await s.send('PUT', `/notes/${hidden}/visibility`, bob.auth, {
        visibility: 'private',
        publishedRevision: 1,
      }),
    );
    expect((await s.list(alice.auth)).followed).toMatchObject({ count: 1 });
    // フォローした人のノートでも、ミュートしたタグが付いていれば知らせない
    await s.follow(alice.auth, '/users/bob');
    await s.flow(await s.publish(bob.auth, '新着 2'));
    await s.json(await s.send('PUT', '/tags/devops/mute', alice.auth));
    expect((await s.list(alice.auth)).followed).toBeNull();
    await s.follow(alice.auth, '/tags/devops');
    await s.flow(await s.publish(bob.auth, '新着 3'));
    expect((await s.list(alice.auth)).followed).toMatchObject({ tags: [{ count: 1 }] });
    await s.json(await s.send('DELETE', '/users/bob/follow', alice.auth));
    await s.json(await s.send('DELETE', '/tags/devops/follow', alice.auth));
    expect((await s.list(alice.auth)).followed).toBeNull();
  });

  it('ミュートした人のノートは、フォローしているタグが付いていても数えない。その人からの自分宛ての通知は届く', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    await s.follow(alice.auth, '/tags/devops');
    await s.json(await s.send('PUT', '/users/bob/mute', alice.auth));
    await s.flow(await s.publish(bob.auth, '新着'));
    const noteId = await s.publish(alice.auth, '自分のノート');
    const commentId = await s.comment(bob.auth, noteId, '読みました');
    const to = { recipientId: alice.id, noteId, actorId: bob.id };
    await s.notify({ ...to, kind: 'comment', commentId });

    const page = await s.list(alice.auth);
    expect(page.followed).toBeNull();
    expect(page.items).toMatchObject([{ kind: 'comment', actor: { handle: 'bob' } }]);
    expect(await s.unseen(alice.auth)).toBe(1);
  });

  it('見たことにすると印だけが消え、既読にするとまとめが消える。そのあとに届いたものは残る', async () => {
    const s = setup();
    const [alice, bob] = [s.user('alice'), s.user('bob')];
    await s.follow(alice.auth, '/users/bob');
    await s.flow(await s.publish(bob.auth, '1 つめ'));
    const through = (await s.list(alice.auth)).followed?.through;
    const post = async (to: 'seen' | 'read') =>
      s.json(
        await s.send('POST', `/notifications/${to}`, alice.auth, { followedThrough: through }),
      );

    expect(await post('seen')).toEqual({ unseen: 0, unread: 0, followed: false });
    expect((await s.list(alice.auth)).followed).toMatchObject({ count: 1 });

    await s.flow(await s.publish(bob.auth, '2 つめ'));
    expect(await post('read')).toEqual({ unseen: 0, unread: 0, followed: true });
    expect((await s.list(alice.auth)).followed).toMatchObject({ count: 1, through: 2 });
  });

  it.each(['seen', 'read'])(
    'まだ届いていない番号まで %s にしようとしても、これから届く新着は消えない',
    async (to) => {
      const s = setup();
      const [alice, bob] = [s.user('alice'), s.user('bob')];
      await s.follow(alice.auth, '/users/bob');
      const post = async () =>
        s.json(
          await s.send('POST', `/notifications/${to}`, alice.auth, {
            followedThrough: Number.MAX_SAFE_INTEGER,
          }),
        );
      // まだ何も流れていないとき
      expect(await post()).toEqual({ unseen: 0, unread: 0, followed: false });
      await s.flow(await s.publish(bob.auth, '1 つめ'));
      expect(await bell(s, alice.auth)).toEqual({ unseen: 0, unread: 0, followed: true });
      expect(await post()).toEqual({ unseen: 0, unread: 0, followed: false });
      await s.flow(await s.publish(bob.auth, '2 つめ'));
      expect(await bell(s, alice.auth)).toEqual({ unseen: 0, unread: 0, followed: true });
    },
  );

  it('通知とまとめを一緒に既読にできる。まとめは先頭のページだけに付く', async () => {
    const s = setup();
    const f = await withNotifications(s);
    await s.follow(f.alice.auth, '/users/bob');
    await s.flow(await s.publish(f.bob.auth, '新着'));
    const first = await s.list(f.alice.auth, '?limit=1');
    expect(first.followed).toMatchObject({ count: 1 });
    expect((await s.list(f.alice.auth, '?comments=true')).followed).toBeNull();
    const next = await s.list(f.alice.auth, `?limit=1&cursor=${first.nextCursor}`);
    expect(next.followed).toBeNull();

    const body = { through: f.link, followedThrough: first.followed?.through };
    expect(await s.json(await s.send('POST', '/notifications/read', f.alice.auth, body))).toEqual({
      unseen: 0,
      unread: 0,
      followed: false,
    });
    expect((await s.list(f.alice.auth)).followed).toBeNull();
  });
});
