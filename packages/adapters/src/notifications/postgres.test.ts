import type { NotificationRepository } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { describeNotificationRepository } from './contract.js';
import { PostgresNotificationRepository } from './postgres.js';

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

  describeNotificationRepository('postgres', async () => {
    await testDb.db.delete(schema.notifications);
    return { repository: new PostgresNotificationRepository(testDb.db) };
  });

  describe('同じ人の通知をまとめて書き換える、ほかの操作との待ち合い', () => {
    const at = new Date('2026-12-24T10:00:00.000+09:00');
    const mark: [
      string,
      (r: NotificationRepository, to: string, last: string, note: string) => Promise<void>,
    ][] = [
      ['見た', (r, to, last) => r.markSeen(to, last, at)],
      ['ある通知から後ろを読んだ', (r, to, last) => r.markRead(to, { throughId: last }, at)],
      ['ノートの分を読んだ', (r, to, _last, noteId) => r.markRead(to, { noteId }, at)],
    ];

    it.each(mark)(
      '「%s」は通知を ID の順に押さえるので、同じ順に押さえるほかの操作と待ち合わない',
      async (_name, run) => {
        await testDb.db.delete(schema.notifications);
        const [recipientId, noteId] = [uuidV7Ids.newId(), uuidV7Ids.newId()];
        const [low, high] = Array.from({ length: 2 }, () => uuidV7Ids.newId()).toSorted() as [
          string,
          string,
        ];
        // 表の並びが ID の順と逆になるよう、ID の大きいものから書く
        for (const id of [high, low]) {
          await testDb.db.insert(schema.notifications).values({
            id,
            key: id,
            recipientId,
            kind: 'comment',
            noteId,
            actorId: uuidV7Ids.newId(),
            createdAt: at,
          });
        }
        const [gate, other] = [createDb(testDb.url), createDb(testDb.url)];
        try {
          let marking: Promise<void> | undefined;
          await gate.db.transaction(async (tx) => {
            const hold = (id: string) =>
              tx
                .select()
                .from(schema.notifications)
                .where(eq(schema.notifications.id, id))
                .for('update');
            await hold(low);
            ({ finished: marking } = await testDb.untilQueued(() =>
              run(new PostgresNotificationRepository(other.db), recipientId, high, noteId),
            ));
            await hold(high);
          });
          await marking;
        } finally {
          await Promise.all([gate.close(), other.close()]);
        }
        const rows = await testDb.db
          .select({ seenAt: schema.notifications.seenAt })
          .from(schema.notifications);
        expect(rows).toEqual([{ seenAt: at }, { seenAt: at }]);
      },
    );
  });
});
