import { timingSafeEqual } from 'node:crypto';
import type { LoginCodeRepository, SsoIdentity } from '@knowledge/core';
import { MemoryUserRepository } from '../users/memory.js';
import { newChallenge, newLoginCode, sha256 } from './secrets.js';

/** メモリーに持つログインのコード。テストと手元の試行で使う。users を渡すと、失効の操作で一緒に消える */
export class MemoryLoginCodeRepository implements LoginCodeRepository {
  private readonly codes: MemoryUserRepository['loginCodes'];
  private readonly links: MemoryUserRepository['loginLinks'];

  constructor(users = new MemoryUserRepository()) {
    this.codes = users.loginCodes;
    this.links = users.loginLinks;
  }

  async issue(
    email: string,
    expiresAt: Date,
    sso?: SsoIdentity,
  ): Promise<{ challenge: string; code: string }> {
    const challenge = newChallenge();
    const code = newLoginCode();
    this.codes.set(email, {
      challengeHash: sha256(challenge),
      codeHash: sha256(code),
      expiresAt,
      sso: sso ?? null,
    });
    return { challenge, code };
  }

  async find(
    challenge: string,
    now: Date,
  ): Promise<{ email: string; sso: SsoIdentity | null } | null> {
    const found = this.usable(challenge, now);
    return found === undefined ? null : { email: found[0], sso: found[1].sso };
  }

  async consume(challenge: string, code: string, now: Date): Promise<string | null> {
    const found = this.usable(challenge, now);
    if (found === undefined) return null;
    const [email, row] = found;
    if (!timingSafeEqual(Buffer.from(row.codeHash), Buffer.from(sha256(code)))) return null;
    this.codes.delete(email);
    return email;
  }

  async issueLink(email: string, expiresAt: Date): Promise<string> {
    const token = newChallenge();
    this.links.set(email, { tokenHash: sha256(token), expiresAt });
    return token;
  }

  async findLink(token: string, now: Date): Promise<string | null> {
    const hash = sha256(token);
    const found = [...this.links].find(([, row]) => row.tokenHash === hash && now < row.expiresAt);
    return found?.[0] ?? null;
  }

  async consumeLink(token: string, now: Date): Promise<string | null> {
    const email = await this.findLink(token, now);
    return email !== null && this.links.delete(email) ? email : null;
  }

  async deleteExpired(now: Date): Promise<number> {
    for (const [email, row] of this.links) if (row.expiresAt <= now) this.links.delete(email);
    let deleted = 0;
    for (const [email, row] of this.codes) {
      if (row.expiresAt <= now) {
        this.codes.delete(email);
        deleted += 1;
      }
    }
    return deleted;
  }

  private usable(challenge: string, now: Date) {
    const hash = sha256(challenge);
    return [...this.codes].find(([, row]) => row.challengeHash === hash && now < row.expiresAt);
  }
}
