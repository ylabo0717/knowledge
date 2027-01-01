import { createHash } from 'node:crypto';
import type { UserRole } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { deleteSessions, PostgresSessionRepository } from '../sessions/postgres.js';
import { newSession } from '../testing/new-session.js';
import { PostgresAuditLogRepository } from '../users/postgres.js';
import { describeApiTokenRepository } from './contract.js';
import { PostgresApiTokenRepository, revokeTokens } from './postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  async function insertUser({ disabled, role }: { disabled: boolean; role?: UserRole }) {
    const id = uuidV7Ids.newId();
    const handle = `user-${id}`;
    await testDb.db.insert(schema.users).values({
      id,
      email: `${handle}@example.com`,
      handle,
      displayName: 'テスト 太郎',
      status: disabled ? 'disabled' : 'active',
      ...(role && { role }),
    });
    return id;
  }

  /** トークンを書く。token_hash は秘密の値の SHA-256（小文字の 16 進） */
  async function insert(
    t: { userId: string; secret: string; scopes: string[] },
    tokenHash = sha256(t.secret),
  ) {
    const id = uuidV7Ids.newId();
    await testDb.db
      .insert(schema.apiTokens)
      .values({ id, userId: t.userId, name: 'テスト用', tokenHash, scopes: t.scopes });
    return id;
  }

  describeApiTokenRepository('postgres', async () => ({
    repository: new PostgresApiTokenRepository(testDb.db),
    sessions: new PostgresSessionRepository(testDb.db),
    auditLogs: new PostgresAuditLogRepository(testDb.db),
    insertUser,
    insert: (t) => insert(t),
  }));

  describe('PostgresApiTokenRepository', () => {
    it('token_hash に保存した SHA-256（小文字の 16 進）と、秘密の値を照らし合わせる', async () => {
      const userId = await insertUser({ disabled: false });
      // SHA-256("abc") の既知の値（FIPS 180-2 の例）
      const id = await insert(
        { userId, secret: 'abc', scopes: ['notes:read'] },
        'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
      );
      const repository = new PostgresApiTokenRepository(testDb.db);
      expect((await repository.findBySecret('abc'))?.id).toBe(id);
    });

    it('作るときは秘密の値を保存せず、その SHA-256 を token_hash に保存する', async () => {
      const userId = await insertUser({ disabled: false });
      const repository = new PostgresApiTokenRepository(testDb.db);
      const createdAt = new Date('2026-11-28T10:00:00+09:00');
      const session = await newSession(new PostgresSessionRepository(testDb.db), {
        userId,
        createdAt,
        expiresAt: createdAt,
      });
      const created = await repository.create(
        { userId, name: 'Claude Code', scopes: ['notes:read'], createdAt, expiresAt: null },
        session,
      );
      if (created === null) throw new Error('セッションがあるのに作れない');
      const { id, secret } = created;
      const [row] = await testDb.db
        .select()
        .from(schema.apiTokens)
        .where(eq(schema.apiTokens.id, id));
      expect(row?.tokenHash).toBe(sha256(secret));
      expect(JSON.stringify(row)).not.toContain(secret);
    });

    it('一括の失効と同時に発行を頼んでも、失効したセッションのトークンは残らない', async () => {
      const userId = await insertUser({ disabled: false });
      const at = new Date('2026-11-28T10:00:00+09:00');
      const session = await newSession(new PostgresSessionRepository(testDb.db), {
        userId,
        createdAt: at,
        expiresAt: at,
      });
      const gate = createDb(testDb.url);
      const issuer = createDb(testDb.url);
      const repository = new PostgresApiTokenRepository(issuer.db);
      try {
        let issuing: Promise<unknown> | undefined;
        await gate.db.transaction(async (tx) => {
          // PostgresUserRepository の revokeAccess と同じ順
          await tx.select().from(schema.users).where(eq(schema.users.id, userId)).for('update');
          const token = { userId, name: 'x', scopes: [], createdAt: at, expiresAt: null };
          ({ finished: issuing } = await testDb.untilQueued(() =>
            repository.create(token, session),
          ));
          await deleteSessions(tx, userId);
          await revokeTokens(tx, userId, at);
        });
        expect(await issuing).toBeNull();
        expect(await repository.listActive(userId)).toEqual([]);
      } finally {
        await Promise.all([gate.close(), issuer.close()]);
      }
    });

    it('アップロード用の秘密の値も保存せず、その SHA-256 だけを保存する', async () => {
      const userId = await insertUser({ disabled: false });
      const id = await insert({ userId, secret: `secret-${userId}`, scopes: ['notes:write'] });
      const secret = await new PostgresApiTokenRepository(testDb.db).createUploadSecret(
        id,
        new Date('2026-11-28T10:10:00+09:00'),
      );
      const rows = await testDb.db
        .select()
        .from(schema.uploadSecrets)
        .where(eq(schema.uploadSecrets.tokenId, id));
      expect(rows.map((row) => row.secretHash)).toEqual([sha256(secret)]);
    });
  });
});
