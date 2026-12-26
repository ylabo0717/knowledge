import type { DomainEvent } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeEventOutbox } from './contract.js';
import { outboxRow, PostgresEventOutbox } from './postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

const now = new Date('2026-12-21T10:00:00.000+09:00');

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;
  /** testDb とは別の接続。testDb の接続は 1 本だけなので、配っている途中の記録や同時の配信はこちらで行う */
  let other: ReturnType<typeof createDb>;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
    other = createDb(testDb.url);
  });

  afterAll(async () => {
    await other?.close();
    await testDb?.drop();
  });

  describeEventOutbox('postgres', async () => {
    // 前のテストが配らずに残したイベントを消し、まだ配っていないイベントがない状態から始める
    await testDb.db.delete(schema.outboxEvents);
    return {
      outbox: new PostgresEventOutbox(testDb.db),
      concurrent: new PostgresEventOutbox(other.db),
      record: async (events, at) => {
        await other.db
          .insert(schema.outboxEvents)
          .values(events.map((event) => ({ ...outboxRow(event), createdAt: at })));
      },
    };
  });

  it('配っている途中で DB の接続が切れたら投げ、イベントの失敗には数えない', async () => {
    await testDb.db.delete(schema.outboxEvents);
    const outbox = new PostgresEventOutbox(testDb.db);
    await other.db
      .insert(schema.outboxEvents)
      .values(outboxRow({ type: 'note.trashed', noteId: crypto.randomUUID() }));
    const [connection] = await testDb.sql<{ pid: number }[]>`select pg_backend_pid() as pid`;

    await expect(
      outbox.deliver(10, now, async () => {
        await other.db.execute(sql`select pg_terminate_backend(${connection?.pid ?? 0}, 10000)`);
        throw new Error('受け取る側も DB につながらない');
      }),
    ).rejects.toThrow();

    const after = new PostgresEventOutbox(other.db);
    expect(await after.status(10)).toMatchObject({ pending: 1, retrying: 0, failed: [] });
    const received: DomainEvent[] = [];
    expect(
      await after.deliver(10, now, async (e) => {
        received.push(e);
      }),
    ).toEqual({ delivered: 1, failed: [] });
    expect(received).toHaveLength(1);
  });
});
