import { PgBoss } from 'pg-boss';

/** ジョブ処理が使う pg-boss */
export const createBoss = (connectionString: string) =>
  new PgBoss({
    connectionString,
    // スキーマはマイグレーションが作る。ジョブ処理の利用者は、DB にスキーマを作れない（packages/db/src/roles.ts）
    createSchema: false,
    // 落ちたプロセスのジョブを見つける間隔。既定の 60 秒では、起動し直してから続きを始めるまで 2 分かかることがある
    superviseIntervalSeconds: 30,
    monitorIntervalSeconds: 30,
  });
