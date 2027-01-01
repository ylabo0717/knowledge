import { avatarStorageKey } from '@knowledge/core';
import { createDb, type Db, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresAttachmentRepository } from '../attachments/postgres.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresLinkCardRepository } from '../link-cards/postgres.js';
import { PostgresUserRepository } from '../users/postgres.js';
import { describeStorageCleanupRepository } from './contract.js';
import { PostgresStorageCleanupRepository } from './postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;
  /** 登録の途中のトランザクションを開いたまま、別の接続から回収を動かすために使う */
  let other: ReturnType<typeof createDb>;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
    other = createDb(testDb.url);
  });

  afterAll(async () => {
    await other?.close();
    await testDb?.drop();
  });

  describeStorageCleanupRepository('postgres', async () => {
    await other.db.delete(schema.storageCleanups);
    return {
      cleanups: new PostgresStorageCleanupRepository(other.db),
      attachments: new PostgresAttachmentRepository(other.db),
      users: new PostgresUserRepository(other.db),
      linkCards: new PostgresLinkCardRepository(other.db),
    };
  });

  describe('登録・切替の途中（コミットの前）', () => {
    const at = new Date('2026-12-21T10:00:00+09:00');
    const retryAt = new Date('2026-12-21T10:05:00+09:00');

    async function setup() {
      await testDb.db.delete(schema.storageCleanups);
      const cleanups = new PostgresStorageCleanupRepository(testDb.db);
      const users = new PostgresUserRepository(testDb.db);
      const { id: userId } = await users.signIn(`user-${crypto.randomUUID()}@example.com`, at);
      return { cleanups, users, userId };
    }

    it('登録の途中の実体は回収に渡さない。登録が確定したら予約はない', async () => {
      const { cleanups, userId } = await setup();
      const id = uuidV7Ids.newId();
      const storageKey = `attachments/${id}`;
      await cleanups.reserve(storageKey, at);
      await other.db.transaction(async (tx) => {
        const created = await new PostgresAttachmentRepository(tx as unknown as Db).create({
          id,
          uploaderId: userId,
          storageKey,
          filename: 'a.png',
          contentType: 'image/png',
          imageSize: null,
          size: 1,
          sha256: 'ab'.repeat(32),
          createdAt: at,
        });
        expect(created).toBe(true);
        expect(await cleanups.claimDue(at, retryAt)).toBeNull();
      });
      expect(await cleanups.claimDue(at, retryAt)).toBeNull();
    });

    it('切替が取り消されたら、新しい画像の予約は残り、前の画像は予約されない', async () => {
      const { cleanups, users, userId } = await setup();
      const [previous, next] = [uuidV7Ids.newId(), uuidV7Ids.newId()];
      await cleanups.reserve(avatarStorageKey(previous), at);
      await users.setAvatar(userId, previous, at, null);
      await cleanups.reserve(avatarStorageKey(next), at);
      const rollback = new Error('取り消す');
      await expect(
        other.db.transaction(async (tx) => {
          await new PostgresUserRepository(tx as unknown as Db).setAvatar(
            userId,
            next,
            at,
            previous,
          );
          expect(await cleanups.claimDue(at, retryAt)).toBeNull();
          throw rollback;
        }),
      ).rejects.toBe(rollback);
      expect((await users.findById(userId))?.avatarId).toBe(previous);
      expect(await cleanups.claimDue(at, retryAt)).toBe(avatarStorageKey(next));
      expect(await cleanups.claimDue(at, retryAt)).toBeNull();
    });
  });
});
