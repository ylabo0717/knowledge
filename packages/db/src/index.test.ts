import { sql } from 'drizzle-orm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createDb } from './index.js';

/** TEST_DATABASE_URL があるときだけ動く */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('createDb', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  // 本番のログは 1 件 1 行の JSON なので、混ぜない
  it('NOTICE を console に出さない', async () => {
    const log = vi.spyOn(console, 'log');
    const { db, close } = createDb(baseUrl ?? '');
    try {
      await db.execute(sql`do $$ begin raise notice 'テストの NOTICE'; end $$`);
    } finally {
      await close();
    }
    expect(log).not.toHaveBeenCalled();
  });

  it.each([
    ['渡すと上限を付ける', { statementTimeoutMs: 20_000 }, '20s'],
    ['渡さなければ上限を付けない', {}, '0'],
  ])('SQL の時間の上限: %s', async (_, options, expected) => {
    const { db, close } = createDb(baseUrl ?? '', options);
    try {
      expect(await db.execute(sql`show statement_timeout`)).toMatchObject([
        { statement_timeout: expected },
      ]);
    } finally {
      await close();
    }
  });
});
