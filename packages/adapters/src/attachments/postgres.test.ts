import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresEventOutbox } from '../outbox/postgres.js';
import { PostgresStorageCleanupRepository } from '../storage-cleanups/postgres.js';
import { describeAttachmentRepository } from './contract.js';
import { PostgresAttachmentRepository } from './postgres.js';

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

  describeAttachmentRepository('postgres', async () => {
    // アップロードした人は users を外部キーにするので、先に作る
    const uploaderId = uuidV7Ids.newId();
    await testDb.db.insert(schema.users).values({
      id: uploaderId,
      email: `${uploaderId}@example.com`,
      handle: `user-${uploaderId}`,
      displayName: 'テスト 太郎',
    });
    await testDb.db.delete(schema.outboxEvents);
    await testDb.db.delete(schema.storageCleanups);
    return {
      repository: new PostgresAttachmentRepository(testDb.db),
      uploaderId,
      outbox: new PostgresEventOutbox(testDb.db),
      cleanups: new PostgresStorageCleanupRepository(testDb.db),
    };
  });
});
