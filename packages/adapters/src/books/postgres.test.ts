import type { BookUpdateResult, NoteOwner } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { describeBookRepository } from './contract.js';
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

  it('追加を待つ間に改訂が先に確定したら本は変えず、選び直した版で追加できる', async () => {
    const owner = await insertUser();
    const writer = await insertUser();
    const id = uuidV7Ids.newId();
    const bookId = uuidV7Ids.newId();
    const at = new Date('2026-12-01T12:00:00Z');
    const db = testDb.db;
    const { notes, noteRevisions } = schema;
    await db.insert(notes).values({
      id,
      ownerId: writer.id,
      visibility: 'public',
      createdByType: 'human',
      lastEditedByType: 'human',
    });
    const revisions = [1, 2].map((number) => ({
      number,
      id: uuidV7Ids.newId(),
      noteId: id,
      title: '教材',
      body: String(number),
      authorId: writer.id,
      authorType: 'human' as const,
      trigger: 'idle' as const,
      startedAt: at,
      endedAt: at,
      createdAt: at,
      charsAdded: 1,
      charsRemoved: 0,
    }));
    await db.insert(noteRevisions).values(revisions);
    await db.update(notes).set({ publishedRevisionId: revisions[0]?.id }).where(eq(notes.id, id));
    const repo = new PostgresBookRepository(db);
    const content = {
      title: '輪読',
      emoji: null,
      description: '',
      visibility: 'public' as const,
      outline: [],
    };
    await repo.create({ ...content, id: bookId, ownerId: owner.id, at, idempotency: null });
    const save = (revision: number) =>
      repo.update(bookId, 1, { ...content, outline: [{ kind: 'note', id }] }, at, {
        viewerId: owner.id,
        revisions: new Map([[id, revision]]),
      });
    let pending: Promise<BookUpdateResult> | undefined;
    await pool.db.transaction(async (tx) => {
      await tx.update(notes).set({ publishedRevisionId: revisions[1]?.id }).where(eq(notes.id, id));
      pending = save(1);
      let done = false;
      const finish = () => {
        done = true;
      };
      pending.then(finish, finish);
      const deadline = AbortSignal.timeout(10000);
      // この接続が実際に相手を待たせたことを確かめてから改訂を確定する。
      while (!done) {
        deadline.throwIfAborted();
        const waiting = await tx.execute(
          sql`select pid from pg_stat_activity where datname=current_database() and pg_backend_pid()=any(pg_blocking_pids(pid))`,
        );
        if (waiting.length) return;
      }
      throw new Error('改訂の確定を待たずに保存が終わった');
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
      alice: await insertUser(),
      bob: await insertUser(),
    };
  });
});
