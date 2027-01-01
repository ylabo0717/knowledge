import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe } from 'vitest';
import { PostgresStorageCleanupRepository } from '../storage-cleanups/postgres.js';
import { describeLinkCardRepository } from './contract.js';
import { PostgresLinkCardRepository } from './postgres.js';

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

  describeLinkCardRepository('postgres', async () => {
    await testDb.db.delete(schema.noteLinkCards);
    await testDb.db.delete(schema.linkCards);
    await testDb.db.delete(schema.storageCleanups);
    return {
      repository: new PostgresLinkCardRepository(testDb.db),
      cleanups: new PostgresStorageCleanupRepository(testDb.db),
    };
  });
});
