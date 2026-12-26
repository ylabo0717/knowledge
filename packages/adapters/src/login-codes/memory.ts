import { timingSafeEqual } from 'node:crypto';
import type { LoginCodeRepository } from '@knowledge/core';
import { LoginCodeRows } from '../users/memory.js';
import { newChallenge, newLoginCode, sha256 } from './secrets.js';

/** メモリーに持つログインのコード。テストと手元の試行で使う。MemoryUserRepository の loginCodes を渡すと、失効の操作で一緒に消える */
export class MemoryLoginCodeRepository implements LoginCodeRepository {
  constructor(private readonly rows = new LoginCodeRows()) {}

  async issue(email: string, expiresAt: Date): Promise<{ challenge: string; code: string }> {
    const challenge = newChallenge();
    const code = newLoginCode();
    this.rows.codes.set(email, {
      challengeHash: sha256(challenge),
      codeHash: sha256(code),
      expiresAt,
    });
    return { challenge, code };
  }

  async findEmail(challenge: string, now: Date): Promise<string | null> {
    return this.find(challenge, now)?.[0] ?? null;
  }

  async consume(challenge: string, code: string, now: Date): Promise<string | null> {
    const found = this.find(challenge, now);
    if (found === undefined) return null;
    const [email, row] = found;
    if (!timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(sha256(code)))) return null;
    this.rows.codes.delete(email);
    return email;
  }

  async issueLink(email: string, expiresAt: Date): Promise<string> {
    const token = newChallenge();
    this.rows.links.set(email, { tokenHash: sha256(token), expiresAt });
    return token;
  }

  async consumeLink(token: string, now: Date): Promise<string | null> {
    const hash = sha256(token);
    const found = [...this.rows.links].find(
      ([, row]) => row.tokenHash === hash && now < row.expiresAt,
    );
    if (found === undefined) return null;
    this.rows.links.delete(found[0]);
    return found[0];
  }

  async deleteExpired(now: Date): Promise<number> {
    for (const [email, row] of this.rows.links)
      if (row.expiresAt <= now) this.rows.links.delete(email);
    let deleted = 0;
    for (const [email, row] of this.rows.codes) {
      if (row.expiresAt <= now) {
        this.rows.codes.delete(email);
        deleted += 1;
      }
    }
    return deleted;
  }

  private find(challenge: string, now: Date) {
    const hash = sha256(challenge);
    return [...this.rows.codes].find(
      ([, row]) => row.challengeHash === hash && now < row.expiresAt,
    );
  }
}
