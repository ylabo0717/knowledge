import type { BookCreationResult, BookUpdateResult, NoteOwner } from '@knowledge/core';
import { createDb, type Db, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresNoteRepository } from '../notes/postgres.js';
import { describeBookRepository, publishChapter } from './contract.js';
import { PostgresBookRepository } from './postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;
  /** 同時に届いた書き込みを確かめるため、並べて流せる接続（testDb.db は接続が 1 本で、順に流れてしまう） */
  let pool: ReturnType<typeof createDb>;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
    pool = createDb(testDb.url);
  });

  afterAll(async () => {
    await pool?.close();
    await testDb?.drop();
  });

  async function insertUser(): Promise<NoteOwner> {
    const id = uuidV7Ids.newId();
    const handle = `user-${id}`;
    await testDb.db
      .insert(schema.users)
      .values({ id, email: `${handle}@example.com`, handle, displayName: 'テスト 太郎' });
    return { id, handle, displayName: 'テスト 太郎', disabled: false };
  }

  async function blocked(tx: Pick<Db, 'execute'>, pending: Promise<unknown>) {
    let done = false;
    const finish = () => {
      done = true;
    };
    pending.then(finish, finish);
    const deadline = AbortSignal.timeout(10000);
    // 相手が実際にこの接続を待つまで、先の書き込みを確定しない。
    while (!done) {
      deadline.throwIfAborted();
      const waiting = await tx.execute(
        sql`select pid from pg_stat_activity where datname=current_database() and pg_backend_pid()=any(pg_blocking_pids(pid))`,
      );
      if (waiting.length) return;
    }
    throw new Error('ロックの解除を待たずに保存が終わった');
  }

  const at = new Date('2026-12-01T12:00:00Z');
  const content = {
    title: '輪読',
    emoji: null,
    description: '',
    visibility: 'public' as const,
  };

  async function prepareChapter() {
    const db = testDb.db;
    const writer = await insertUser();
    const id = await publishChapter(new PostgresNoteRepository(db), writer.id, 'public');
    const revision = uuidV7Ids.newId();
    await db.insert(schema.noteRevisions).values({
      number: 2,
      id: revision,
      noteId: id,
      title: '教材',
      body: '改訂',
      authorId: writer.id,
      authorType: 'human',
      trigger: 'idle',
      startedAt: at,
      endedAt: at,
      createdAt: at,
      charsAdded: 2,
      charsRemoved: 2,
    });
    return { id, revision };
  }

  it('同じ鍵での送り直しを待つ間に章の改訂が確定しても、先に作った本を返す', async () => {
    const owner = await insertUser();
    const repo = new PostgresBookRepository(testDb.db);
    const { id: chapter, revision } = await prepareChapter();
    const bookId = uuidV7Ids.newId();
    const idempotency = { key: 'k', fingerprint: 'same' };
    let pending: Promise<BookCreationResult> | undefined;
    await pool.db.transaction(async (tx) => {
      // 先の作成と改訂の両方を未確定にし、送り直しがどちらの行を先に見ても待つ状態を作る。
      await tx.insert(schema.books).values({
        ...content,
        ownerId: owner.id,
        id: bookId,
        idempotencyKey: idempotency.key,
        idempotencyFingerprint: idempotency.fingerprint,
      });
      await tx.insert(schema.bookNotes).values({ bookId, noteId: chapter, position: 0 });
      expect(await repo.findByIdempotencyKey(owner.id, idempotency.key)).toBeNull();
      await tx
        .update(schema.notes)
        .set({ publishedRevisionId: revision })
        .where(eq(schema.notes.id, chapter));
      pending = repo.create(
        {
          ...content,
          ownerId: owner.id,
          id: uuidV7Ids.newId(),
          at,
          outline: [{ kind: 'note', id: chapter }],
          idempotency,
        },
        { viewerId: owner.id, revisions: new Map([[chapter, 1]]) },
      );
      await blocked(tx, pending);
    });
    expect(await pending).toMatchObject({
      kind: 'exists',
      book: { id: bookId },
      fingerprint: idempotency.fingerprint,
    });
    const page = await repo.list({ readableBy: owner.id, author: owner.handle, limit: 2 });
    expect(page.books.map((b) => b.id)).toEqual([bookId]);
  });

  it('追加を待つ間に改訂が先に確定したら本は変えず、選び直した版で追加できる', async () => {
    const owner = await insertUser();
    const { id, revision } = await prepareChapter();
    const bookId = uuidV7Ids.newId();
    const repo = new PostgresBookRepository(testDb.db);
    await repo.create({
      ...content,
      outline: [],
      id: bookId,
      ownerId: owner.id,
      at,
      idempotency: null,
    });
    const save = (revision: number) =>
      repo.update(bookId, 1, { ...content, outline: [{ kind: 'note', id }] }, at, {
        viewerId: owner.id,
        revisions: new Map([[id, revision]]),
      });
    let pending: Promise<BookUpdateResult> | undefined;
    await pool.db.transaction(async (tx) => {
      await tx
        .update(schema.notes)
        .set({ publishedRevisionId: revision })
        .where(eq(schema.notes.id, id));
      pending = save(1);
      await blocked(tx, pending);
    });
    expect(await pending).toEqual({ kind: 'notes_unavailable', noteIds: [id] });
    expect(await repo.findById(bookId)).toMatchObject({ version: 1, outline: [] });
    expect(await save(2)).toMatchObject({
      kind: 'updated',
      book: { version: 2, outline: [{ kind: 'note', id }] },
    });
  });

  describeBookRepository('postgres', async () => {
    await testDb.db.delete(schema.books);
    return {
      repository: new PostgresBookRepository(pool.db),
      notes: new PostgresNoteRepository(testDb.db),
      alice: await insertUser(),
      bob: await insertUser(),
    };
  });
});
