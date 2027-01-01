import {
  applyTaskMarks,
  type BookmarkCursor,
  type BookmarkEntry,
  type BookmarkRepository,
  type TaskMarkChange,
} from '@knowledge/core';

/** メモリーに持つブックマーク。テストや手元の試行で使う */
export class MemoryBookmarkRepository implements BookmarkRepository {
  private readonly rows: (BookmarkEntry & { userId: string })[] = [];
  /** 人 → ノート → 自分用のチェック */
  private readonly marks = new Map<string, Map<string, string[]>>();

  async add(bookmark: Parameters<BookmarkRepository['add']>[0]): Promise<void> {
    if (this.rows.some((r) => r.userId === bookmark.userId && r.noteId === bookmark.noteId)) return;
    this.rows.push({ ...bookmark, bookId: bookmark.bookId ?? null, reviewedRevision: null });
  }

  async review(userId: string, entry: BookmarkCursor, revision: number) {
    const row = this.rows.find(
      (r) =>
        r.userId === userId && r.noteId === entry.noteId && r.at.getTime() === entry.at.getTime(),
    );
    if (!row || (row.reviewedRevision ?? row.savedRevision ?? 0) > revision) return false;
    row.reviewedRevision = revision;
    return true;
  }

  async findMany(userId: string, noteIds: string[]) {
    const ids = new Set(noteIds);
    return this.rows
      .filter((r) => r.userId === userId && ids.has(r.noteId))
      .map(({ userId: _user, ...entry }) => entry);
  }

  async remove(userId: string, noteId: string): Promise<void> {
    const i = this.rows.findIndex((r) => r.userId === userId && r.noteId === noteId);
    if (i >= 0) this.rows.splice(i, 1);
  }

  async has(userId: string, noteId: string): Promise<boolean> {
    return this.rows.some((r) => r.userId === userId && r.noteId === noteId);
  }

  async hasMany(userId: string, noteIds: string[]): Promise<Set<string>> {
    return new Set(
      this.rows
        .filter((r) => r.userId === userId && noteIds.includes(r.noteId))
        .map((r) => r.noteId),
    );
  }

  async noteIdsOf(userId: string): Promise<string[]> {
    return this.rows.filter((r) => r.userId === userId).map((r) => r.noteId);
  }

  async list(userId: string, { after, limit }: { after?: BookmarkCursor; limit: number }) {
    const sorted = this.rows
      .filter((r) => r.userId === userId)
      .map(({ userId: _user, ...entry }) => entry)
      .filter((r) => after === undefined || newestFirst(after, r) < 0)
      .toSorted(newestFirst);
    const items = sorted.slice(0, limit);
    const last = items.at(-1);
    return {
      items,
      next: sorted.length > limit && last ? { at: last.at, noteId: last.noteId } : null,
    };
  }

  async taskMarks(userId: string, noteId: string): Promise<string[]> {
    return this.marks.get(userId)?.get(noteId) ?? [];
  }

  async changeTaskMarks(
    userId: string,
    noteId: string,
    change: TaskMarkChange,
    max: number,
  ): Promise<string[]> {
    const mine = this.marks.get(userId) ?? new Map<string, string[]>();
    const keys = applyTaskMarks(mine.get(noteId) ?? [], change, max);
    this.marks.set(userId, mine.set(noteId, keys));
    return keys;
  }

  async removeAll(noteId: string): Promise<void> {
    for (const mine of this.marks.values()) mine.delete(noteId);
    for (let i = this.rows.length - 1; i >= 0; i--) {
      if (this.rows[i]?.noteId === noteId) this.rows.splice(i, 1);
    }
  }
}

/** 一覧の並び（付けた日時の新しい順、同じならノートの ID の大きい順）で、a が b より前なら負、後ろなら正 */
const newestFirst = (a: BookmarkCursor, b: BookmarkCursor): number =>
  b.at.getTime() - a.at.getTime() || (a.noteId < b.noteId ? 1 : a.noteId > b.noteId ? -1 : 0);
