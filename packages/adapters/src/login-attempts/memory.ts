import type { LoginAttemptRepository } from '@knowledge/core';

/** メモリーに持つログインの試行の回数。1 つのプロセスの中だけで数える */
export class MemoryLoginAttemptRepository implements LoginAttemptRepository {
  private readonly windows = new Map<string, { count: number; expiresAt: Date }>();

  async hit(key: string, now: Date, expiresAt: Date): Promise<{ count: number; expiresAt: Date }> {
    const current = this.windows.get(key);
    const next =
      current === undefined || current.expiresAt <= now
        ? { count: 1, expiresAt }
        : { count: current.count + 1, expiresAt: current.expiresAt };
    this.windows.set(key, next);
    return next;
  }

  async undo(key: string, expiresAt: Date): Promise<void> {
    const current = this.windows.get(key);
    if (current?.expiresAt.getTime() !== expiresAt.getTime()) return;
    this.windows.set(key, { ...current, count: current.count - 1 });
  }

  async clear(key: string): Promise<void> {
    this.windows.delete(key);
  }

  async deleteExpired(now: Date): Promise<number> {
    let deleted = 0;
    for (const [key, window] of this.windows) {
      if (window.expiresAt <= now && this.windows.delete(key)) deleted++;
    }
    return deleted;
  }
}
