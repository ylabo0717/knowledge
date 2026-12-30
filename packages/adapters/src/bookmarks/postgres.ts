import type { BookmarkCursor, BookmarkRepository } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { isUuid } from '../ids/uuidv7.js';

const { bookmarks } = schema;
const columns = {
  noteId: bookmarks.noteId,
  bookId: bookmarks.bookId,
  at: bookmarks.createdAt,
  savedRevision: bookmarks.savedRevision,
  reviewedRevision: bookmarks.reviewedRevision,
};

/** ブックマーク。反応のモジュールが持つテーブル（bookmarks）だけを読み書きする */
export class PostgresBookmarkRepository implements BookmarkRepository {
  constructor(private readonly db: Db) {}

  async add({ at, ...entry }: Parameters<BookmarkRepository['add']>[0]): Promise<void> {
    await this.db
      .insert(bookmarks)
      .values({ ...entry, createdAt: at })
      .onConflictDoNothing();
  }

  async review(userId: string, { noteId, at }: BookmarkCursor, revision: number) {
    const rows = await this.db
      .update(bookmarks)
      .set({ reviewedRevision: revision })
      .where(
        and(
          eq(bookmarks.userId, userId),
          eq(bookmarks.noteId, noteId),
          eq(bookmarks.createdAt, at),
          sql`coalesce(${bookmarks.reviewedRevision},${bookmarks.savedRevision},0) <= ${revision}`,
        ),
      )
      .returning({ noteId: bookmarks.noteId });
    return rows.length === 1;
  }

  async findMany(userId: string, noteIds: string[]) {
    const ids = noteIds.filter(isUuid);
    if (!ids.length) return [];
    return this.db
      .select(columns)
      .from(bookmarks)
      .where(and(eq(bookmarks.userId, userId), inArray(bookmarks.noteId, ids)));
  }

  async remove(userId: string, noteId: string): Promise<void> {
    await this.db
      .delete(bookmarks)
      .where(and(eq(bookmarks.userId, userId), eq(bookmarks.noteId, noteId)));
  }

  async has(userId: string, noteId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ noteId: bookmarks.noteId })
      .from(bookmarks)
      .where(and(eq(bookmarks.userId, userId), eq(bookmarks.noteId, noteId)));
    return row !== undefined;
  }

  async hasMany(userId: string, noteIds: string[]): Promise<Set<string>> {
    // ID の形でない値は、uuid の列と比べると誤りになるので先に除く（ノートのない ID と同じく何も返さない）
    const ids = noteIds.filter(isUuid);
    if (ids.length === 0) return new Set();
    const rows = await this.db
      .select({ noteId: bookmarks.noteId })
      .from(bookmarks)
      .where(and(eq(bookmarks.userId, userId), inArray(bookmarks.noteId, ids)));
    return new Set(rows.map((r) => r.noteId));
  }

  async noteIdsOf(userId: string): Promise<string[]> {
    const rows = await this.db
      .select({ noteId: bookmarks.noteId })
      .from(bookmarks)
      .where(eq(bookmarks.userId, userId));
    return rows.map((r) => r.noteId);
  }

  async list(userId: string, { after, limit }: { after?: BookmarkCursor; limit: number }) {
    // 続きがあるかを知るために 1 件多く読む
    const rows = await this.db
      .select(columns)
      .from(bookmarks)
      .where(
        and(
          eq(bookmarks.userId, userId),
          after === undefined
            ? undefined
            : sql`(${bookmarks.createdAt}, ${bookmarks.noteId}) < (${after.at.toISOString()}::timestamptz, ${after.noteId}::uuid)`,
        ),
      )
      .orderBy(desc(bookmarks.createdAt), desc(bookmarks.noteId))
      .limit(limit + 1);
    const items = rows.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      next: rows.length > limit && last ? { at: last.at, noteId: last.noteId } : null,
    };
  }

  async removeAll(noteId: string): Promise<void> {
    await this.db.delete(bookmarks).where(eq(bookmarks.noteId, noteId));
  }
}
