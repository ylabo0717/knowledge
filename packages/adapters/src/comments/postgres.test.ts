import type { CommentAddResult, NewComment, NoteOwner } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresEventOutbox } from '../outbox/postgres.js';
import { describeCommentRepository } from './contract.js';
import { PostgresCommentRepository } from './postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;
  /** 同時に届いた投稿を確かめるため、書き込みを並べて流せる接続（testDb.db は接続が 1 本で、順に流れてしまう） */
  let pool: ReturnType<typeof createDb>;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
    pool = createDb(testDb.url);
  });

  afterAll(async () => {
    await pool?.close();
    await testDb?.drop();
  });

  /** コメントを書く人を users に作る。書いた人は users から引くので、外部キーはないが行は要る */
  async function insertUser(status: 'active' | 'disabled' = 'active'): Promise<NoteOwner> {
    const id = uuidV7Ids.newId();
    const handle = `user-${id}`;
    await testDb.db
      .insert(schema.users)
      .values({ id, email: `${handle}@example.com`, handle, displayName: 'テスト 太郎', status });
    return { id, handle, displayName: 'テスト 太郎', disabled: status === 'disabled' };
  }

  describeCommentRepository('postgres', async () => {
    await testDb.db.delete(schema.outboxEvents);
    return {
      repository: new PostgresCommentRepository(pool.db),
      author: await insertUser(),
      other: await insertUser(),
      retired: await insertUser('disabled'),
      outbox: new PostgresEventOutbox(testDb.db),
    };
  });

  it('返信先のコメントを、ノートの完全な削除が消している途中なら、その終わりを待って parent_gone を返す', async () => {
    const author = await insertUser();
    const repository = new PostgresCommentRepository(pool.db);
    const [noteId, parentId] = [uuidV7Ids.newId(), uuidV7Ids.newId()];
    const comment = (id: string, over: Partial<NewComment> = {}): NewComment => ({
      id,
      noteId,
      parentId: null,
      authorId: author.id,
      authorType: 'human',
      body: '本文',
      html: '<p>本文</p>',
      mentionedUserIds: [],
      quote: null,
      at: new Date('2026-12-24T10:00:00.000+09:00'),
      idempotency: null,
      ...over,
    });
    await repository.add(comment(parentId));
    const gate = createDb(testDb.url);
    let replying: Promise<CommentAddResult> | undefined;
    try {
      await gate.db.transaction(async (tx) => {
        await tx.delete(schema.comments).where(eq(schema.comments.noteId, noteId));
        ({ finished: replying } = await testDb.untilQueued(() =>
          repository.add(comment(uuidV7Ids.newId(), { parentId })),
        ));
      });
      expect(await replying).toEqual({ kind: 'parent_gone' });
    } finally {
      await gate.close();
    }
  });
});
