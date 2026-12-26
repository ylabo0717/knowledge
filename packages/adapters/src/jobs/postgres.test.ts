import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresJobMonitor } from './postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB と本物の pg-boss で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;
  let boss: PgBoss | undefined;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });

  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await testDb?.drop();
  });

  it('ジョブが最後に終わった日時を返す。ジョブ処理が 1 度も起動していない・終わったジョブがないなら null', async () => {
    const monitor = new PostgresJobMonitor(testDb.db);
    expect(await monitor.lastCompletedAt()).toBeNull();

    boss = new PgBoss({ connectionString: testDb.url, supervise: false, schedule: false });
    await boss.start();
    await boss.createQueue('q');
    await boss.send('q');
    const [first] = await boss.fetch('q');
    expect(await monitor.lastCompletedAt()).toBeNull();

    await boss.complete('q', first?.id ?? '');
    // 完了の日時は DB の時計で付くので、書き換えて決めた日時で確かめる
    const at = new Date('2026-12-24T10:00:00.123+09:00');
    await testDb.sql`update pgboss.job set completed_on = ${at.toISOString()}`;
    expect(await monitor.lastCompletedAt()).toEqual(at);

    // ほかのキューの古い完了ではなく、すべてのキューでいちばん新しい完了を返す
    await boss.createQueue('older');
    const olderId = await boss.send('older');
    await boss.fetch('older');
    await boss.complete('older', olderId ?? '');
    const older = new Date(at.getTime() - 60_000).toISOString();
    await testDb.sql`update pgboss.job set completed_on = ${older} where name = 'older'`;
    expect(await monitor.lastCompletedAt()).toEqual(at);
    await testDb.sql`update pgboss.job set completed_on = ${older} where name = 'q'`;
    await testDb.sql`update pgboss.job set completed_on = ${at.toISOString()} where name = 'older'`;
    expect(await monitor.lastCompletedAt()).toEqual(at);

    // 失敗して終わったジョブは、動いている証拠にしない
    await boss.send('q', {}, { retryLimit: 0 });
    const [second] = await boss.fetch('q');
    await boss.fail('q', second?.id ?? '');
    expect(await monitor.lastCompletedAt()).toEqual(at);
  });
});
