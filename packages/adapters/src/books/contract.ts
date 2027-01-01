import type {
  Book,
  BookContent,
  BookEntry,
  BookRepository,
  NewBook,
  NoteOwner,
  NoteRepository,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { interleaveOnFindById } from '../testing/interleave.js';

/** 共通テストに渡すもの。ユーザーは認証のモジュールが持つので、用意する側が作る。create はテストごとに呼び、本のない状態で返す */
export interface BookRepositoryFixture {
  repository: BookRepository;
  notes: NoteRepository;
  alice: NoteOwner;
  bob: NoteOwner;
}

/** 本を作る人とは別の人が、章に使うノートの最初の版を確定する。 */
export async function publishChapter(
  notes: NoteRepository,
  ownerId: string,
  visibility: 'public' | 'private',
) {
  const id = crypto.randomUUID();
  const at = new Date('2026-12-01T00:00:00Z');
  await notes.create({
    id,
    ownerId,
    authorType: 'human',
    title: '教材',
    tags: [],
    emoji: null,
    aiGenerated: false,
    body: '本文',
    visibility,
    at,
    history: { kind: 'session' },
    events: [],
    idempotency: null,
    readerIds: [],
    attachmentWriters: [],
    inheritedWriterIds: [],
  });
  await notes.publish(id, () => ({
    kind: 'publish',
    publication: {
      revision: {
        id: crypto.randomUUID(),
        number: 1,
        authorId: ownerId,
        authorType: 'human',
        tokenId: null,
        startedAt: at,
        endedAt: at,
        charsAdded: 2,
        charsRemoved: 0,
        trigger: 'publish',
        agentRevision: null,
      },
      renderedHtml: '<p>本文</p>',
      excerpt: '本文',
      links: [],
      mentions: [],
      headings: [],
      feedWorthy: false,
      share: null,
      access: null,
      clearOutdated: false,
      at,
      lastFeedAt: null,
      events: [],
    },
  }));
  return id;
}

/**
 * 本の保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeBookRepository(name: string, create: () => Promise<BookRepositoryFixture>) {
  describe(`BookRepository: ${name}`, () => {
    const at = new Date('2026-12-25T10:00:00.123+09:00');
    const later = (ms: number) => new Date(at.getTime() + ms);
    const uuid = () => crypto.randomUUID();
    /** 小さい順に並ぶ ID */
    const ordered = (i: number) => `0193c000-0000-7000-8000-${String(i).padStart(12, '0')}`;

    const heading = (title: string): BookEntry => ({ kind: 'heading', title });
    const notes = (...ids: string[]): BookEntry[] => ids.map((id) => ({ kind: 'note', id }));

    const content = (over: Partial<BookContent> = {}): BookContent => ({
      title: '新しく入った人へ',
      emoji: '📘',
      description: '最初の1週間で読むもの',
      visibility: 'public',
      outline: [],
      ...over,
    });

    const add = async (f: BookRepositoryFixture, over: Partial<NewBook> = {}): Promise<Book> => {
      const result = await f.repository.create({
        ...content(),
        id: uuid(),
        ownerId: f.alice.id,
        at,
        idempotency: null,
        ...over,
      });
      if (result.kind !== 'created') throw new Error(result.kind);
      return result.book;
    };

    it('作った本を、入れたノートと見出しの順のまま返す。ない本と ID の形でない値は null', async () => {
      const f = await create();
      const id = uuid();
      // ID の順とは違う順
      const outline = [
        heading('準備'),
        ...notes(ordered(3), ordered(1)),
        heading('準備'),
        heading('"引用" と \\ と 😀'),
        ...notes(ordered(2)),
        heading('あとで書く'),
      ];
      const book = await add(f, { id, outline });
      expect(book).toEqual({
        ...content({ outline }),
        id,
        owner: f.alice,
        version: 1,
        createdAt: at,
        updatedAt: at,
      });
      expect(await f.repository.findById(id)).toEqual(book);
      expect(await f.repository.findById(uuid())).toBeNull();
      expect(await f.repository.findById('not-a-uuid')).toBeNull();
    });

    it('ブックマークした本とノートの組が合い、本が見える場合だけ題を返す', async () => {
      const f = await create();
      const [a, b, c] = [uuid(), uuid(), uuid()];
      const book = await add(f, { outline: notes(a, c) });
      const hidden = await add(f, { visibility: 'private', outline: notes(b) });
      const pairs = new Map([
        [a, book.id],
        [b, hidden.id],
        [c, hidden.id],
      ]);
      const expected = new Map([[a, { id: book.id, title: book.title }]]);
      expect(await f.repository.resumeChapters(uuid(), pairs)).toEqual(expected);
      expected.set(b, { id: hidden.id, title: hidden.title });
      expect(await f.repository.resumeChapters(f.alice.id, pairs)).toEqual(expected);
    });
    const unavailable = (note: string) => ({ kind: 'notes_unavailable', noteIds: [note] });
    const chapters = async () => {
      const f = await create();
      const chapter = await publishChapter(f.notes, f.bob.id, 'public');
      const hidden = await publishChapter(f.notes, f.bob.id, 'private');
      const selection = (id: string, revision: number) => ({
        viewerId: f.alice.id,
        revisions: new Map([[id, revision]]),
      });
      return { f, chapter, hidden, selection };
    };

    it('選んだ版を読めなければ本も鍵も残さず、同じ鍵での送り直しは章より先に確かめる', async () => {
      const { f, chapter, hidden, selection } = await chapters();
      const id = uuid();
      const idempotency = { key: 'create', fingerprint: 'first' };
      const save = (note: string, revision: number, bookId = id) =>
        f.repository.create(
          {
            ...content({ outline: notes(note) }),
            id: bookId,
            ownerId: f.alice.id,
            at,
            idempotency,
          },
          selection(note, revision),
        );
      expect(await save(hidden, 1)).toEqual(unavailable(hidden));
      expect(await save(chapter, 2)).toEqual(unavailable(chapter));
      expect(await f.repository.findById(id)).toBeNull();
      expect(await f.repository.findByIdempotencyKey(f.alice.id, idempotency.key)).toBeNull();
      const first = await save(chapter, 1);
      if (first.kind !== 'created') throw new Error(first.kind);
      expect(await save(chapter, 2, uuid())).toEqual({
        kind: 'exists',
        book: first.book,
        fingerprint: 'first',
      });
    });

    it('更新する本の競合や削除を先に確かめ、選んだ版を読めないときは題も並びも変えない', async () => {
      const { f, chapter, hidden, selection } = await chapters();
      const first = await add(f);
      const { id } = first;
      const update = (version: number, note: string, revision: number) =>
        f.repository.update(
          id,
          version,
          content({ title: '改訂', outline: notes(note) }),
          later(1000),
          selection(note, revision),
        );
      expect(await update(1, hidden, 1)).toEqual(unavailable(hidden));
      expect(await update(1, chapter, 2)).toEqual(unavailable(chapter));
      expect(await f.repository.findById(id)).toEqual(first);
      const next = await update(1, chapter, 1);
      expect(next).toMatchObject({ kind: 'updated', book: { version: 2, title: '改訂' } });
      expect(await update(1, chapter, 2)).toEqual({
        kind: 'stale',
        book: await f.repository.findById(id),
      });
      expect(await f.repository.delete(id, f.alice.id, 2)).toBe(true);
      expect(await update(2, hidden, 1)).toEqual({ kind: 'gone' });
    });

    it('同じ人が同じ Idempotency-Key で作っても 1 冊だけで、先の本のいまの内容と指紋を返す。ほかの人の同じ key は別', async () => {
      const f = await create();
      const idempotency = { key: 'k', fingerprint: 'first' };
      const first = await add(f, { idempotency });
      await f.repository.update(first.id, 1, content({ title: '直した題' }), later(1000));
      const again = await f.repository.create({
        ...content(),
        id: uuid(),
        ownerId: f.alice.id,
        at: later(2000),
        idempotency: { key: 'k', fingerprint: 'second' },
      });
      expect(again).toMatchObject({
        kind: 'exists',
        fingerprint: 'first',
        book: { id: first.id, title: '直した題', version: 2 },
      });
      const { fingerprint, book } =
        (await f.repository.findByIdempotencyKey(f.alice.id, 'k')) ?? {};
      expect([fingerprint, book?.id]).toEqual(['first', first.id]);
      expect(await f.repository.findByIdempotencyKey(f.bob.id, 'k')).toBeNull();
      expect((await add(f, { ownerId: f.bob.id, idempotency })).id).not.toBe(first.id);
    });

    it('同じ Idempotency-Key の作成が同時に届いても、作るのは 1 冊だけ', async () => {
      const f = await create();
      const results = await Promise.all(
        [uuid(), uuid(), uuid()].map((id) =>
          f.repository.create({
            ...content({ outline: notes(ordered(1)) }),
            id,
            ownerId: f.alice.id,
            at,
            idempotency: { key: 'k', fingerprint: 'same' },
          }),
        ),
      );
      expect(results.map((r) => r.kind).toSorted()).toEqual(['created', 'exists', 'exists']);
      const saved = results.filter((r) => r.kind !== 'notes_unavailable');
      expect(new Set(saved.map((r) => r.book.id)).size).toBe(1);
      expect(saved.map((r) => r.book.outline)).toEqual(results.map(() => notes(ordered(1))));
    });

    it('一覧は、公開の本と自分の本を、更新した日時の新しい順（同じなら ID の大きい順）に、続きも読めるように返す', async () => {
      const f = await create();
      const outline = [heading('準備'), ...notes(ordered(9), ordered(8))];
      await add(f, { id: ordered(1), outline });
      await add(f, { id: ordered(2), visibility: 'private' });
      await add(f, { id: ordered(3), at: later(1000), ownerId: f.bob.id });
      await add(f, { id: ordered(4), at: later(2000), ownerId: f.bob.id, visibility: 'private' });
      const list = (over = {}) => f.repository.list({ readableBy: f.alice.id, limit: 10, ...over });
      const first = await list({ limit: 2 });
      expect(first.books.map((b) => b.id)).toEqual([ordered(3), ordered(2)]);
      expect(first.next).toEqual({ updatedAt: at, id: ordered(2) });
      const second = await list({ limit: 2, after: first.next });
      expect(second.books.map((b) => [b.id, b.outline])).toEqual([[ordered(1), outline]]);
      expect(second.next).toBeNull();
      const ofBob = await list({ author: f.bob.handle });
      expect(ofBob.books.map((b) => b.id)).toEqual([ordered(3)]);
      expect((await list({ author: 'nobody' })).books).toEqual([]);
    });

    it('一覧を、ノートを入れた本に絞れる。作った人との組み合わせ、続きのページ、読めない本を除くことも同じ', async () => {
      const f = await create();
      const [note, other] = [ordered(9), ordered(8)];
      await add(f, { id: ordered(1), outline: notes(other, note) });
      await add(f, { id: ordered(2), outline: notes(other) });
      await add(f, { id: ordered(3), outline: notes(note), ownerId: f.bob.id });
      await add(f, {
        id: ordered(4),
        outline: notes(note),
        ownerId: f.bob.id,
        visibility: 'private',
      });
      const list = async (over = {}) => {
        const page = await f.repository.list({ readableBy: f.alice.id, note, limit: 10, ...over });
        return { ids: page.books.map((b) => b.id), next: page.next };
      };
      expect(await list()).toEqual({ ids: [ordered(3), ordered(1)], next: null });
      const first = await list({ limit: 1 });
      expect(first.ids).toEqual([ordered(3)]);
      expect(await list({ after: first.next })).toEqual({ ids: [ordered(1)], next: null });
      expect((await list({ author: f.alice.handle })).ids).toEqual([ordered(1)]);
    });

    it('一覧を、どの語も題か紹介文に含む本に絞れる。英字の大小と濁点の書き方は区別せず、記号はそのまま探す。読めない本を除くことと続きのページも同じ', async () => {
      const f = await create();
      await add(f, { id: ordered(1), title: 'API の手引き', description: '認証から始める' });
      // 濁点を分けて書いた題（NFD）
      await add(f, { id: ordered(2), title: 'デプロイの本'.normalize('NFD'), description: '' });
      await add(f, { id: ordered(3), title: '目標 50% の本', description: 'api の認証' });
      await add(f, {
        id: ordered(4),
        title: 'API の認証',
        ownerId: f.bob.id,
        visibility: 'private',
      });
      const list = async (terms: string[], over = {}) => {
        const page = await f.repository.list({ readableBy: f.alice.id, terms, limit: 10, ...over });
        return { ids: page.books.map((b) => b.id), next: page.next };
      };
      // 語ごとに、題と紹介文のどちらにあってもよい
      expect((await list(['Api', '認証'])).ids).toEqual([ordered(3), ordered(1)]);
      expect((await list(['API', '手引き', '認証'])).ids).toEqual([ordered(1)]);
      expect((await list(['デプロイ'])).ids).toEqual([ordered(2)]);
      expect((await list(['50%'])).ids).toEqual([ordered(3)]);
      expect((await list(['5_%'])).ids).toEqual([]);
      const first = await list(['認証'], { limit: 1 });
      expect(first.ids).toEqual([ordered(3)]);
      expect(await list(['認証'], { after: first.next })).toEqual({
        ids: [ordered(1)],
        next: null,
      });
    });

    it('wholeIdentifiers なら、語の識別子を識別子全体で照合する。省けば識別子の途中にも一致する', async () => {
      const f = await create();
      await add(f, { id: ordered(1), title: 'ERR_420 の対応' });
      await add(f, { id: ordered(2), title: '障害の対応', description: 'err_42 のとき' });
      const list = async (over: { wholeIdentifiers?: boolean }) =>
        (
          await f.repository.list({ readableBy: f.alice.id, terms: ['ERR_42'], limit: 10, ...over })
        ).books.map((b) => b.id);
      expect(await list({ wholeIdentifiers: true })).toEqual([ordered(2)]);
      expect((await list({})).toSorted()).toEqual([ordered(1), ordered(2)]);
    });

    it('更新は中身と並びを置き換えてバージョン番号を 1 上げる。番号が違えば何も書かず、いまの本を返す', async () => {
      const f = await create();
      const [n1, n2, n3] = [ordered(1), ordered(2), ordered(3)];
      const book = await add(f, { outline: [heading('前'), ...notes(n1, n2), heading('末尾')] });
      const next = content({
        title: '直した題',
        emoji: null,
        description: '',
        visibility: 'private',
        outline: [...notes(n3), heading('次'), ...notes(n2)],
      });
      const updated = await f.repository.update(book.id, 1, next, later(1000));
      const expected = { ...book, ...next, version: 2, updatedAt: later(1000) };
      expect(updated).toEqual({ kind: 'updated', book: expected });
      expect(await f.repository.update(book.id, 1, content(), later(2000))).toEqual({
        kind: 'stale',
        book: expected,
      });
      expect(await f.repository.findById(book.id)).toEqual(expected);
      expect(await f.repository.update(uuid(), 1, content(), at)).toEqual({ kind: 'gone' });
    });

    it('同じバージョン番号の更新が同時に届いたら、書くのは 1 つだけ', async () => {
      const f = await create();
      const book = await add(f, { outline: notes(ordered(1)) });
      const results = await Promise.all(
        [2, 3, 4].map((n) => {
          const outline = [heading(`${n}`), ...notes(ordered(n), ordered(1))];
          return f.repository.update(book.id, 1, content({ outline }), at);
        }),
      );
      expect(results.map((r) => r.kind).toSorted()).toEqual(['stale', 'stale', 'updated']);
      const winner = results.find((r) => r.kind === 'updated');
      expect(await f.repository.findById(book.id)).toEqual(winner?.book);
    });

    describe('書いたあとにほかの画面が同じ本を書き換えても、応答は自分が書いた本', () => {
      const mine = content({
        title: '自分の題',
        outline: [heading('自分の見出し'), ...notes(ordered(2), ordered(1))],
      });
      const theirs = content({ title: 'ほかの画面の題', outline: notes(ordered(3)) });

      it('作成', async () => {
        const f = await create();
        const id = uuid();
        interleaveOnFindById(f.repository, () => f.repository.update(id, 1, theirs, later(1000)));
        expect(await add(f, { id, ...mine })).toMatchObject({ ...mine, version: 1 });
      });

      it('更新', async () => {
        const f = await create();
        const { id } = await add(f);
        interleaveOnFindById(f.repository, () => f.repository.update(id, 2, theirs, later(2000)));
        expect(await f.repository.update(id, 1, mine, later(1000))).toMatchObject({
          kind: 'updated',
          book: { ...mine, version: 2, updatedAt: later(1000) },
        });
      });
    });

    it('消した本は読めない。ほかの本に入れた同じノートと見出しは残る', async () => {
      const f = await create();
      const outline = [heading('準備'), ...notes(ordered(1))];
      const [book, other] = [await add(f, { outline }), await add(f, { outline })];
      expect(await f.repository.delete(book.id, f.bob.id, book.version)).toBe(false);
      expect(await f.repository.delete(book.id, book.owner.id, book.version + 1)).toBe(false);
      expect(await f.repository.findById(book.id)).not.toBeNull();
      expect(await f.repository.delete(book.id, book.owner.id, book.version)).toBe(true);
      expect(await f.repository.delete(book.id, book.owner.id, book.version)).toBe(false);
      expect(await f.repository.findById(book.id)).toBeNull();
      expect((await f.repository.findById(other.id))?.outline).toEqual(outline);
    });
  });
}
