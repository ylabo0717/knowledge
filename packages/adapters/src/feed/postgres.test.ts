import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { asc, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeFeedRepository } from './contract.js';
import { PostgresFeedRepository } from './postgres.js';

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

  describeFeedRepository('postgres', async () => {
    // 前のテストが足した項目を消し、項目のない状態から始める
    await testDb.db.delete(schema.feedItems);
    return { repository: new PostgresFeedRepository(testDb.db) };
  });

  it('項目を書いた別のトランザクションがコミットするまで、後の項目をコミットしない（小さい番号が後から見える取りこぼしを作らない）', async () => {
    await testDb.db.delete(schema.feedItems);
    const repository = new PostgresFeedRepository(testDb.db);
    const item = (revisionId: string) => ({
      revisionId,
      noteId: crypto.randomUUID(),
      kind: 'new' as const,
      authorType: 'human' as const,
      firstPost: false,
      shared: true,
      at: new Date('2026-12-17T10:00:00+09:00'),
    });
    const earlier = item(crypto.randomUUID());
    const later = item(crypto.randomUUID());
    const other = createDb(testDb.url);
    try {
      let settled = false;
      let pending: Promise<unknown> | undefined;
      let seenWhileOpen: string[] = [];
      await other.db.transaction(async (tx) => {
        // 先に番号を取ったがまだコミットしていない書き込み
        await tx.execute(sql`select pg_advisory_xact_lock(hashtext('feed_items'), 0)`);
        await tx.insert(schema.feedItems).values(earlier);
        pending = repository.add(later).finally(() => {
          settled = true;
        });
        // 後の書き込みがロックを待ち始めるか、待たずに終わるまで見る。pg_locks はサーバー全体のロックを返すので、
        // 並べて走るほかのテスト（別の DB）の待ちを拾わないよう、このテストの DB に絞る
        for (;;) {
          const [waiting] = await tx.execute<{ n: number }>(
            sql`select count(*)::int as n from pg_locks
                where locktype = 'advisory' and not granted
                  and database = (select oid from pg_database where datname = current_database())`,
          );
          if (settled || (waiting?.n ?? 0) > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        // READ COMMITTED なので、後の書き込みがコミットしていればここから見える
        seenWhileOpen = (
          await tx.select({ revisionId: schema.feedItems.revisionId }).from(schema.feedItems)
        ).map((row) => row.revisionId);
      });
      await pending;
      expect(seenWhileOpen).not.toContain(later.revisionId);
      const rows = await testDb.db
        .select({ revisionId: schema.feedItems.revisionId })
        .from(schema.feedItems)
        .orderBy(asc(schema.feedItems.seq));
      expect(rows.map((row) => row.revisionId)).toEqual([earlier.revisionId, later.revisionId]);
    } finally {
      await other.close();
    }
  });
});
