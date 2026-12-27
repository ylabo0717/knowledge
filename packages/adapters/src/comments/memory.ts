import {
  type Attachment,
  attachmentIdsIn,
  type CommentAddResult,
  type CommentEdit,
  type CommentEditResult,
  type CommentRepository,
  type DayCount,
  type DomainEvent,
  type IdempotencyKey,
  type KeyedComment,
  type LikeState,
  type NewComment,
  type StoredComment,
  tokyoDay,
} from '@knowledge/core';
import type { MemoryUserRepository } from '../users/memory.js';
import { commentVersion } from './version.js';

/** メモリーに持つコメントの行。書いた人は ID だけを持ち、読むときに users から引く */
type CommentRow = Omit<StoredComment, 'author'> & {
  authorId: string;
  /** 投稿の要求の Idempotency-Key。書いた人ごとに一意 */
  idempotency: IdempotencyKey | null;
};

/** メモリーに持つコメント。テストや手元の試行で使う */
export class MemoryCommentRepository implements CommentRepository {
  /** 書いた順 */
  private readonly rows: CommentRow[] = [];
  /** コメントの ID ごとの、いいねを付けた人の ID */
  private readonly likes = new Map<string, Set<string>>();

  /**
   * events は記録したイベントの列で、MemoryEventOutbox と共有できる（MemoryNoteRepository の events を渡すなど）
   */
  constructor(
    private readonly users: MemoryUserRepository,
    readonly events: DomainEvent[] = [],
  ) {}

  async add({ at, ...comment }: NewComment): Promise<CommentAddResult> {
    if (comment.parentId !== null && !this.rows.some((r) => r.id === comment.parentId)) {
      return { kind: 'parent_gone' };
    }
    const existing = comment.idempotency && this.keyed(comment.authorId, comment.idempotency.key);
    if (existing) return { kind: 'exists', ...existing };
    const row: CommentRow = { ...comment, createdAt: at, editedAt: null, deletedAt: null };
    this.rows.push(row);
    this.events.push({ type: 'comment.posted', noteId: comment.noteId, commentId: comment.id });
    return { kind: 'added', comment: this.toStored(row) };
  }

  async findByIdempotencyKey(authorId: string, key: string): Promise<KeyedComment | null> {
    return this.keyed(authorId, key);
  }

  async findById(id: string): Promise<StoredComment | null> {
    const row = this.rows.find((r) => r.id === id);
    return row === undefined ? null : this.toStored(row);
  }

  async findMany(ids: string[]): Promise<StoredComment[]> {
    return this.rows.filter((r) => ids.includes(r.id)).map((r) => this.toStored(r));
  }

  versionForNote(noteId: string): string {
    return commentVersion(this.rows.filter((r) => r.noteId === noteId && r.deletedAt === null));
  }

  async listByNote(noteId: string): Promise<StoredComment[]> {
    return this.rows
      .filter((r) => r.noteId === noteId)
      .toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1))
      .map((r) => this.toStored(r));
  }

  async edit(
    id: string,
    { at, baseEditedAt, ...edit }: CommentEdit,
  ): Promise<CommentEditResult | null> {
    const row = this.rows.find((r) => r.id === id && r.deletedAt === null);
    if (row === undefined) return null;
    if (baseEditedAt !== undefined && row.editedAt?.getTime() !== baseEditedAt?.getTime()) {
      return { kind: 'changed', current: this.toStored(row) };
    }
    Object.assign(row, { ...edit, editedAt: at });
    if (row.mentionedUserIds.length > 0) {
      this.events.push({ type: 'comment.edited', noteId: row.noteId, commentId: row.id });
    }
    return { kind: 'edited', comment: this.toStored(row) };
  }

  async softDelete(id: string, at: Date): Promise<void> {
    const row = this.rows.find((r) => r.id === id && r.deletedAt === null);
    if (row === undefined) return;
    row.body = '';
    row.html = '';
    row.mentionedUserIds = [];
    row.quote = null;
    row.deletedAt = at;
  }

  async countHumanByDay(authorId: string, since: Date): Promise<DayCount[]> {
    const counts = new Map<string, number>();
    for (const r of this.rows) {
      if (r.authorId !== authorId || r.authorType !== 'human') continue;
      if (r.deletedAt !== null || r.createdAt < since) continue;
      const day = tokyoDay(r.createdAt);
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }
    return [...counts].map(([day, count]) => ({ day, count }));
  }

  async noteIdsUsingAttachment({
    id,
    uploaderId,
  }: Pick<Attachment, 'id' | 'uploaderId'>): Promise<string[]> {
    const using = this.rows.filter(
      (r) =>
        r.authorId === uploaderId &&
        r.deletedAt === null &&
        attachmentIdsIn(r.body).includes(id.toLowerCase()),
    );
    return [...new Set(using.map((r) => r.noteId))];
  }

  async usedAttachmentIds(ids: string[]): Promise<string[]> {
    const used = new Set(
      this.rows.flatMap((r) => (r.deletedAt === null ? attachmentIdsIn(r.body) : [])),
    );
    return ids.filter((id) => used.has(id));
  }

  async noteIdsCommentedBy(authorId: string, limit: number): Promise<string[]> {
    const written = this.rows
      .filter((r) => r.authorId === authorId && r.authorType === 'human' && r.deletedAt === null)
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime());
    return [...new Set(written.map((r) => r.noteId))].slice(0, limit);
  }

  async like({ commentId, userId }: { commentId: string; userId: string }): Promise<boolean> {
    const row = this.rows.find((r) => r.id === commentId && r.deletedAt === null);
    if (row === undefined) return false;
    const users = this.likes.get(commentId) ?? new Set<string>();
    if (users.has(userId)) return true;
    this.likes.set(commentId, users.add(userId));
    this.events.push({ type: 'comment.liked', noteId: row.noteId, commentId, userId });
    return true;
  }

  async unlike(commentId: string, userId: string): Promise<void> {
    this.likes.get(commentId)?.delete(userId);
  }

  async likesOf(commentIds: string[], userId: string): Promise<Map<string, LikeState>> {
    return new Map(
      commentIds.flatMap((id) => {
        const users = this.likes.get(id);
        if (users === undefined || users.size === 0) return [];
        return [[id, { count: users.size, liked: users.has(userId) }] as const];
      }),
    );
  }

  async countMany(noteIds: string[]): Promise<Map<string, number>> {
    const asked = new Set(noteIds);
    const counts = new Map<string, number>();
    for (const { noteId, deletedAt } of this.rows) {
      if (deletedAt === null && asked.has(noteId))
        counts.set(noteId, (counts.get(noteId) ?? 0) + 1);
    }
    return counts;
  }

  async removeAll(noteId: string): Promise<void> {
    for (const r of this.rows) if (r.noteId === noteId) this.likes.delete(r.id);
    this.rows.splice(0, this.rows.length, ...this.rows.filter((r) => r.noteId !== noteId));
  }

  private keyed(authorId: string, key: string): KeyedComment | null {
    const row = this.rows.find((r) => r.authorId === authorId && r.idempotency?.key === key);
    if (!row?.idempotency) return null;
    return { fingerprint: row.idempotency.fingerprint, comment: this.toStored(row) };
  }

  /** 行に書いた人を付ける。書いた人は users から消さないので、いなければ用意の誤り */
  private toStored({ authorId, idempotency: _, ...row }: CommentRow): StoredComment {
    const author = this.users.owner(authorId);
    if (author === null) throw new Error(`コメントを書いた人（${authorId}）が users にいない`);
    return { ...row, author };
  }
}
