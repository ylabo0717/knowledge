import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { describeOperationRequestRepository } from './contract.js';
import { PostgresOperationRequestRepository } from './postgres.js';

/** TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;
  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });
  afterAll(async () => {
    await testDb?.drop();
  });

  describeOperationRequestRepository('postgres', async () => ({
    repository: new PostgresOperationRequestRepository(testDb.db),
    insertToken: async () => {
      const userId = uuidV7Ids.newId();
      const tokenId = uuidV7Ids.newId();
      await testDb.db.insert(schema.users).values({
        id: userId,
        email: `${userId}@example.com`,
        handle: userId,
        displayName: 'alice',
      });
      await testDb.db
        .insert(schema.apiTokens)
        .values({ id: tokenId, userId, name: 'CI', tokenHash: tokenId, scopes: ['notes:read'] });
      return { userId, tokenId };
    },
    revoke: async ({ tokenId }) => {
      await testDb.db
        .update(schema.apiTokens)
        .set({ revokedAt: new Date('2026-12-31T10:00:30+09:00') })
        .where(eq(schema.apiTokens.id, tokenId));
    },
  }));
});
