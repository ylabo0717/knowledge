import { createEmptyTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { setupLogger } from '@knowledge/logger';
import { PgBoss } from 'pg-boss';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ONE_AT_A_TIME, registerJob } from './register-job.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB と本物の pg-boss で確かめる。
 * ジョブは登録する前に入れておく。登録するとすぐ最初の 1 件を取るので、取りに行く間隔を待たない
 */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('registerJob', () => {
  let testDb: TestDatabase;
  let boss: PgBoss;

  beforeAll(async () => {
    testDb = await createEmptyTestDatabase(baseUrl ?? '');
    boss = new PgBoss({ connectionString: testDb.url, supervise: false, schedule: false });
    await boss.start();
  });

  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await testDb?.drop();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it('1 つずつ動かすキューでは、動いているジョブがある間は次のジョブを作らない', async () => {
    await registerJob(boss, 'one-at-a-time', async () => {}, ONE_AT_A_TIME);
    await boss.offWork('one-at-a-time');
    expect(await boss.send('one-at-a-time')).not.toBeNull();
    await boss.fetch('one-at-a-time');

    expect(await boss.send('one-at-a-time')).toBeNull();
  });

  it('動かしていたプロセスが落ちて生存の知らせが途切れたら、次のジョブを作れる', async () => {
    await registerJob(boss, 'crashed', async () => {}, ONE_AT_A_TIME);
    await boss.offWork('crashed');
    await boss.send('crashed');
    await boss.fetch('crashed');
    // プロセスが落ちて、知らせが期限より前で止まった形にする
    await testDb.sql`update pgboss.job set heartbeat_on = heartbeat_on - interval '1 minute' where name = 'crashed'`;

    await boss.supervise('crashed');

    expect(await boss.send('crashed')).not.toBeNull();
  });

  it('前の版が違う設定で作ったキューは、残っていた動いているはずのジョブごと作り直す', async () => {
    await boss.createQueue('changed');
    await boss.send('changed');
    await boss.fetch('changed');

    await registerJob(boss, 'changed', async () => {}, ONE_AT_A_TIME);

    expect(await boss.getQueue('changed')).toMatchObject(ONE_AT_A_TIME);
    expect(await boss.findJobs('changed')).toEqual([]);
  });

  it('設定が同じなら、起動し直してもキューとジョブを残す', async () => {
    await registerJob(boss, 'kept', async () => {}, ONE_AT_A_TIME);
    await boss.offWork('kept');
    await boss.send('kept');

    // 残っていたジョブが動く
    await new Promise<void>((resolve) => {
      void registerJob(boss, 'kept', async () => resolve(), ONE_AT_A_TIME);
    });
  });

  it('失敗したジョブの名前と原因をログに書き、失敗として残す', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    const written = new Promise<string>((resolve) => {
      vi.spyOn(console, 'error').mockImplementation((line) => resolve(String(line)));
    });
    setupLogger();
    await boss.createQueue('failing');
    const id = await boss.send('failing', {}, { retryLimit: 0 });

    await registerJob(boss, 'failing', async () => {
      throw new Error('変換のサーバーにつながらない', { cause: new Error('ECONNREFUSED') });
    });

    expect(JSON.parse(await written)).toMatchObject({
      level: 'ERROR',
      logger: 'worker',
      message: 'ジョブ "failing" が失敗した',
      properties: {
        error: { message: '変換のサーバーにつながらない', cause: { message: 'ECONNREFUSED' } },
      },
    });
    await boss.offWork('failing');
    expect((await boss.findJobs('failing', { id: id ?? '' }))[0]?.state).toBe('failed');
  });
});
