import type { StorageCleanupRepository } from '@knowledge/core';

/** メモリーに持つ、消してよいかもしれない実体の予約。添付とユーザーのメモリー実装が共有する */
export class MemoryStorageCleanupRepository implements StorageCleanupRepository {
  /** 本文の保存と添付の整理が共有する、未使用になった日時 */
  readonly unusedSince = new Map<string, Date>();
  private readonly rows = new Map<string, { dueAt: Date; claimed: boolean }>();

  async reserve(storageKey: string, dueAt: Date): Promise<void> {
    this.rows.set(storageKey, { dueAt, claimed: false });
  }

  async claimDue(now: Date, retryAt: Date): Promise<string | null> {
    const [due] = [...this.rows]
      .filter(([, row]) => row.dueAt <= now)
      .sort(([a, x], [b, y]) => x.dueAt.getTime() - y.dueAt.getTime() || (a < b ? -1 : 1));
    if (due === undefined) return null;
    this.rows.set(due[0], { dueAt: retryAt, claimed: true });
    return due[0];
  }

  async release(storageKey: string): Promise<void> {
    if (this.rows.get(storageKey)?.claimed) this.rows.delete(storageKey);
  }

  /** 登録する実体の予約を消す。予約がないか、回収が始まっていれば false */
  take(storageKey: string): boolean {
    if (this.rows.get(storageKey)?.claimed !== false) return false;
    return this.rows.delete(storageKey);
  }
}
