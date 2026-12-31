import type { NoteView } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { describeNoteViewRepository } from './contract.js';
import { PostgresNoteViewRepository } from './postgres.js';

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

  /** note_views の行を、記録したときの形に戻す */
  const recorded = async (): Promise<NoteView[]> => {
    const rows = await testDb.db.select().from(schema.noteViews);
    return rows.map(({ noteId, ownerId, viewerId, day, channel, tokenId }) => {
      const base = { noteId, ownerId, viewerId, day };
      if (channel === 'web') return { ...base, channel };
      if (tokenId === null) throw new Error(`${channel} の行にトークンがない`);
      return { ...base, channel, tokenId };
    });
  };

  describeNoteViewRepository('postgres', async () => {
    // 前のテストが記録した閲覧と集計を消し、記録のない状態から始める
    await testDb.db.delete(schema.noteViews);
    await testDb.db.delete(schema.noteDailyStats);
    await testDb.db.delete(schema.lastViewRollup);
    return { repository: new PostgresNoteViewRepository(testDb.db), recorded };
  });

  it.each(['api', 'mcp'] as const)(
    '%s で同じ日に再び読んでも、記録済みの行をロックしない',
    async (channel) => {
      const repository = new PostgresNoteViewRepository(testDb.db);
      const view = {
        noteId: crypto.randomUUID(),
        ownerId: crypto.randomUUID(),
        viewerId: crypto.randomUUID(),
        tokenId: crypto.randomUUID(),
        day: '2026-11-28',
        channel,
      };
      await repository.record(view);
      const other = createDb(testDb.url);
      try {
        // testDb の SQL とリポジトリは同じ1接続。再取得のトランザクションが終わる前に別の接続で試す。
        await testDb.sql`begin`;
        try {
          await repository.record({ ...view, tokenId: crypto.randomUUID() });
          const rows = await other.db
            .select({ tokenId: schema.noteViews.tokenId, times: schema.noteViews.times })
            .from(schema.noteViews)
            .where(eq(schema.noteViews.noteId, view.noteId))
            .for('update', { noWait: true });
          expect(rows).toEqual([{ tokenId: view.tokenId, times: 1 }]);
        } finally {
          await testDb.sql`rollback`;
        }
      } finally {
        await other.close();
      }
    },
  );

  it('集計中にエラーが起きれば成功時の時刻を保つ', async () => {
    const repository = new PostgresNoteViewRepository(testDb.db);
    const startedAt = new Date('2026-11-28T12:00:00Z');
    const day = '2026-11-28';
    await repository.rollup([day], startedAt);
    await expect(
      repository.rollup(['invalid'], new Date('2026-11-28T12:10:00Z')),
    ).rejects.toThrow();
    expect((await repository.noteTotals([], day)).rollupStartedAt).toEqual(startedAt);
  });

  it('経路とトークンの有無が食い違う行（トークンのある画面、トークンのない API・MCP）は、DB が断る', async () => {
    const id = () => crypto.randomUUID();
    const row = { noteId: id(), ownerId: id(), viewerId: id(), day: '2026-11-28' };
    const rejected = { cause: { constraint_name: 'note_views_token_by_channel' } };
    await expect(
      testDb.db.insert(schema.noteViews).values({ ...row, channel: 'web', tokenId: id() }),
    ).rejects.toMatchObject(rejected);
    for (const channel of ['api', 'mcp'] as const) {
      await expect(
        testDb.db.insert(schema.noteViews).values({ ...row, channel, tokenId: null }),
      ).rejects.toMatchObject(rejected);
    }
    expect((await recorded()).filter((v) => v.noteId === row.noteId)).toEqual([]);
  });
});
