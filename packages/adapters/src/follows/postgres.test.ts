import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { describeFollowRepository } from './contract.js';
import { PostgresFollowRepository } from './postgres.js';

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

  describeFollowRepository('postgres', async () => {
    await testDb.db.delete(schema.tagFollows);
    await testDb.db.delete(schema.authorFollows);
    await testDb.db.delete(schema.noteMutes);
    return {
      repository: new PostgresFollowRepository(testDb.db),
      addUser: async ({ displayName, disabled = false }) => {
        const id = uuidV7Ids.newId();
        const handle = `user-${id}`;
        await testDb.db.insert(schema.users).values({
          id,
          email: `${handle}@example.com`,
          handle,
          displayName,
          status: disabled ? 'disabled' : 'active',
        });
        return { id, handle, displayName, disabled };
      },
      rename: async (id, displayName) => {
        await testDb.db.update(schema.users).set({ displayName }).where(eq(schema.users.id, id));
      },
    };
  });
});
