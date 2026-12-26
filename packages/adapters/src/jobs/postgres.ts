import type { JobMonitor } from '@knowledge/core';
import type { Db } from '@knowledge/db';
import { sql } from 'drizzle-orm';

/**
 * pg-boss（ジョブ処理が使うキュー）の表から、ジョブ処理が動いているかを読む。
 * 表はジョブ処理が最初の起動で作るので、まだなければ 1 度も動いていないとみなす
 */
export class PostgresJobMonitor implements JobMonitor {
  constructor(private readonly db: Db) {}

  async lastCompletedAt(): Promise<Date | null> {
    const [table] = await this.db.execute<{ exists: boolean }>(
      sql`select to_regclass('pgboss.job') is not null as exists`,
    );
    if (!table?.exists) return null;
    const [last] = await this.db.execute<{ ms: number | null }>(
      // ログインなしで呼べるので、終わったジョブ（数万件）を全部は読まず、キューごとに索引で最後の 1 件だけを読む
      sql`select (extract(epoch from max(last.completed_on)) * 1000)::float8 as ms
        from pgboss.queue q
        cross join lateral (
          select completed_on from pgboss.job
          where name = q.name and completed_on is not null and state = 'completed'
          order by completed_on desc
          limit 1
        ) last`,
    );
    return last?.ms == null ? null : new Date(last.ms);
  }
}
