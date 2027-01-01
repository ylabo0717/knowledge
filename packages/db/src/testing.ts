import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { type Db, migrateToLatest } from './index.js';
import type { DbLogin } from './roles.js';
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
   * start を始め、ほかのトランザクションの終わりを待つところまで進んでから、終わりを待つ約束を返す。
   * 別々の接続の書き込みは、これを 1 つずつ呼んだ順に済む。2 つ目が 1 つ目を待たない（別々の行を待つ、まだ確定していない同じ挿入を待つ）と、
   * 待たせた側が終わったとき同時に進むので断る。どちらが先でも同じ結果になることを確かめるときだけ、anyOrder を渡す。並べられるのは 2 つまで。1 つ目が行を書き換えると、
   * 残りは新しい行を取り直すので、3 つ目からは並んだ順に進むとは限らない。「n 本が待つまで」と本数で待つ口は、並ぶ順が決まらないまま
   * 結果を確かめるテストを書けてしまうので置かない。約束を包んで返すのは、await が終わりまで待ってしまうため。
   * db と同じ接続で見るので、待たせる側と待つ側は別の接続（createDb）にする
   */
  untilQueued<T>(
    start: () => Promise<T>,
    options?: { anyOrder: true },
  ): Promise<{ finished: Promise<T> }>;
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
  const waiting = () => sql<{ pid: number; blockers: number[] }[]>`
    select pid, pg_blocking_pids(pid) as blockers from pg_stat_activity
    where datname = current_database() and wait_event_type = 'Lock'`;
  let queueing = false;
  let unfinished = 0;
  const untilQueued = async <T>(start: () => Promise<T>, options?: { anyOrder: true }) => {
    if (queueing) throw new Error('untilQueued は、前の呼び出しを await してから呼ぶ');
    if (unfinished === 2) {
      throw new Error('untilQueued で並べられるのは 2 つまで。3 つ目からは、進む順が決まらない');
    }
    queueing = true;
    try {
      const before = unfinished;
      const finished = start();
      unfinished += 1;
      let settled = false;
      const settle = () => {
        settled = true;
        unfinished -= 1;
      };
      finished.then(settle, settle);
      let waiters = await waiting();
      while (waiters.length <= before) {
        if (settled) {
          await finished;
          throw new Error('ほかのトランザクションを待たずに終わった');
        }
        await new Promise((resolve) => setTimeout(resolve, 20));
        waiters = await waiting();
      }
      const inLine = waiters.some(({ pid }) =>
        waiters.some(({ blockers }) => blockers.includes(pid)),
      );
      if (before > 0 && !inLine && !options?.anyOrder) {
        throw new Error('1 つ目を待っていないので、進む順が決まらない');
      }
      return { finished };
    } finally {
      queueing = false;
    }
  };
  const drop = async () => {
    await sql.end();
    await admin.unsafe(`drop database if exists ${dbName}`);
    await admin.end();
  };
  return { db, url: url.toString(), sql, untilQueued, drop };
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

/** テスト用の、使い捨ての DB の利用者 */
export interface TestLogins {
  api: DbLogin;
  worker: DbLogin;
  /** その利用者で DB につなぐ接続先 */
  urlOf(login: DbLogin): string;
  /** 利用者を消す。利用者はサーバー全体のものなので、DB を消したあとに呼ぶ */
  drop(): Promise<void>;
}

/** ほかのテストと重ならない名前の利用者を決める。作るのは setUpRoles */
export function createTestLogins(baseUrl: string, testDb: TestDatabase): TestLogins {
  const id = crypto.randomUUID().replaceAll('-', '');
  // 名前とパスワードの記号が、SQL の中でそのまま使われないことも確かめる
  const api = { user: `api "${id}"`, password: `it's ${id}` };
  const worker = { user: `worker "${id}"`, password: `$$ ${id}` };
  return {
    api,
    worker,
    urlOf({ user, password }) {
      const url = new URL(testDb.url);
      url.username = encodeURIComponent(user);
      url.password = encodeURIComponent(password);
      return url.toString();
    },
    async drop() {
      const admin = postgres(baseUrl, { max: 1, onnotice: () => {} });
      for (const { user } of [api, worker]) await admin`drop role if exists ${admin(user)}`;
      await admin.end();
    },
  };
}
