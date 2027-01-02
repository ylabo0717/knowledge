import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AesSecretCipher } from '../cipher/aes.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresAuditLogRepository, PostgresUserRepository } from '../users/postgres.js';
import { describeWebhookRepository } from './contract.js';
import { PostgresWebhookRepository } from './postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  const cipher = new AesSecretCipher(Buffer.alloc(32, 1));

  /** 送り先のない状態と、登録する人を用意する */
  async function empty(): Promise<string> {
    await testDb.db.delete(schema.webhooks);
    await testDb.db.delete(schema.auditLogs);
    const admin = await new PostgresUserRepository(testDb.db).signIn(
      `admin-${crypto.randomUUID()}@example.com`,
      new Date('2026-12-23T09:00:00+09:00'),
    );
    return admin.id;
  }

  describeWebhookRepository('postgres', async () => ({
    adminId: await empty(),
    repository: new PostgresWebhookRepository(testDb.db, cipher),
    auditLogs: new PostgresAuditLogRepository(testDb.db),
  }));

  it('秘密の値は、前の値も含めて暗号化して保存する。鍵が替わって読めなければ渡さず、交換すれば送れるようになる', async () => {
    const actorId = await empty();
    const now = new Date('2026-12-23T10:00:00+09:00');
    const previousUntil = new Date('2026-12-24T10:00:00+09:00');
    const audit = { actorId, targetId: null, detail: null, at: now };
    const webhook = { id: uuidV7Ids.newId(), url: 'https://a.example.com/', createdBy: actorId };
    const before = new PostgresWebhookRepository(testDb.db, cipher);
    const { secret } = await before.create(
      { ...webhook, createdAt: now },
      { ...audit, action: 'webhook.created' },
    );
    const rotate = (repository: PostgresWebhookRepository) =>
      repository.rotateSecret(webhook.id, { now, previousUntil }, () => ({
        ...audit,
        action: 'webhook.secret_rotated',
      }));
    const second = await rotate(before);
    const stored = JSON.stringify(await testDb.db.select().from(schema.webhooks));
    for (const value of [secret, second?.secret ?? '']) expect(stored).not.toContain(value);
    expect(stored).not.toContain('whsec_');

    const after = new PostgresWebhookRepository(
      testDb.db,
      new AesSecretCipher(Buffer.alloc(32, 2)),
    );
    expect((await after.claimDue(0, now, now))[0]?.secrets).toBeNull();
    // 失敗して再送を待っている。前の値では署名できないので、期限もない
    const nextAttemptAt = new Date('2026-12-23T11:00:00+09:00');
    const failed = { attempts: 7, reason: 'SECRET_UNREADABLE', nextAttemptAt } as const;
    await after.recordFailed({ id: webhook.id, claimedUntil: now }, 0, failed);
    const third = await rotate(after);
    expect(third?.previousUntil).toBeNull();
    expect((await after.claimDue(0, now, now))[0]?.secrets).toEqual([third?.secret]);
  });
});
