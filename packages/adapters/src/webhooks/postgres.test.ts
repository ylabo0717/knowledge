import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe } from 'vitest';
import { PostgresAuditLogRepository, PostgresUserRepository } from '../users/postgres.js';
import { describeWebhookRepository } from './contract.js';
import { PostgresWebhookRepository } from './postgres.js';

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

  describeWebhookRepository('postgres', async () => {
    await testDb.db.delete(schema.webhooks);
    await testDb.db.delete(schema.auditLogs);
    const admin = await new PostgresUserRepository(testDb.db).signIn(
      `admin-${crypto.randomUUID()}@example.com`,
      new Date('2026-12-23T09:00:00+09:00'),
    );
    return {
      repository: new PostgresWebhookRepository(testDb.db),
      auditLogs: new PostgresAuditLogRepository(testDb.db),
      adminId: admin.id,
    };
  });
});
