import { createHash, randomBytes } from 'node:crypto';
import {
  type ApiToken,
  type ApiTokenRepository,
  type ApiTokenSummary,
  isTokenScope,
  type RevokedToken,
  type TokenScope,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, desc, eq, gt, gte, isNull, lte, type SQL } from 'drizzle-orm';
import { isUuid, uuidV7Ids } from '../ids/uuidv7.js';
import { auditRow } from '../users/audit-row.js';

const { apiTokens, uploadSecrets, users, sessions, auditLogs } = schema;

/** 秘密の値は保存せず、その SHA-256（小文字の 16 進）を token_hash に保存する */
const hashSecret = (secret: string) => createHash('sha256').update(secret).digest('hex');

/** 256 ビットの乱数。推測できないことだけが、持ち主以外に使わせない根拠になる */
const newSecret = () => randomBytes(32).toString('base64url');

/** 持ち主に見せる列 */
const summaryColumns = {
  id: apiTokens.id,
  name: apiTokens.name,
  scopes: apiTokens.scopes,
  createdAt: apiTokens.createdAt,
  lastUsedAt: apiTokens.lastUsedAt,
  expiresAt: apiTokens.expiresAt,
};

/** その人のまだ失効していないトークンを、すべて失効させる。ユーザーの変更と同じトランザクションで呼ぶ */
export async function revokeTokens(tx: Pick<Db, 'update'>, userId: string, at: Date) {
  await tx
    .update(apiTokens)
    .set({ revokedAt: at })
    .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)));
}

/** API トークンの保存。認証のモジュールが持つテーブル（api_tokens / upload_secrets）を読み書きし、持ち主とセッションを読む。発行と失効は監査ログに書く */
export class PostgresApiTokenRepository implements ApiTokenRepository {
  constructor(private readonly db: Db) {}

  findBySecret(secret: string): Promise<ApiToken | null> {
    return this.findOne(eq(apiTokens.tokenHash, hashSecret(secret)));
  }

  private async findOne(condition: SQL): Promise<ApiToken | null> {
    const [row] = await this.db
      .select({
        id: apiTokens.id,
        scopes: apiTokens.scopes,
        expiresAt: apiTokens.expiresAt,
        revokedAt: apiTokens.revokedAt,
        lastUsedAt: apiTokens.lastUsedAt,
        user: { id: users.id, status: users.status, role: users.role },
      })
      .from(apiTokens)
      .innerJoin(users, eq(users.id, apiTokens.userId))
      .where(condition);
    if (!row) return null;
    return {
      id: row.id,
      user: {
        id: row.user.id,
        disabled: row.user.status === 'disabled',
        role: row.user.role,
      },
      scopes: row.scopes.filter(isTokenScope),
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      lastUsedAt: row.lastUsedAt,
    };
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
    const secret = newSecret();
    const id = uuidV7Ids.newId();
    return this.db.transaction(async (tx) => {
      // 一括の失効は、ユーザーの行をロックしてからセッションを消し、トークンを失効させる。先に同じ行を押さえてから
      // セッションを見るので、失効が先なら作らず、こちらが先なら、作ったトークンも失効する
      await tx.select().from(users).where(eq(users.id, token.userId)).for('key share');
      const [live] = await tx
        .select({ id: sessions.id })
        .from(sessions)
        .where(and(eq(sessions.tokenHash, hashSecret(session)), eq(sessions.userId, token.userId)));
      if (live === undefined) return null;
      await tx.insert(apiTokens).values({ id, tokenHash: hashSecret(secret), ...token });
      await tx.insert(auditLogs).values(
        auditRow({
          actorId: token.userId,
          action: 'token.issued',
          targetId: id,
          detail: token.name,
          at: token.createdAt,
        }),
      );
      return { id, secret };
    });
  }

  async listActive(userId: string): Promise<ApiTokenSummary[]> {
    const rows = await this.db
      .select(summaryColumns)
      .from(apiTokens)
      .where(and(eq(apiTokens.userId, userId), isNull(apiTokens.revokedAt)))
      .orderBy(desc(apiTokens.createdAt), desc(apiTokens.id));
    return rows.map((row) => ({ ...row, scopes: row.scopes.filter(isTokenScope) }));
  }

