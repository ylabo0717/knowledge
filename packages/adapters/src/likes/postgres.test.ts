import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe } from 'vitest';
import { PostgresEventOutbox } from '../outbox/postgres.js';
import { describeLikeRepository } from './contract.js';
import { PostgresLikeRepository } from './postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  describeLikeRepository('postgres', async () => {
    await testDb.db.delete(schema.likes);
    await testDb.db.delete(schema.outboxEvents);
    return {
      repository: new PostgresLikeRepository(testDb.db),
      outbox: new PostgresEventOutbox(testDb.db),
    };
  });
});
