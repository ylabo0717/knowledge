import { readFileSync } from 'node:fs';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresBackupMonitor } from './postgres.js';

/** TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる */
const baseUrl = process.env.TEST_DATABASE_URL;

/** バックアップが取れたあとに、deploy/record-backup.sh が実行する SQL */
const [, record = ''] =
  readFileSync(new URL('../../../../deploy/record-backup.sh', import.meta.url), 'utf8').match(
    /-c '(insert into last_backup .+)'/,
  ) ?? [];

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  it('スクリプトが残した最後の日時を返す。1 度も取れていなければ null', async () => {
    const monitor = new PostgresBackupMonitor(testDb.db);
    expect(await monitor.lastCompletedAt()).toBeNull();

    await testDb.sql.unsafe(record);
    const old = new Date('2026-12-01T03:00:00+09:00');
    await testDb.sql`update last_backup set completed_at = ${old.toISOString()}`;
    expect(await monitor.lastCompletedAt()).toEqual(old);

    // 2 回目からは、行を足さずに日時を新しくする
    await testDb.sql.unsafe(record);
    const latest = await monitor.lastCompletedAt();
    expect(latest?.getTime()).toBeGreaterThan(old.getTime());
  });
});