  async listRevoked(userId: string, since: Date): Promise<RevokedToken[]> {
    const rows = await this.db
      .select({ ...summaryColumns, revokedAt: apiTokens.revokedAt })
      .from(apiTokens)
      .where(and(eq(apiTokens.userId, userId), gte(apiTokens.revokedAt, since)))
      .orderBy(desc(apiTokens.revokedAt), desc(apiTokens.id));
    return rows.flatMap(({ revokedAt, ...row }) =>
      revokedAt === null ? [] : [{ ...row, scopes: row.scopes.filter(isTokenScope), revokedAt }],
    );
  }

  async findName(userId: string, tokenId: string): Promise<string | null> {
    if (!isUuid(tokenId)) return null;
    const [row] = await this.db
      .select({ name: apiTokens.name })
      .from(apiTokens)
      .where(and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId)));
    return row?.name ?? null;
  }

  async revoke(userId: string, tokenId: string, at: Date): Promise<boolean> {
    if (!isUuid(tokenId)) return false;
    const own = and(eq(apiTokens.id, tokenId), eq(apiTokens.userId, userId));
    return this.db.transaction(async (tx) => {
      // もう失効していれば最初の日時を残す。読んでから書くと、同時に失効させたときに日時が入れ替わるので 1 つの文で決める
      const [revoked] = await tx
        .update(apiTokens)
        .set({ revokedAt: at })
        .where(and(own, isNull(apiTokens.revokedAt)))
        .returning({ name: apiTokens.name });
      if (revoked === undefined) {
        const [token] = await tx.select({ id: apiTokens.id }).from(apiTokens).where(own);
        return token !== undefined;
      }
      await tx.insert(auditLogs).values(
        auditRow({
          actorId: userId,
          action: 'token.revoked',
          targetId: tokenId,
          detail: revoked.name,
          at,
        }),
      );
      return true;
    });
  }

  async markUsed(tokenId: string, at: Date): Promise<void> {
    await this.db.update(apiTokens).set({ lastUsedAt: at }).where(eq(apiTokens.id, tokenId));
  }

  async createUploadSecret(tokenId: string, expiresAt: Date): Promise<string> {
    const secret = newSecret();
    await this.db
      .insert(uploadSecrets)
      .values({ secretHash: hashSecret(secret), tokenId, expiresAt });
    return secret;
  }

  async findByUploadSecret(secret: string, now: Date): Promise<ApiToken | null> {
    const [upload] = await this.db
      .select({ tokenId: uploadSecrets.tokenId })
      .from(uploadSecrets)
      .where(
        and(
          eq(uploadSecrets.secretHash, hashSecret(secret)),
          gt(uploadSecrets.expiresAt, now),
          isNull(uploadSecrets.downloadPath),
        ),
      );
    return upload === undefined ? null : this.findOne(eq(apiTokens.id, upload.tokenId));
  }

  async createDownloadSecret(tokenId: string, path: string, expiresAt: Date): Promise<string> {
    const secret = newSecret();
    await this.db
      .insert(uploadSecrets)
      .values({ secretHash: hashSecret(secret), tokenId, expiresAt, downloadPath: path });
    return secret;
  }

  async findByDownloadSecret(
    secret: string,
    now: Date,
  ): Promise<{ token: ApiToken; path: string } | null> {
    const [download] = await this.db
      .select({ tokenId: uploadSecrets.tokenId, path: uploadSecrets.downloadPath })
      .from(uploadSecrets)
      .where(
        and(eq(uploadSecrets.secretHash, hashSecret(secret)), gt(uploadSecrets.expiresAt, now)),
      );
    if (download === undefined || download.path === null) return null;
    const token = await this.findOne(eq(apiTokens.id, download.tokenId));
    return token && { token, path: download.path };
  }

  async deleteExpiredUrlSecrets(now: Date): Promise<number> {
    const deleted = await this.db
      .delete(uploadSecrets)
      .where(lte(uploadSecrets.expiresAt, now))
      .returning({ tokenId: uploadSecrets.tokenId });
    return deleted.length;
  }
}
