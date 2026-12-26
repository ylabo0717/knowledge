import type { DomainEvent, LikeRepository, LikeState } from '@knowledge/core';

/** メモリーに持ついいね。テストや手元の試行で使う */
export class MemoryLikeRepository implements LikeRepository {
  /** ノートの ID ごとの、付けた人の ID と付けた日時 */
  private readonly likes = new Map<string, Map<string, Date>>();

  /**
   * events は記録したイベントの列で、MemoryEventOutbox と共有できる（MemoryNoteRepository の events を渡すなど）
   */
  constructor(readonly events: DomainEvent[] = []) {}

  async add({ noteId, userId, at }: { noteId: string; userId: string; at: Date }): Promise<void> {
    const users = this.likes.get(noteId) ?? new Map<string, Date>();
    if (users.has(userId)) return;
    this.events.push({ type: 'note.liked', noteId, userId });
    this.likes.set(noteId, users.set(userId, at));
  }

  async remove(noteId: string, userId: string): Promise<void> {
    this.likes.get(noteId)?.delete(userId);
  }

  async removeAll(noteId: string): Promise<void> {
    this.likes.delete(noteId);
  }

  async countMany(noteIds: string[]): Promise<Map<string, number>> {
    return new Map(
      noteIds.flatMap((id) => {
        const count = this.likes.get(id)?.size ?? 0;
        return count === 0 ? [] : [[id, count] as const];
      }),
    );
  }

  async countReceived(
    noteIds: string[],
    { from, until, except }: { from: Date; until: Date; except: string },
  ): Promise<number> {
    return noteIds
      .flatMap((id) => [...(this.likes.get(id) ?? [])])
      .filter(([userId, at]) => userId !== except && from <= at && at < until).length;
  }

  async count(noteId: string, userId: string): Promise<LikeState> {
    const users = this.likes.get(noteId);
    return { count: users?.size ?? 0, liked: users?.has(userId) ?? false };
  }
}
