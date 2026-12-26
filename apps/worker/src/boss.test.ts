import { PostgresJobMonitor } from '@knowledge/adapters';
import { createDb } from '@knowledge/db';
import { setUpRoles } from '@knowledge/db/roles';
import {
  createTestDatabase,
  createTestLogins,
  type TestDatabase,
  type TestLogins,
} from '@knowledge/db/testing';
import { PgBoss } from 'pg-boss';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createBoss } from './boss.js';
import { ONE_AT_A_TIME, registerJob } from './register-job.js';

/** TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB と本物の pg-boss で確かめる */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('ジョブ処理の利用者で動かす pg-boss', () => {
  let testDb: TestDatabase;
  let logins: TestLogins;

  beforeEach(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
    logins = createTestLogins(baseUrl ?? '', testDb);
  });

  afterEach(async () => {
    await testDb?.drop();
    await logins?.drop();
  });

  /** 1 件のジョブが終わるまで動かし、API の利用者からその日時を読む */
  async function runOneJob(): Promise<Date | null> {
    const boss = createBoss(logins.urlOf(logins.worker));
    await boss.start();
    try {
      await boss.createQueue('greet');
      await boss.send('greet');
      // 前の版と違う設定のキューを作り直すのも、ジョブ処理の利用者でできる
      await registerJob(boss, 'rebuilt', async () => {}, ONE_AT_A_TIME);
      await new Promise<void>((resolve, reject) => {
        registerJob(boss, 'greet', async () => resolve()).catch(reject);
      });
    } finally {
      // 動いているジョブが終わり、記録するのを待つ
      await boss.stop();
    }
    const { db, close } = createDb(logins.urlOf(logins.api));
    try {
      return await new PostgresJobMonitor(db).lastCompletedAt();
    } finally {
      await close();
    }
  }

  it('空の DB から始めて、ジョブを動かせる。API は動いたことを読める', async () => {
    await setUpRoles(testDb.db, logins);
    expect(await runOneJob()).not.toBeNull();
  });

  // バックアップから戻すときは、ジョブ処理のものだけを除いて戻す（deploy/README.md の「戻す」）
  it('pg-boss のスキーマごとない DB でも、作り直して動かせる', async () => {
    await testDb.sql`drop schema pgboss`;
    await setUpRoles(testDb.db, logins);
    expect(await runOneJob()).not.toBeNull();
  });

  it('利用者を分ける前にできた表も、そのまま使える', async () => {
    const before = new PgBoss({ connectionString: testDb.url, supervise: false, schedule: false });
    await before.start();
    await before.createQueue('rebuilt');
    await before.stop();
    await setUpRoles(testDb.db, logins);
    expect(await runOneJob()).not.toBeNull();

    // pg-boss を上げたときに表の形を変えられるよう、どれもジョブ処理のものになっている
    const left = await testDb.sql`
      select oid::regclass::text as name from pg_class
        where relnamespace = 'pgboss'::regnamespace and pg_get_userbyid(relowner) <> ${logins.worker.user}
      union all
      select oid::regprocedure::text from pg_proc
        where pronamespace = 'pgboss'::regnamespace and pg_get_userbyid(proowner) <> ${logins.worker.user}
      union all
      select oid::regtype::text from pg_type
        where typnamespace = 'pgboss'::regnamespace and pg_get_userbyid(typowner) <> ${logins.worker.user}`;
    expect([...left]).toEqual([]);
  });
});
