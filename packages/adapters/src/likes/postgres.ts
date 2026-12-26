import type { LikeRepository, LikeState } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, count, eq, gte, inArray, lt, ne, sql } from 'drizzle-orm';
import { outboxRow } from '../outbox/postgres.js';

const { likes, outboxEvents } = schema;

/** いいね。反応のモジュールが持つテーブル（likes）を読み書きし、イベントを共通のアウトボックスに書く */
export class PostgresLikeRepository implements LikeRepository {
  constructor(private readonly db: Db) {}

  /** いいねと、付いていなかったときはいいねを付けたイベント（アウトボックス）を 1 つのトランザクションで書く */
  async add({ noteId, userId, at }: { noteId: string; userId: string; at: Date }): Promise<void> {
    await this.db.transaction(async (tx) => {
      const added = await tx
        .insert(likes)
        .values({ noteId, userId, createdAt: at })
        .onConflictDoNothing()
        .returning({ noteId: likes.noteId });
      if (added.length > 0) {
        await tx.insert(outboxEvents).values(outboxRow({ type: 'note.liked', noteId, userId }));
      }
    });
  }

  async remove(noteId: string, userId: string): Promise<void> {
    await this.db.delete(likes).where(and(eq(likes.noteId, noteId), eq(likes.userId, userId)));
  }

  async removeAll(noteId: string): Promise<void> {
    await this.db.delete(likes).where(eq(likes.noteId, noteId));
  }

  async count(noteId: string, userId: string): Promise<LikeState> {
    const [row] = await this.db
      .select({
        count: sql<number>`count(*)::int`,
        liked: sql<boolean>`coalesce(bool_or(${likes.userId} = ${userId}), false)`,
      })
      .from(likes)
      .where(eq(likes.noteId, noteId));
    return { count: row?.count ?? 0, liked: row?.liked ?? false };
  }

  async countMany(noteIds: string[]): Promise<Map<string, number>> {
    if (noteIds.length === 0) return new Map();
    const rows = await this.db
      .select({ noteId: likes.noteId, count: count() })
      .from(likes)
      .where(inArray(likes.noteId, noteIds))
      .groupBy(likes.noteId);
    return new Map(rows.map((r) => [r.noteId, r.count]));
  }

  async countReceived(
    noteIds: string[],
    { from, until, except }: { from: Date; until: Date; except: string },
  ): Promise<number> {
    if (noteIds.length === 0) return 0;
    const [row] = await this.db
      .select({ count: count() })
      .from(likes)
      .where(
        and(
          inArray(likes.noteId, noteIds),
          gte(likes.createdAt, from),
          lt(likes.createdAt, until),
          ne(likes.userId, except),
        ),
      );
    return row?.count ?? 0;
  }
}
