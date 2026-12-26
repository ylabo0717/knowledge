import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { type Db, migrateToLatest } from './index.js';
import * as schema from './schema.js';

/**
 * DB を使うテスト用の、使い捨ての DB。
 * baseUrl（作成・削除の権限がある接続先。テストでは TEST_DATABASE_URL）に作り、開発用の DB の中身には触れない。
 */
export interface TestDatabase {
  db: Db;
  /** この DB の接続先。db とは別の接続が要るテスト（ロックの待ち合わせなど）で使う */
  url: string;
  /** SQL を直接書いて確かめるための接続。db と同じ接続を使う */
  sql: postgres.Sql;
  /**
   * この DB で、ほかのトランザクションの終わりを待っている接続が n 本になるまで待つ。別々の接続の書き込みの順番を、テストが決めるのに使う。
   * db と同じ接続で見るので、待たせる側と待つ側は別の接続（createDb）にする
   */
  untilWaiting(n: number): Promise<void>;
  /** 接続を閉じ、DB を消す */
  drop(): Promise<void>;
}

/** マイグレーションを当てる前の、空の使い捨ての DB を作る（データの移行を確かめるテストが、途中までのマイグレーションを当てるため） */
export async function createEmptyTestDatabase(baseUrl: string): Promise<TestDatabase> {
  const dbName = `knowledge_test_${crypto.randomUUID().replaceAll('-', '')}`;
  const admin = postgres(baseUrl, { max: 1 });
  await admin.unsafe(`create database ${dbName}`);
  const url = new URL(baseUrl);
  url.pathname = `/${dbName}`;
  const sql = postgres(url.toString(), { max: 1, onnotice: () => {} });
  const db = drizzle(sql, { schema });
  const untilWaiting = async (n: number) => {
    for (;;) {
      const [waiting] = await sql<{ n: number }[]>`
        select count(*)::int as n from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock'`;
      if ((waiting?.n ?? 0) >= n) return;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  };
  const drop = async () => {
    await sql.end();
    await admin.unsafe(`drop database if exists ${dbName}`);
    await admin.end();
  };
  return { db, url: url.toString(), sql, untilWaiting, drop };
}

/** 空の使い捨ての DB を作り、マイグレーションを最新まで当てて返す */
export async function createTestDatabase(baseUrl: string): Promise<TestDatabase> {
  const testDb = await createEmptyTestDatabase(baseUrl);
  try {
    await migrateToLatest(testDb.db);
  } catch (error) {
    await testDb.drop();
    throw error;
  }
  return testDb;
}
