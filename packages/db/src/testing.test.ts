import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDb, schema } from './index.js';
import { createTestDatabase, type TestDatabase } from './testing.js';

const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('書き込みの順番を決める untilQueued', () => {
  let testDb: TestDatabase;
  let pool: ReturnType<typeof createDb>;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
    pool = createDb(testDb.url);
  });
  afterAll(async () => {
    await pool?.close();
    await testDb?.drop();
  });

  const tag = { id: '00000000-0000-7000-8000-000000000001', key: '同じタグ' };
  const rename = (key: string) =>
    pool.db.update(schema.tags).set({ key }).where(eq(schema.tags.id, tag.id)).returning();

  it('呼んだ順に待たせるので、あとから呼んだ書き込みが残る。順が決まらない 3 つ目は断る', async () => {
    await testDb.db.insert(schema.tags).values(tag);
    const finished: Promise<unknown>[] = [];
    await pool.db.transaction(async (tx) => {
      await tx.select().from(schema.tags).where(eq(schema.tags.id, tag.id)).for('update');
      for (const key of ['甲', '乙']) {
        finished.push((await testDb.untilQueued(async () => rename(key))).finished);
      }
      await expect(testDb.untilQueued(async () => rename('丙'))).rejects.toThrow('2 つまで');
    });
    await Promise.all(finished);
    expect(await testDb.db.select({ key: schema.tags.key }).from(schema.tags)).toEqual([
      { key: '乙' },
    ]);
  });

  it('1 つ目を待たない 2 つ目は、進む順が決まらないので断る。どちらが先でもよいと示せば並べる', async () => {
    const add = (key: string) =>
      pool.db.insert(schema.tags).values({ id: crypto.randomUUID(), key }).onConflictDoNothing();
    const finished: Promise<unknown>[] = [];
    await pool.db.transaction(async (tx) => {
      await tx.insert(schema.tags).values({ id: crypto.randomUUID(), key: '書きかけ' });
      finished.push((await testDb.untilQueued(async () => add('書きかけ'))).finished);
      const second = add('書きかけ').execute();
      finished.push(second);
      await expect(testDb.untilQueued(() => second)).rejects.toThrow('1 つ目を待っていない');
    });
    await Promise.all(finished);

    await pool.db.transaction(async (tx) => {
      await tx.insert(schema.tags).values({ id: crypto.randomUUID(), key: '次の書きかけ' });
      for (const _ of [1, 2]) {
        const queued = await testDb.untilQueued(async () => add('次の書きかけ'), {
          anyOrder: true,
        });
        finished.push(queued.finished);
      }
    });
    await Promise.all(finished);
  });

  it('待たずに終わった操作と、同時に呼んだ操作は、順番が決まらないので断る', async () => {
    await expect(testDb.untilQueued(async () => 1)).rejects.toThrow('待たずに終わった');
    const together = [testDb.untilQueued(async () => 1), testDb.untilQueued(async () => 2)];
    await expect(together[1]).rejects.toThrow('await してから呼ぶ');
    await expect(together[0]).rejects.toThrow('待たずに終わった');
  });
});
