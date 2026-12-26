import type { NoteOwner } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe } from 'vitest';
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

  describeBookRepository('postgres', async () => {
    await testDb.db.delete(schema.books);
    return {
      repository: new PostgresBookRepository(pool.db),
      alice: await insertUser(),
      bob: await insertUser(),
    };
  });
});
