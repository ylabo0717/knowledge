import { databaseUrlFromEnv } from '@knowledge/adapters';
import { createDb, migrateToLatest } from '@knowledge/db';
import { type DbLogin, setUpRoles } from '@knowledge/db/roles';
import { getLogger, setupLogger } from '@knowledge/logger';
import { logUncaught } from '@knowledge/logger/uncaught';

/**
 * 本番で API とジョブ処理を起動する前に一度だけ動かし、DB を最新の形にして、
 * それぞれがつなぐ利用者（API_DATABASE_URL と WORKER_DATABASE_URL の名前とパスワード）を用意する（deploy/compose.yaml の migrate）。
 * 開発では drizzle-kit の db:migrate を使う。どちらも同じマイグレーションの記録を見るので、当て済みのものは飛ばす
 */
setupLogger();
const logger = getLogger(['migrate']);
logUncaught(logger);

/** 接続先の URL に書いた利用者 */
function loginFromEnv(name: string): DbLogin {
  const { username, password } = new URL(databaseUrlFromEnv(process.env, name));
  return { user: decodeURIComponent(username), password: decodeURIComponent(password) };
}

const logins = {
  api: loginFromEnv('API_DATABASE_URL'),
  worker: loginFromEnv('WORKER_DATABASE_URL'),
};
const { db, close } = createDb(databaseUrlFromEnv(process.env));
try {
  await migrateToLatest(db);
  await setUpRoles(db, logins);
  logger.info('マイグレーションを当て、API とジョブ処理の利用者を用意した');
} catch (error) {
  // 投げたままにすると、Node.js が PostgreSQL の detail（行の中身）ごと標準エラーに書く。値を落とすロガーを通す
  logger.error('マイグレーションに失敗した', { error });
  process.exitCode = 1;
} finally {
  await close();
}
