import type { UsageEvent } from '@knowledge/core';
import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe } from 'vitest';
import { describeUsageEventRepository } from './contract.js';
import { PostgresUsageEventRepository } from './postgres.js';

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

  /** usage_events の行を、記録したときの形に戻す。その種類が持たない列は null なので除く */
  const recorded = async (): Promise<UsageEvent[]> => {
    const rows = await testDb.db.select().from(schema.usageEvents);
    return rows.map(({ id, userId, channel, day, kind, detail, createdAt: _, ...columns }) => {
      const own = Object.entries(columns).filter(([, value]) => value !== null);
      return {
        id,
        userId,
        channel,
        day,
        kind,
        ...(detail as object),
        ...Object.fromEntries(own),
      } as UsageEvent;
    });
  };

  describeUsageEventRepository('postgres', async () => {
    await testDb.db.delete(schema.usageEvents);
    return { repository: new PostgresUsageEventRepository(testDb.db), recorded };
  });
});
