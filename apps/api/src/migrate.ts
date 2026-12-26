import { databaseUrlFromEnv } from '@knowledge/adapters';
import { createDb, migrateToLatest } from '@knowledge/db';
import { getLogger, setupLogger } from '@knowledge/logger';
import { logUncaught } from '@knowledge/logger/uncaught';

/**
 * 本番で API とジョブ処理を起動する前に一度だけ動かし、DB を最新の形にする（deploy/compose.yaml の migrate）。
 * 開発では drizzle-kit の db:migrate を使う。どちらも同じマイグレーションの記録を見るので、当て済みのものは飛ばす
 */
setupLogger();
const logger = getLogger(['migrate']);
logUncaught(logger);

const { db, close } = createDb(databaseUrlFromEnv(process.env));
try {
  await migrateToLatest(db);
  logger.info('マイグレーションを当てた');
} catch (error) {
  // 投げたままにすると、Node.js が PostgreSQL の detail（行の中身）ごと標準エラーに書く。値を落とすロガーを通す
  logger.error('マイグレーションに失敗した', { error });
  process.exitCode = 1;
} finally {
  await close();
}
