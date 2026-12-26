import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import * as schema from './schema.js';

export { schema };

/** statementTimeoutMs は SQL 1 つの時間の上限（ロックを待つ時間も含む）。超えると PostgreSQL が取り消し、エラーになる */
export function createDb(
  url: string,
  { statementTimeoutMs }: { statementTimeoutMs?: number } = {},
) {
  // PostgreSQL の NOTICE（「すでにあるので飛ばした」など）は、ログの形（1 件 1 行の JSON）を崩すので出さない
  const client = postgres(url, {
    max: 10,
    onnotice: () => {},
    connection: { statement_timeout: statementTimeoutMs },
  });
  return { db: drizzle(client, { schema }), close: () => client.end() };
}

export type Db = ReturnType<typeof createDb>['db'];

/** マイグレーション（packages/db/drizzle）を最新まで当てる。当て済みのものは飛ばす */
export function migrateToLatest(db: Db) {
  return migrate(db, { migrationsFolder: new URL('../drizzle', import.meta.url).pathname });
}
