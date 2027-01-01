import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loginOf, setUpRoles } from './roles.js';
import {
  createTestDatabase,
  createTestLogins,
  type TestDatabase,
  type TestLogins,
} from './testing.js';

/**
 * API とジョブ処理は、DB の管理者にならない利用者で動かす。どちらかを乗っ取られても、表の定義や監査ログを変えさせないため。
 * 足した操作が権限不足で落ちたら、管理者で動かさずに、要る権限だけを roles.ts で足す
 */
/** TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ動く */
const baseUrl = process.env.TEST_DATABASE_URL;

/** PostgreSQL の「権限がない」 */
const DENIED = { code: '42501' };

it('接続先の URL から、記号を含む名前とパスワードをそのまま読む', () => {
  expect(loginOf('postgres://a%40b:p%3Aw%2F%25%20%27@db:5432/knowledge')).toEqual({
    user: 'a@b',
    password: "p:w/% '",
  });
});

describe.skipIf(!baseUrl)('DB の利用者', () => {
  let testDb: TestDatabase;
  let logins: TestLogins;
  let api: postgres.Sql;
  let worker: postgres.Sql;
  const connect = (url: string) => postgres(url, { max: 1, onnotice: () => {} });

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
    logins = createTestLogins(baseUrl ?? '', testDb);
    await setUpRoles(testDb.db, logins);
    api = connect(logins.urlOf(logins.api));
    worker = connect(logins.urlOf(logins.worker));
  });

  afterAll(async () => {
    await api?.end();
    await worker?.end();
    await testDb?.drop();
    await logins?.drop();
  });

  it('API もジョブ処理も、監査ログのほかのすべての表の行を読み書きできる', async () => {
    for (const sql of [api, worker]) {
      const denied = await sql<{ name: string; privilege: string }[]>`
        select tablename as name, privilege
        from pg_tables, unnest(array['select', 'insert', 'update', 'delete']) as privilege
        where schemaname = 'public' and not has_table_privilege('public.' || quote_ident(tablename), privilege)
        order by name, privilege`;
      expect([...denied]).toEqual([
        { name: 'audit_logs', privilege: 'delete' },
        { name: 'audit_logs', privilege: 'update' },
      ]);
    }
  });

  it.each([
    ['表を作る', 'create table public.x (id int)'],
    ['表を変える', 'alter table public.users add column x int'],
    ['表を消す', 'drop table public.users'],
    ['スキーマを作る', 'create schema x'],
    ['利用者を作る', 'create role x'],
    ['管理者になる', 'set role knowledge'],
    ['マイグレーションの記録を読む', 'select * from drizzle.__drizzle_migrations'],
    ['サーバーのファイルを読む', "select pg_read_file('PG_VERSION')"],
    ['サーバーでコマンドを動かす', "copy (select 1) to program 'true'"],
    ['監査ログを直す', 'update audit_logs set target_id = null'],
    ['監査ログを消す', 'delete from audit_logs'],
    ['監査ログを空にする', 'truncate audit_logs'],
  ])('API もジョブ処理も、%s ことはできない', async (_, statement) => {
    for (const sql of [api, worker]) {
      await expect(sql.unsafe(statement)).rejects.toMatchObject(DENIED);
    }
  });

  it('もう一度呼ぶと、そのあとにできた表も使え、パスワードも変わる', async () => {
    await testDb.sql`create table added (id int)`;
    await expect(api`select * from added`).rejects.toMatchObject(DENIED);

    const changed = { ...logins.api, password: 'changed' };
    await setUpRoles(testDb.db, { api: changed, worker: logins.worker });

    expect([...(await api`select * from added`)]).toEqual([]);
    const reconnected = connect(logins.urlOf(changed));
    expect([...(await reconnected`select 1 as one`)]).toEqual([{ one: 1 }]);
    await reconnected.end();
  });

  // 気づかずに分けないまま動くのと、マイグレーションの利用者のパスワードを変えてしまうのを防ぐ
  it('マイグレーションの利用者や、互いに同じ利用者は使えない', async () => {
    const [me] = await testDb.sql<{ user: string }[]>`select current_user as user`;
    const owner = { user: me?.user ?? '', password: 'x' };
    await expect(setUpRoles(testDb.db, { api: owner, worker: logins.worker })).rejects.toThrow(
      '別々の名前',
    );
    await expect(setUpRoles(testDb.db, { api: logins.api, worker: logins.api })).rejects.toThrow(
      '別々の名前',
    );
  });
});
