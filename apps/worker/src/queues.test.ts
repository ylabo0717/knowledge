import { createEmptyTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { PgBoss } from 'pg-boss';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { QUEUES, registerQueues } from './queues.js';
import { ONE_AT_A_TIME } from './register-job.js';

/** TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB と本物の pg-boss で確かめる */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('registerQueues', () => {
  let testDb: TestDatabase;
  let boss: PgBoss;

  beforeAll(async () => {
    testDb = await createEmptyTestDatabase(baseUrl ?? '');
    boss = new PgBoss({ connectionString: testDb.url, supervise: false, schedule: false });
    await boss.start();
    const nothing = Object.values(QUEUES).map((name) => [name, async () => {}]);
    await registerQueues(boss, Object.fromEntries(nothing));
  });

  afterAll(async () => {
    await boss?.stop({ graceful: false });
    await testDb?.drop();
  });

  it('同じメールを 2 通送るもの、推論や変換のサーバーを混ませるもの、失敗を数えるものは、重ねて動かさず、失敗してもすぐには試し直さない', async () => {
    const queues = await boss.getQueues();
    const exclusive = queues.filter((queue) => queue.policy === ONE_AT_A_TIME.policy);
    expect(exclusive.map((queue) => queue.name).sort()).toEqual([
      'attachments.convert-office',
      'attachments.read-contents',
      'attachments.shrink-images',
      'notifications.send',
      'notifications.send-weekly',
      'search.embed-attachments',
      'search.embed-notes',
    ]);
    for (const queue of exclusive) expect(queue).toMatchObject(ONE_AT_A_TIME);
  });

  it('どのキューも、決めた時刻に定期実行する', async () => {
    const schedules = await boss.getSchedules();
    expect(
      Object.fromEntries(schedules.map(({ name, cron, timezone }) => [name, [cron, timezone]])),
    ).toEqual({
      'revisions.close-idle-sessions': ['* * * * *', 'UTC'],
      'search.embed-notes': ['* * * * *', 'UTC'],
      'search.embed-attachments': ['* * * * *', 'UTC'],
      'auth.purge-expired': ['0 * * * *', 'UTC'],
      'attachments.read-contents': ['* * * * *', 'UTC'],
      'attachments.convert-office': ['* * * * *', 'UTC'],
      'attachments.shrink-images': ['* * * * *', 'UTC'],
      'notes.purge-trash': ['0 * * * *', 'UTC'],
      'attachments.delete-unused': ['0 * * * *', 'UTC'],
      'insights.rollup': ['*/10 * * * *', 'UTC'],
      'usage.rollup': ['*/10 * * * *', 'UTC'],
      'usage.purge': ['0 * * * *', 'UTC'],
      'storage.cleanup': ['*/10 * * * *', 'UTC'],
      'outbox.purge': ['0 * * * *', 'UTC'],
      'notifications.send': ['* * * * *', 'UTC'],
      'notifications.send-weekly': ['* 9-23 * * 1', 'Asia/Tokyo'],
    });
  });
});
