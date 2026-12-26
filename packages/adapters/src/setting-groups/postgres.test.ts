import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe } from 'vitest';
import { PostgresAuditLogRepository } from '../users/postgres.js';
import { describeSettingGroupRepository } from './contract.js';
import { PostgresSettingGroupRepository } from './postgres.js';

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

  describeSettingGroupRepository('postgres', async () => {
    await testDb.db.delete(schema.settingGroups);
    await testDb.db.delete(schema.auditLogs);
    return {
      repository: new PostgresSettingGroupRepository(testDb.db),
      auditLogs: new PostgresAuditLogRepository(testDb.db),
    };
  });
});
