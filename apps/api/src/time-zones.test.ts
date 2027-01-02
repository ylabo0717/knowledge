import { timeZones } from '@knowledge/contract';
import { createTestDatabase } from '@knowledge/db/testing';
import { expect, it } from 'vitest';

const baseUrl = process.env.TEST_DATABASE_URL;

it('選べる時間帯の一覧に、初期値と UTC と、地域のいまの名前がある', () => {
  expect(timeZones()).toEqual(
    expect.arrayContaining(['Asia/Tokyo', 'UTC', 'Asia/Kolkata', 'Europe/Kyiv']),
  );
  expect(new Set(timeZones()).size).toBe(timeZones().length);
});

// 一覧は Node.js の、日ごとに数える SQL は PostgreSQL の時間帯のデータを使う。DB が知らない名前を選べると、数を読む画面がすべてエラーになる
it.skipIf(!baseUrl)('選べる時間帯は、どれも PostgreSQL が知っている', async () => {
  const testDb = await createTestDatabase(baseUrl ?? '');
  try {
    const known = await testDb.db.execute<{ name: string }>('select name from pg_timezone_names');
    const names = new Set(known.map(({ name }) => name));
    expect(timeZones().filter((name) => !names.has(name))).toEqual([]);
  } finally {
    await testDb.drop();
  }
});
