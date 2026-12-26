import { createHash } from 'node:crypto';
import type { LoginAttemptRepository } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, eq, lte, sql } from 'drizzle-orm';

const { loginAttempts } = schema;

/** 数える単位はそのまま置かず、その SHA-256（小文字の 16 進）を key_hash に保存する */
const hashKey = (key: string) => createHash('sha256').update(key).digest('hex');

/** ログインの試行の回数。認証のモジュールが持つテーブル（login_attempts）を読み書きする */
export class PostgresLoginAttemptRepository implements LoginAttemptRepository {
  constructor(private readonly db: Db) {}

  async hit(key: string, now: Date, expiresAt: Date): Promise<{ count: number; expiresAt: Date }> {
    // 1 文の upsert なので、同じ key の同時の試行は行のロックで順に数えられる
    // sql の中の値はドライバーの型変換を通らないので、Date は文字列にして渡す
    const ended = sql`${loginAttempts.expiresAt} <= ${now.toISOString()}::timestamptz`;
    const [row] = await this.db
      .insert(loginAttempts)
      .values({ keyHash: hashKey(key), count: 1, expiresAt })
      .onConflictDoUpdate({
        target: loginAttempts.keyHash,
        set: {
          count: sql`case when ${ended} then 1 else ${loginAttempts.count} + 1 end`,
          expiresAt: sql`case when ${ended} then excluded.expires_at else ${loginAttempts.expiresAt} end`,
        },
      })
      .returning({ count: loginAttempts.count, expiresAt: loginAttempts.expiresAt });
    if (!row) throw new Error('login_attempts の upsert が行を返さなかった');
    return row;
  }

  async undo(key: string, expiresAt: Date): Promise<void> {
    await this.db
      .update(loginAttempts)
      .set({ count: sql`${loginAttempts.count} - 1` })
      .where(and(eq(loginAttempts.keyHash, hashKey(key)), eq(loginAttempts.expiresAt, expiresAt)));
  }

  async clear(key: string): Promise<void> {
    await this.db.delete(loginAttempts).where(eq(loginAttempts.keyHash, hashKey(key)));
  }

  async deleteExpired(now: Date): Promise<number> {
    const deleted = await this.db
      .delete(loginAttempts)
      .where(lte(loginAttempts.expiresAt, now))
      .returning({ keyHash: loginAttempts.keyHash });
    return deleted.length;
  }
}
