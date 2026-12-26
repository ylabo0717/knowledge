import type { StorageCleanupRepository } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, asc, eq, isNotNull, isNull, lte } from 'drizzle-orm';

const { storageCleanups } = schema;

type Writer = Pick<Db, 'insert' | 'delete'>;

/** 予約を書く。参照をやめる変更と一緒に書くときは、そのトランザクションを db に渡す */
export async function reserveCleanup(db: Writer, storageKey: string, dueAt: Date): Promise<void> {
  const reservation = { dueAt, claimedAt: null };
  await db
    .insert(storageCleanups)
    .values({ storageKey, ...reservation })
    .onConflictDoUpdate({ target: storageCleanups.storageKey, set: reservation });
}

/** 登録する実体の予約を、登録のトランザクション tx で消す。予約がないか、回収が始まっていれば false */
export async function takeReservation(tx: Writer, storageKey: string): Promise<boolean> {
  const taken = await tx
    .delete(storageCleanups)
    .where(and(eq(storageCleanups.storageKey, storageKey), isNull(storageCleanups.claimedAt)))
    .returning({ storageKey: storageCleanups.storageKey });
  return taken.length > 0;
}

/** 消してよいかもしれない実体の予約。共通のテーブル storage_cleanups を読み書きする */
export class PostgresStorageCleanupRepository implements StorageCleanupRepository {
  constructor(private readonly db: Db) {}

  reserve(storageKey: string, dueAt: Date): Promise<void> {
    return reserveCleanup(this.db, storageKey, dueAt);
  }

  async claimDue(now: Date, retryAt: Date): Promise<string | null> {
    // 登録か切替の途中の予約（行がロックされている）は飛ばす
    const due = this.db
      .select({ storageKey: storageCleanups.storageKey })
      .from(storageCleanups)
      .where(lte(storageCleanups.dueAt, now))
      .orderBy(asc(storageCleanups.dueAt), asc(storageCleanups.storageKey))
      .limit(1)
      .for('update', { skipLocked: true });
    const [claimed] = await this.db
      .update(storageCleanups)
      .set({ claimedAt: now, dueAt: retryAt })
      .where(eq(storageCleanups.storageKey, due))
      .returning({ storageKey: storageCleanups.storageKey });
    return claimed?.storageKey ?? null;
  }

  async release(storageKey: string): Promise<void> {
    await this.db
      .delete(storageCleanups)
      .where(and(eq(storageCleanups.storageKey, storageKey), isNotNull(storageCleanups.claimedAt)));
  }
}
