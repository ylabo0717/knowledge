import { randomBytes } from 'node:crypto';
import {
  type ApiToken,
  type ApiTokenRepository,
  type ApiTokenSummary,
  type AuditEntry,
  isTokenScope,
  type RevokedToken,
  type TokenScope,
} from '@knowledge/core';
import { uuidV7Ids } from '../ids/uuidv7.js';
import type { MemoryUserRepository, TokenRow } from '../users/memory.js';

const newSecret = () => randomBytes(32).toString('base64url');

const summaryOf = (row: TokenRow): ApiTokenSummary => ({
  id: row.id,
  name: row.name,
  scopes: row.scopes.filter(isTokenScope),
  createdAt: row.createdAt,
  lastUsedAt: row.lastUsedAt,
  expiresAt: row.expiresAt,
});

/** メモリーに持つ API トークン。持ち主は users から読む */
export class MemoryApiTokenRepository implements ApiTokenRepository {
  /** 一時 URL の秘密の値 → 発行に使ったトークンの ID・期限・読めるパス（アップロード用なら null） */
  private readonly urls = new Map<
    string,
    { tokenId: string; expiresAt: Date; path: string | null }
  >();

  private readonly rows: MemoryUserRepository['tokens'];

  constructor(private readonly users: MemoryUserRepository) {
    this.rows = users.tokens;
  }

  /**
   * 秘密の値を決めてトークンを書き、ID を返す。テストで、create では作れない状態（決めた秘密の値、知らないスコープ、
   * 失効や期限切れ）を一度に用意するのに使う
   */
  insert(
    token: Pick<TokenRow, 'userId' | 'scopes' | 'expiresAt' | 'revokedAt'> & { secret: string },
  ): string {
    const { secret, ...row } = token;
    const id = uuidV7Ids.newId();
    this.rows.set(secret, {
      id,
      name: 'テスト用',
      createdAt: new Date(),
      lastUsedAt: null,
      ...row,
    });
    return id;
  }

  async create(
    token: {
      userId: string;
      name: string;
      scopes: TokenScope[];
      createdAt: Date;
      expiresAt: Date | null;
    },
    session: string,
  ): Promise<{ id: string; secret: string } | null> {
    if (this.users.sessions.get(session)?.userId !== token.userId) return null;
    const secret = newSecret();
    const id = uuidV7Ids.newId();
    this.rows.set(secret, {
      id,
      ...token,
      scopes: [...token.scopes],
      lastUsedAt: null,
      revokedAt: null,
    });
    this.audit({
      actorId: token.userId,
      action: 'token.issued',
      targetId: id,
      detail: token.name,
      at: token.createdAt,
    });
    return { id, secret };
  }

  async findBySecret(secret: string): Promise<ApiToken | null> {
    return this.toToken(this.rows.get(secret));
  }

  private async toToken(row: TokenRow | undefined): Promise<ApiToken | null> {
    const user = row && (await this.users.findById(row.userId));
    if (!row || !user) return null;
    return {
      id: row.id,
      user: { id: user.id, disabled: user.disabled, role: user.role },
      scopes: row.scopes.filter(isTokenScope),
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      lastUsedAt: row.lastUsedAt,
    };
  }

  async listActive(userId: string): Promise<ApiTokenSummary[]> {
    return [...this.rows.values()]
      .filter((row) => row.userId === userId && row.revokedAt === null)
      .sort(
        (a, b) =>
          b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      )
      .map(summaryOf);
  }

  async listRevoked(userId: string, since: Date): Promise<RevokedToken[]> {
    return [...this.rows.values()]
      .flatMap((row) =>
        row.userId === userId && row.revokedAt !== null && row.revokedAt >= since
          ? [{ ...summaryOf(row), revokedAt: row.revokedAt }]
          : [],
      )
      .sort(
        (a, b) =>
          b.revokedAt.getTime() - a.revokedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
      );
  }

  async findName(userId: string, tokenId: string): Promise<string | null> {
    const row = this.byId(tokenId);
    return row?.userId === userId ? row.name : null;
  }

  async revoke(userId: string, tokenId: string, at: Date): Promise<boolean> {
    const row = this.byId(tokenId);
    if (row === undefined || row.userId !== userId) return false;
    if (row.revokedAt === null) {
      row.revokedAt = at;
      this.audit({
        actorId: userId,
        action: 'token.revoked',
        targetId: row.id,
        detail: row.name,
        at,
      });
    }
    return true;
  }

  private audit(entry: AuditEntry) {
    this.users.audits.push({ id: uuidV7Ids.newId(), ...entry });
  }

  async markUsed(tokenId: string, at: Date): Promise<void> {
    const row = this.byId(tokenId);
    if (row !== undefined) row.lastUsedAt = at;
  }

  async createUploadSecret(tokenId: string, expiresAt: Date): Promise<string> {
    const secret = newSecret();
    this.urls.set(secret, { tokenId, expiresAt, path: null });
    return secret;
  }

  async findByUploadSecret(secret: string, now: Date): Promise<ApiToken | null> {
    const url = this.urls.get(secret);
    if (url === undefined || url.expiresAt <= now || url.path !== null) return null;
    return this.toToken(this.byId(url.tokenId));
  }

  async createDownloadSecret(tokenId: string, path: string, expiresAt: Date): Promise<string> {
    const secret = newSecret();
    this.urls.set(secret, { tokenId, expiresAt, path });
    return secret;
  }

  async findByDownloadSecret(
    secret: string,
    now: Date,
  ): Promise<{ token: ApiToken; path: string } | null> {
    const url = this.urls.get(secret);
    if (url === undefined || url.expiresAt <= now || url.path === null) return null;
    const token = await this.toToken(this.byId(url.tokenId));
    return token && { token, path: url.path };
  }

  async deleteExpiredUrlSecrets(now: Date): Promise<number> {
    const expired = [...this.urls].filter(([, { expiresAt }]) => expiresAt <= now);
    for (const [secret] of expired) this.urls.delete(secret);
    return expired.length;
  }

  /** 依頼（MemoryOperationRequestRepository）が見せる、トークンの名前と失効 */
  summaryOf(tokenId: string): { name: string; revokedAt: Date | null } {
    const { name = '', revokedAt = null } = this.byId(tokenId) ?? {};
    return { name, revokedAt };
  }

  private byId(tokenId: string): TokenRow | undefined {
    // uuid は大文字小文字を区別しない（PostgreSQL の uuid 列と同じ）。作る ID は小文字
    return [...this.rows.values()].find((row) => row.id === tokenId.toLowerCase());
  }
}
