import { createHash, randomBytes } from 'node:crypto';
import type { LoginSession, SessionRepository } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { eq, lte } from 'drizzle-orm';
import { uuidV7Ids } from '../ids/uuidv7.js';

const { sessions, users } = schema;

/** 秘密の値は保存せず、その SHA-256（小文字の 16 進）を token_hash に保存する */
const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

/** その人のセッションをすべて消す。ユーザーの変更と同じトランザクションで呼ぶ */
export async function deleteSessions(tx: Pick<Db, 'delete'>, userId: string) {
  await tx.delete(sessions).where(eq(sessions.userId, userId));
}

/** 画面のログインのセッション。認証のモジュールが持つテーブル（sessions / users）を読み書きする */
export class PostgresSessionRepository implements SessionRepository {
  constructor(private readonly db: Db) {}

  async create({
    accessGeneration,
    ...session
  }: {
    userId: string;
    createdAt: Date;
    expiresAt: Date;
    confirmedAt: Date | null;
    accessGeneration: number;
  }): Promise<string | null> {
    // 256 ビットの乱数。推測できないことだけが、Cookie を持たない人にセッションを使わせない根拠になる
    const secret = randomBytes(32).toString('base64url');
    return this.db.transaction(async (tx) => {
      // 一括の失効は、ユーザーの行をロックしてからセッションを消す。先に同じ行を押さえるので、失効が先なら作らず、
      // こちらが先なら、作ったセッションも消える
      const [user] = await tx
        .select({ accessGeneration: users.accessGeneration })
        .from(users)
        .where(eq(users.id, session.userId))
        .for('key share');
      if (user?.accessGeneration !== accessGeneration) return null;
      await tx
        .insert(sessions)
        .values({ id: uuidV7Ids.newId(), tokenHash: hashSecret(secret), ...session });
      return secret;
    });
  }

  async findBySecret(secret: string): Promise<LoginSession | null> {
    const [row] = await this.db
      .select({
        id: sessions.id,
        expiresAt: sessions.expiresAt,
        confirmedAt: sessions.confirmedAt,
        user: { id: users.id, role: users.role, status: users.status },
      })
      .from(sessions)
      .innerJoin(users, eq(users.id, sessions.userId))
      .where(eq(sessions.tokenHash, hashSecret(secret)));
    if (!row) return null;
    return {
      id: row.id,
      user: { id: row.user.id, role: row.user.role, disabled: row.user.status === 'disabled' },
      expiresAt: row.expiresAt,
      confirmedAt: row.confirmedAt,
    };
  }

  async deleteBySecret(secret: string): Promise<void> {
    await this.db.delete(sessions).where(eq(sessions.tokenHash, hashSecret(secret)));
  }

  async deleteExpired(now: Date): Promise<number> {
    const deleted = await this.db
      .delete(sessions)
      .where(lte(sessions.expiresAt, now))
      .returning({ id: sessions.id });
    return deleted.length;
  }
}
