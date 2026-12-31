import { randomBytes } from 'node:crypto';
import type { LoginSession, SessionRepository } from '@knowledge/core';
import { uuidV7Ids } from '../ids/uuidv7.js';
import type { MemoryUserRepository } from '../users/memory.js';

/** メモリーに持つ画面のログインのセッション。持ち主は users から読む */
export class MemorySessionRepository implements SessionRepository {
  private readonly rows: MemoryUserRepository['sessions'];

  constructor(private readonly users: MemoryUserRepository) {
    this.rows = users.sessions;
  }

  /** confirmedAt を省くと、本人だと確かめた時刻が分からないセッションになる。accessGeneration を省くと、失効の回数を確かめない */
  async create({
    confirmedAt = null,
    accessGeneration,
    ...session
  }: {
    userId: string;
    expiresAt: Date;
    confirmedAt?: Date | null;
    accessGeneration?: number;
  }): Promise<string | null> {
    if (
      accessGeneration !== undefined &&
      accessGeneration !== this.users.generationOf(session.userId)
    ) {
      return null;
    }
    const secret = randomBytes(32).toString('base64url');
    this.rows.set(secret, { id: uuidV7Ids.newId(), confirmedAt, ...session });
    return secret;
  }

  async findBySecret(secret: string): Promise<LoginSession | null> {
    const row = this.rows.get(secret);
    const user = row && (await this.users.findById(row.userId));
    if (!row || !user) return null;
    return {
      id: row.id,
      user: { id: user.id, role: user.role, disabled: user.disabled },
      expiresAt: row.expiresAt,
      confirmedAt: row.confirmedAt,
    };
  }

  async deleteBySecret(secret: string): Promise<void> {
    this.rows.delete(secret);
  }

  async deleteExpired(now: Date): Promise<number> {
    let deleted = 0;
    for (const [secret, row] of this.rows) {
      if (row.expiresAt <= now && this.rows.delete(secret)) deleted++;
    }
    return deleted;
  }
}
