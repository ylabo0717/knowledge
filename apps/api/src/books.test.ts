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
import type { book } from '@knowledge/contract';
import type { TokenScope } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import { createApp } from './app.js';
import { seenTarget, trashDraft } from './testing.js';

type Book = z.output<typeof book>;

let now = new Date('2026-12-15T10:00:00+09:00');

/** ログインのセッションの Cookie の名前 */
const SESSION_COOKIE = '__Host-knowledge-session';

/** 認証の値を要求のヘッダーにする。Cookie（セッション）ならそのまま、それ以外は Authorization（トークン） */
const credential = (auth: string): Record<string, string> =>
  auth.startsWith(`${SESSION_COOKIE}=`) ? { cookie: auth } : { authorization: auth };

/** メモリーに持つ依存で API を組み立てる。ユーザーとトークンは発行の API がまだないので、テストから直接書く */
function setup() {
  const users = new MemoryUserRepository();
  const tokens = new MemoryApiTokenRepository(users);
  const sessions = new MemorySessionRepository(users);
  const notes = new MemoryNoteRepository(users);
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
    books: new MemoryBookRepository(users, notes),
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

  /** ノートを作って公開し、その ID を返す */
  const createPublished = async (auth: string, visibility: 'public' | 'private' = 'public') => {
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

  const setVisibility = async (auth: string, id: string, visibility: 'public' | 'private') => {
    const res = await send('PUT', `/notes/${id}/visibility`, auth, {
      visibility,
      publishedRevision: 1,
    });
    expect(res.status).toBe(200);
  };

  const createBook = async (auth: string, body: Record<string, unknown>): Promise<Book> => {
    const res = await send('POST', '/books', auth, body);
    expect(res.status).toBe(201);
    return res.json();
  };

  return { trash, user, send, createPublished, setVisibility, createBook };
}

describe('本（/books）', () => {
  it('選んだ公開版が違えば作成も追加もせず、選び直した後も目次に版は固定しない', async () => {
    const { user, createPublished, createBook, send } = setup();
    const owner = user('owner').token();
    const id = await createPublished(user('writer').token());
    const body = (revision: number) => ({
      title: '輪読',
      outline: [{ kind: 'note', id, revision }],
    });
    expect((await send('POST', '/books', owner, body(2))).status).toBe(422);
    const book = await createBook(owner, { title: '仮題' });
    const save = (revision: number) =>
      send('PATCH', `/books/${book.id}`, owner, body(revision), { 'if-match': '1' });
    expect((await save(2)).status).toBe(422);
    expect(await (await send('GET', `/books/${book.id}`, owner)).json()).toMatchObject({
      version: 1,
      title: '仮題',
      outline: [],
    });
    const saved = await save(1);
    expect(saved.status).toBe(200);
    expect((await saved.json()).outline).toEqual([{ kind: 'note', id }]);
    expect((await send('POST', '/books', owner, body(0))).status).toBe(400);
  });

  it('ほかの人のノートも混ぜて読む順に並べ、作った人は取り出せる。省いた項目は既定の値になる', async () => {
    const { user, createPublished, createBook, send } = setup();
    const [alice, bob] = [await user('alice').session(), user('bob').token()];
    const [mine, theirs] = [await createPublished(alice), await createPublished(bob)];
    const created = await createBook(alice, { title: ' はじめに読む本 ', noteIds: [theirs, mine] });
    expect(created).toMatchObject({
      title: 'はじめに読む本',
      emoji: null,
      description: '',
      visibility: 'private',
      author: { handle: 'alice' },
      version: 1,
      noteCount: 2,
      noteIds: [theirs, mine],
    });
    expect(created.notes.map((n) => [n.id, n.author.handle])).toEqual([
      [theirs, 'bob'],
      [mine, 'alice'],
    ]);
    const got = await send('GET', `/books/${created.id}`, alice);
    expect(got.status).toBe(200);
    expect(await got.json()).toEqual(created);
  });

  it('非公開の本は、ほかの人には取得・更新・削除とも 404 で、一覧にも出ない', async () => {
    const { user, createBook, send } = setup();
    const [alice, bob] = [user('alice').token(), user('bob').token()];
    const { id } = await createBook(alice, { title: '書きかけ' });
    for (const res of [
      await send('GET', `/books/${id}`, bob),
      await send('PATCH', `/books/${id}`, bob, { title: 'x' }, { 'if-match': '1' }),
      await send('DELETE', `/books/${id}`, bob, undefined, { 'if-match': '1' }),
    ]) {
      expect(res.status).toBe(404);
      expect(await res.json()).toMatchObject({ code: 'BOOK_NOT_FOUND' });
    }
    expect(await (await send('GET', '/books', bob)).json()).toEqual({
      books: [],
      nextCursor: null,
    });
  });

  it('公開の本はだれでも読めるが、更新と削除は作った人だけ（403）。管理者でもできない', async () => {
    const { user, createBook, send } = setup();
    const [alice, admin] = [
      user('alice').token(),
      await user('admin', { role: 'admin' }).session(),
    ];
    const { id } = await createBook(alice, { title: '公開の本', visibility: 'public' });
    expect((await send('GET', `/books/${id}`, admin)).status).toBe(200);
    const patched = await send('PATCH', `/books/${id}`, admin, { title: 'x' }, { 'if-match': '1' });
    expect(patched.status).toBe(403);
    expect(
      (await send('DELETE', `/books/${id}`, admin, undefined, { 'if-match': '1' })).status,
    ).toBe(403);
    expect(
      (await send('DELETE', `/books/${id}`, alice, undefined, { 'if-match': '1' })).status,
    ).toBe(204);
    expect((await send('GET', `/books/${id}`, alice)).status).toBe(404);
  });

  it('確認後に公開した本は古い確認では消せず、読者にも目次が残る', async () => {
    const { user, createPublished, createBook, send } = setup();
    const alice = user('alice').token();
    const bob = user('bob').token();
    const note = await createPublished(alice);
    const { id } = await createBook(alice, {
      title: '輪読会',
      visibility: 'private',
      noteIds: [note],
    });
    const path = `/books/${id}`;
    const old = { 'if-match': '"1"' };
    expect((await send('PATCH', path, alice, { visibility: 'public' }, old)).status).toBe(200);
    expect((await send('DELETE', path, alice, undefined, old)).status).toBe(409);
    expect((await send('DELETE', path, alice)).status).toBe(428);
    expect(await (await send('GET', path, bob)).json()).toMatchObject({
      version: 2,
      notes: [{ id: note }],
    });
    expect((await send('DELETE', path, alice, undefined, { 'if-match': '"2"' })).status).toBe(204);
    expect((await send('GET', `/notes/${note}`, bob)).status).toBe(200);
  });

  it('ノートを入れた本だけに絞れる。読めないノートで絞ると、入れた本があっても 0 件にして、あることを知らせない', async () => {
    const { user, createPublished, createBook, setVisibility, send } = setup();
    const [alice, bob] = [user('alice').token(), user('bob').token()];
    const [note, other] = [await createPublished(bob), await createPublished(bob)];
    const holding = await createBook(alice, {
      title: '入れた本',
      visibility: 'public',
      noteIds: [note],
    });
    await createBook(alice, { title: 'ほかの本', visibility: 'public', noteIds: [other] });
    const idsFor = async (auth: string, noteId: string) => {
      const res = await send('GET', `/books?note=${noteId}`, auth);
      expect(res.status).toBe(200);
      return ((await res.json()) as { books: Book[] }).books.map((b) => b.id);
    };
    expect(await idsFor(bob, note)).toEqual([holding.id]);
    expect(await idsFor(bob, 'not-a-note')).toEqual([]);
    await setVisibility(bob, note, 'private');
    expect(await idsFor(bob, note)).toEqual([holding.id]);
    expect(await idsFor(alice, note)).toEqual([]);
  });

  it('題か紹介文の言葉で探せる。空白で区切ったどの語も含む本を返し、literal なら続けて含む本だけ。語が多すぎれば 400', async () => {
    const { user, createBook, send } = setup();
    const [alice, bob] = [user('alice').token(), user('bob').token()];
    const both = await createBook(alice, {
      title: '障害対応の本',
      description: '当番になったら読む',
      visibility: 'public',
    });
    const joined = await createBook(alice, { title: '当番 障害の本', visibility: 'public' });
    await createBook(alice, { title: '障害と当番（書きかけ）' });
    const found = async (params: Record<string, string>) => {
      const res = await send('GET', `/books?${new URLSearchParams(params)}`, bob);
      expect(res.status).toBe(200);
      return ((await res.json()) as { books: Book[] }).books.map((b) => b.id).toSorted();
    };
    expect(await found({ q: '当番　障害' })).toEqual([both.id, joined.id].toSorted());
    expect(await found({ q: '当番 障害', match: 'literal' })).toEqual([joined.id]);
    expect(await found({ q: '当番 予算' })).toEqual([]);
    const tooMany = new URLSearchParams({ q: 'a b c d e f g h i' });
    expect((await send('GET', `/books?${tooMany}`, bob)).status).toBe(400);
    // 番号の語は、ノートの検索と同じく番号全体で照合する。partial なら途中にも一致する
    const numbered = await createBook(alice, { title: 'ERR_420 の本', visibility: 'public' });
    expect(await found({ q: 'ERR_42' })).toEqual([]);
    expect(await found({ q: 'ERR_42', match: 'partial' })).toEqual([numbered.id]);
  });

  it('読めなくなったノートは、読めない人の本に出さず、あることも知らせない。戻れば元の場所に並ぶ', async () => {
    const { trash, user, createPublished, createBook, setVisibility, send } = setup();
    const [alice, bob, carol] = [
      user('alice').token(),
      user('bob').token(),
      await user('carol', { role: 'admin' }).session(),
    ];
    const [first, hidden, last] = [
      await createPublished(alice),
      await createPublished(bob),
      await createPublished(alice),
    ];
    const noteIds = [first, hidden, last];
    const { id } = await createBook(alice, { title: '本', visibility: 'public', noteIds });
    const seenBy = async (auth: string) => {
      const book: Book = await (await send('GET', `/books/${id}`, auth)).json();
      const list: { books: Book[] } = await (await send('GET', '/books', auth)).json();
      expect(list.books.map((b) => b.noteCount)).toEqual([book.noteCount]);
      return { notes: book.notes.map((n) => n.id), noteCount: book.noteCount, ids: book.noteIds };
    };
    await setVisibility(bob, hidden, 'private');
    // 作った人にだけ、入れたノートの並びを返す
    expect(await seenBy(alice)).toEqual({ notes: [first, last], noteCount: 2, ids: noteIds });
    expect(await seenBy(carol)).toEqual({ notes: [first, last], noteCount: 2, ids: null });
    // 書いた本人には読めるので出す
    expect(await seenBy(bob)).toEqual({ notes: noteIds, noteCount: 3, ids: null });
    await setVisibility(bob, hidden, 'public');
    expect(await seenBy(carol)).toEqual({ notes: noteIds, noteCount: 3, ids: null });
    await trash(hidden, bob);
    expect(await seenBy(bob)).toEqual({ notes: [first, last], noteCount: 2, ids: null });
  });

  it('一般の読者には、空の本も非公開ノートだけの本も一覧と目次で 0 件になる', async () => {
    const { user, createPublished, createBook, send } = setup();
    const owner = user('alice').token();
    const reader = user('bob').token();
    const hidden = await createPublished(owner, 'private');
    for (const noteIds of [[], [hidden]]) {
      const { id } = await createBook(owner, { title: '手順', visibility: 'public', noteIds });
      const book: Book = await (await send('GET', `/books/${id}`, reader)).json();
      expect(book).toMatchObject({
        noteCount: 0,
        notes: [],
        headings: [],
        noteIds: null,
        outline: null,
      });
    }
    const list: { books: Book[] } = await (await send('GET', '/books', reader)).json();
    expect(list.books.map((book) => book.noteCount)).toEqual([0, 0]);
  });

  describe('見出し', () => {
    const heading = (title: string) => ({ kind: 'heading' as const, title });
    const entry = (id: string) => ({ kind: 'note' as const, id });

    /** alice の公開の本に、alice の公開ノートを outline の番号の所に入れたもの */
    async function withBook(outline: (number | string)[]) {
      const api = setup();
      const alice = api.user('alice').token();
      const notes: string[] = [];
      for (let i = 0; i < 4; i += 1) notes.push(await api.createPublished(alice));
      const id = (i: number) => notes[i] ?? '';
      const built = outline.map((e) => (typeof e === 'string' ? heading(e) : entry(id(e))));
      const book = await api.createBook(alice, {
        title: '本',
        visibility: 'public',
        outline: built,
      });
      const patch = async (body: Record<string, unknown>, version = 1): Promise<Book> => {
        const headers = { 'if-match': String(version) };
        const res = await api.send('PATCH', `/books/${book.id}`, alice, body, headers);
        expect(res.status).toBe(200);
        return res.json();
      };
      /** 応答の outline を、ノートの番号と見出しの題で書いたもの */
      const orderOf = ({ outline: entries }: Book) =>
        entries?.map((e) => (e.kind === 'heading' ? e.title : notes.indexOf(e.id)));
      return { ...api, alice, notes, id, book, built, patch, orderOf };
    }

    it('並びの途中に入れた見出しを、すぐ下に出るノートを添えて全員に返す。並び全体は作った人にだけ返す', async () => {
      const s = await withBook([0, ' 準備 ', 1, 2, '実行', 3]);
      const outline = [0, '準備', 1, 2, '実行', 3];
      expect(s.orderOf(s.book)).toEqual(outline);
      expect(s.book).toMatchObject({ noteIds: s.notes, noteCount: 4 });
      const headings = [
        { title: '準備', noteId: s.id(1) },
        { title: '実行', noteId: s.id(3) },
      ];
      expect(s.book.headings).toEqual(headings);
      const bob = s.user('bob').token();
      const seen: Book = await (await s.send('GET', `/books/${s.book.id}`, bob)).json();
      expect(seen).toMatchObject({ headings, outline: null, noteIds: null });
    });

    it('下のノートがどれも読めない見出しは、読めない人に題も知らせない。ノートが戻れば出る', async () => {
      const api = setup();
      const [alice, bob, carol] = ['alice', 'bob', 'carol'].map((name) => api.user(name).token());
      if (!alice || !bob || !carol) throw new Error('ユーザーがいない');
      const [mine, theirs] = [await api.createPublished(alice), await api.createPublished(bob)];
      const outline = [heading('秘密の計画'), entry(theirs), heading('手順'), entry(mine)];
      const { id } = await api.createBook(alice, { title: '本', visibility: 'public', outline });
      const seenBy = async (auth: string): Promise<Book> =>
        (await api.send('GET', `/books/${id}`, auth)).json();
      const both = [
        { title: '秘密の計画', noteId: theirs },
        { title: '手順', noteId: mine },
      ];
      await api.setVisibility(bob, theirs, 'private');
      expect(JSON.stringify(await seenBy(carol))).not.toContain('秘密の計画');
      expect((await seenBy(carol)).headings).toEqual(both.slice(1));
      expect((await seenBy(bob)).headings).toEqual(both);
      // 作った人も自分の読めないノートの見出しは目次に出ないが、編集する並びには残る
      expect(await seenBy(alice)).toMatchObject({ headings: both.slice(1), outline });
      await api.setVisibility(bob, theirs, 'public');
      expect((await seenBy(carol)).headings).toEqual(both);
    });

    it('続いた見出しは、すぐ下にノートのある最後の 1 つだけを出す。最後の空の見出しと、同じ名前の見出しも保存に残る', async () => {
      const s = await withBook(['空', '準備', 0, '準備', 1, 'あとで書く']);
      expect(s.orderOf(s.book)).toEqual(['空', '準備', 0, '準備', 1, 'あとで書く']);
      expect(s.book.headings).toEqual([
        { title: '準備', noteId: s.id(0) },
        { title: '準備', noteId: s.id(1) },
      ]);
      const swapped = await s.patch({ outline: s.built.toReversed() });
      expect(s.orderOf(swapped)).toEqual(['あとで書く', 1, '準備', 0, '準備', '空']);
    });

    it('見出しだけの本も作れる', async () => {
      const s = await withBook(['準備', '実行']);
      expect(s.orderOf(s.book)).toEqual(['準備', '実行']);
      expect(s.book).toMatchObject({ noteIds: [], notes: [], headings: [], noteCount: 0 });
    });

    it.each([
      ['並べ替え', [2, 1, 0], ['次', 2, 1, '前', 0, '末尾']],
      ['外す', [1, 2], ['前', 1, '次', 2, '末尾']],
      ['前の見出しのノートをすべて外す', [2], ['前', '次', 2, '末尾']],
      ['後ろの見出しのノートをすべて外す', [0, 1], ['前', 0, 1, '次', '末尾']],
      ['最後に足す', [0, 1, 2, 3], ['前', 0, 1, '次', 2, '末尾', 3]],
      ['全部入れ替え', [3], ['前', '次', '末尾', 3]],
      ['全部外す', [], ['前', '次', '末尾']],
    ])(
      '見出しを知らないクライアントが noteIds だけを送っても、見出しを残す（%s）',
      async (_, noteIds, expected) => {
        const s = await withBook(['前', 0, 1, '次', 2, '末尾']);
        const updated = await s.patch({ noteIds: noteIds.map(s.id) });
        expect(s.orderOf(updated)).toEqual(expected);
        expect(updated.noteIds).toEqual(noteIds.map(s.id));
        // 並びを送らない更新でも残る
        expect(s.orderOf(await s.patch({ title: '直した題' }, 2))).toEqual(expected);
      },
    );

    it('同じ Idempotency-Key で送り直しても 1 冊だけ。見出しが違えば中身の違う要求として断る', async () => {
      const { user, send } = setup();
      const alice = user('alice').token();
      const create = (title: string) =>
        send(
          'POST',
          '/books',
          alice,
          { title: '本', outline: [heading(title)] },
          { 'idempotency-key': 'k' },
        );
      const first: Book = await (await create('準備')).json();
      const again = await create('準備');
      expect(again.status).toBe(201);
      expect(await again.json()).toEqual(first);
      expect((await create('実行')).status).toBe(422);
      const changed = { outline: [heading('直した')] };
      await send('PATCH', `/books/${first.id}`, alice, changed, { 'if-match': '1' });
      expect((await create('準備')).status).toBe(409);
    });

    it('入れられないノートは outline でも 422、空の見出し・多すぎる見出しとノート・重なり・noteIds との両方は 400', async () => {
      const { user, createBook, send } = setup();
      const alice = user('alice').token();
      const missing = crypto.randomUUID();
      const refused = await send('POST', '/books', alice, {
        title: '本',
        outline: [heading('準備'), entry(missing)],
      });
      expect(refused.status).toBe(422);
      expect(await refused.json()).toMatchObject({ data: { noteIds: [missing] } });
      const book = await createBook(alice, {
        title: '本',
        outline: Array.from({ length: 100 }, (_, i) => heading(`${i}`)),
      });
      for (const body of [
        { outline: [heading(' ')] },
        { outline: [heading('x'.repeat(201))] },
        { outline: Array.from({ length: 101 }, (_, i) => heading(`${i}`)) },
        { outline: Array.from({ length: 101 }, () => entry(crypto.randomUUID())) },
        { outline: [entry(missing), heading('準備'), entry(missing.toUpperCase())] },
        { outline: [], noteIds: [] },
      ]) {
        const created = await send('POST', '/books', alice, { title: '本', ...body });
        expect(created.status).toBe(400);
        const updated = await send('PATCH', `/books/${book.id}`, alice, body, { 'if-match': '1' });
        expect(updated.status).toBe(400);
      }
    });
  });

  it('自分が読めないノートと、まだ公開していないノートは入れられず、何も書かない', async () => {
    const { user, createPublished, createBook, send } = setup();
    const [alice, bob] = [user('alice').token(), user('bob').token()];
    const readable = await createPublished(alice);
    const secret = await createPublished(bob, 'private');
    const draft = await send('POST', '/notes', alice, { title: '下書き', markdown: '本文' });
    const { id: unpublished }: { id: string } = await draft.json();
    const missing = crypto.randomUUID();
    const refused = await send('POST', '/books', alice, {
      title: '本',
      noteIds: [secret, readable, unpublished, missing],
    });
    expect(refused.status).toBe(422);
    expect(await refused.json()).toMatchObject({
      code: 'BOOK_NOTES_UNAVAILABLE',
      data: { noteIds: [secret, unpublished, missing] },
    });
    const book = await createBook(alice, { title: '本', noteIds: [readable] });
    const patched = await send(
      'PATCH',
      `/books/${book.id}`,
      alice,
      { title: '直した題', noteIds: [secret, readable] },
      { 'if-match': '1' },
    );
    expect(patched.status).toBe(422);
    const { books }: { books: Book[] } = await (await send('GET', '/books', alice)).json();
    expect(books.map((b) => b.title)).toEqual(['本']);
  });

  it('更新は送った項目だけを変え、並べ替えても、いま読めないノートを残せる', async () => {
    const { user, createPublished, createBook, setVisibility, send } = setup();
    const [alice, bob] = [user('alice').token(), user('bob').token()];
    const [mine, theirs] = [await createPublished(alice), await createPublished(bob)];
    const book = await createBook(alice, { title: '本', emoji: '📘', noteIds: [mine, theirs] });
    await setVisibility(bob, theirs, 'private');
    const reordered = await send(
      'PATCH',
      `/books/${book.id}`,
      alice,
      // 大文字で書いても同じノート
      { noteIds: [theirs.toUpperCase(), mine] },
      { 'if-match': '"1"' },
    );
    expect(reordered.status).toBe(200);
    expect(await reordered.json()).toMatchObject({
      title: '本',
      emoji: '📘',
      version: 2,
      noteIds: [theirs, mine],
      noteCount: 1,
    });
    const cleared = await send(
      'PATCH',
      `/books/${book.id}`,
      alice,
      { emoji: null, visibility: 'public', description: '1 行目\r\n2 行目' },
      { 'if-match': '2' },
    );
    expect(await cleared.json()).toMatchObject({
      emoji: null,
      visibility: 'public',
      description: '1 行目\n2 行目',
      version: 3,
      noteIds: [theirs, mine],
    });
  });

  it('入れたノートが完全に消されても、見ていた並びのまま保存でき、作成の送り直しも先の本を返す', async () => {
    const { trash, user, createPublished, send } = setup();
    const [alice, bob] = [user('alice').token(), await user('bob').session()];
    const [mine, theirs] = [await createPublished(alice), await createPublished(bob)];
    const create = () =>
      send(
        'POST',
        '/books',
        alice,
        { title: '本', noteIds: [mine, theirs] },
        {
          'idempotency-key': 'k',
        },
      );
    const { id }: Book = await (await create()).json();
    await trash(theirs, bob);
    expect(
      (await send('DELETE', `/trash/${theirs}`, bob, undefined, { 'if-match': '1' })).status,
    ).toBe(204);
    const resent = await create();
    expect(resent.status).toBe(201);
    expect(await resent.json()).toMatchObject({ id, noteCount: 1 });
    const saved = await send(
      'PATCH',
      `/books/${id}`,
      alice,
      { noteIds: [theirs, mine] },
      { 'if-match': '1' },
    );
    expect(saved.status).toBe(200);
    expect(await saved.json()).toMatchObject({ noteCount: 1, noteIds: [theirs, mine] });
  });

  it('更新の If-Match がなければ 428、食い違えば 409 で、いまの本を添えて何も書かない', async () => {
    const { user, createBook, send } = setup();
    const alice = user('alice').token();
    const { id } = await createBook(alice, { title: '本' });
    const patch = (title: string, headers?: Record<string, string>) =>
      send('PATCH', `/books/${id}`, alice, { title }, headers);
    expect((await patch('x')).status).toBe(428);
    expect((await patch('先に直した題', { 'if-match': '1' })).status).toBe(200);
    const stale = await patch('あとから', { 'if-match': '1' });
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({
      code: 'CONFLICT',
      data: { current: { title: '先に直した題', version: 2 } },
    });
  });

  it('空の題・同じノートの重なり・上限を超えるノート・何もない更新は 400', async () => {
    const { user, createBook, send } = setup();
    const alice = user('alice').token();
    const noteId = crypto.randomUUID();
    const tooMany = Array.from({ length: 101 }, () => crypto.randomUUID());
    for (const body of [
      { title: ' ' },
      { title: '本', noteIds: [noteId, noteId.toUpperCase()] },
      { title: '本', noteIds: tooMany },
      { title: '本', visibility: 'restricted' },
    ]) {
      expect((await send('POST', '/books', alice, body)).status).toBe(400);
    }
    const { id } = await createBook(alice, { title: '本' });
    const empty = await send('PATCH', `/books/${id}`, alice, {}, { 'if-match': '1' });
    expect(empty.status).toBe(400);
  });

  it('同じ Idempotency-Key で送り直しても 1 冊だけ。入れたノートが読めなくなっていても先の本を返す', async () => {
    const { user, createPublished, setVisibility, send } = setup();
    const [alice, bob] = [user('alice').token(), user('bob').token()];
    const theirs = await createPublished(bob);
    const create = (title: string) =>
      send('POST', '/books', alice, { title, noteIds: [theirs] }, { 'idempotency-key': 'k' });
    const first: Book = await (await create('本')).json();
    await setVisibility(bob, theirs, 'private');
    const again = await create('本');
    expect(again.status).toBe(201);
    expect(await again.json()).toMatchObject({ id: first.id, version: 1 });
    const reused = await create('別の本');
    expect(reused.status).toBe(422);
    expect(await reused.json()).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    await send('PATCH', `/books/${first.id}`, alice, { title: '直した' }, { 'if-match': '1' });
    const changed = await create('本');
    expect(changed.status).toBe(409);
    expect(await changed.json()).toMatchObject({
      data: { current: { id: first.id, title: '直した', version: 2 } },
    });
  });

  it('一覧は更新した順に続きまで読め、作った人で絞れる。壊れた cursor は 400', async () => {
    const { user, createBook, send } = setup();
    const [alice, bob] = [user('alice').token(), user('bob').token()];
    for (const [i, auth] of [alice, bob, alice].entries()) {
      now = new Date(now.getTime() + 1000);
      await createBook(auth, { title: `本 ${i + 1}`, visibility: 'public' });
    }
    const list = async (query: string) => {
      const res = await send('GET', `/books${query}`, bob);
      const page: { books: Book[]; nextCursor: string | null } = await res.json();
      return { titles: page.books.map((b) => b.title), next: page.nextCursor };
    };
    const first = await list('?limit=2');
    expect(first.titles).toEqual(['本 3', '本 2']);
    expect(await list(`?limit=2&cursor=${first.next}`)).toEqual({ titles: ['本 1'], next: null });
    expect((await list('?author=alice')).titles).toEqual(['本 3', '本 1']);
    expect((await send('GET', '/books?cursor=x', bob)).status).toBe(400);
  });

  it('ログインしていなければ 401、読み取りだけのトークンでは書けない（403）', async () => {
    const { user, send } = setup();
    expect((await send('GET', '/books')).status).toBe(401);
    const reader = user('alice').token(['notes:read']);
    expect((await send('GET', '/books', reader)).status).toBe(200);
    expect((await send('POST', '/books', reader, { title: '本' })).status).toBe(403);
  });

  it('画面で読んだノートの印は、本人のログインだけに返す。読めないノートと、まとめて既読にしただけのノートは含めない', async () => {
    const { user, createPublished, setVisibility, createBook, send } = setup();
    const [owner, reader] = [user('owner'), user('reader')];
    const auth = owner.token();
    const own = await createPublished(auth);
    const [a, hidden, batched] = [
      await createPublished(auth),
      await createPublished(auth),
      await createPublished(auth),
    ];
    const noteIds = [a, hidden, batched, own];
    const { id } = await createBook(auth, { title: '手引き', visibility: 'public', noteIds });
    const [mine, theirs] = [await owner.session(), await reader.session()];
    const readsOf = async (session: string) => {
      const res = await send('GET', `/books/${id}/reads`, session);
      expect(res.status).toBe(200);
      const { noteIds } = await res.json();
      return noteIds.toSorted();
    };
    expect(await readsOf(theirs)).toEqual([]);
    for (const noteId of [hidden, a]) {
      expect((await send('POST', `/notes/${noteId}/views`, theirs, {})).status).toBe(204);
    }
    const batch = `/me/read-batches/${crypto.randomUUID()}`;
    const openedAt = new Date(now.getTime() + 1000).toISOString();
    const marked = await send('PUT', batch, theirs, { openedAt });
    // batched と own。目次に付けない既読が、本当に残っていることを確かめる
    expect(await marked.json()).toEqual({ count: 2 });
    expect(await readsOf(theirs)).toEqual([a, hidden].toSorted());
    await setVisibility(auth, hidden, 'private');
    expect(await readsOf(theirs)).toEqual([a]);

    await send('POST', `/notes/${own}/views`, mine, {});
    expect(await readsOf(mine)).toEqual([own]);

    const secret = await createBook(auth, { title: '非公開の本', noteIds });
    expect((await send('GET', `/books/${secret.id}/reads`, theirs)).status).toBe(404);
    expect((await send('GET', `/books/${id}/reads`, reader.token())).status).toBe(403);
  });
});
