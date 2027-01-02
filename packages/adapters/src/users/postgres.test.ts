import { SsoLinkUnconfirmedError } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { describeLoginAttemptRepository } from '../login-attempts/contract.js';
import { PostgresLoginAttemptRepository } from '../login-attempts/postgres.js';
import { describeLoginCodeRepository } from '../login-codes/contract.js';
import { PostgresLoginCodeRepository } from '../login-codes/postgres.js';
import { describeSessionRepository } from '../sessions/contract.js';
import { PostgresSessionRepository } from '../sessions/postgres.js';
import { PostgresStorageCleanupRepository } from '../storage-cleanups/postgres.js';
import { newSession } from '../testing/new-session.js';
import { PostgresApiTokenRepository } from '../tokens/postgres.js';
import { describeUserRepository } from './contract.js';
import {
  PostgresAuditLogRepository,
  PostgresSiteSettingsRepository,
  PostgresUserRepository,
} from './postgres.js';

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

  async function insertUser(u: {
    email?: string;
    handle?: string;
    role: 'member' | 'admin';
    disabled: boolean;
  }) {
    const id = uuidV7Ids.newId();
    const handle = u.handle ?? `user-${id}`;
    await testDb.db.insert(schema.users).values({
      id,
      email: u.email ?? `${handle}@example.com`,
      handle,
      displayName: 'テスト 太郎',
      status: u.disabled ? 'disabled' : 'active',
      role: u.role,
    });
    return id;
  }

  describeUserRepository('postgres', async () => {
    await testDb.db.delete(schema.storageCleanups);
    return {
      repository: new PostgresUserRepository(testDb.db),
      auditLogs: new PostgresAuditLogRepository(testDb.db),
      sessions: new PostgresSessionRepository(testDb.db),
      tokens: new PostgresApiTokenRepository(testDb.db),
      loginCodes: new PostgresLoginCodeRepository(testDb.db),
      siteSettings: new PostgresSiteSettingsRepository(testDb.db),
      cleanups: new PostgresStorageCleanupRepository(testDb.db),
      insertUser,
    };
  });

  describeSessionRepository('postgres', async () => ({
    repository: new PostgresSessionRepository(testDb.db),
    insertUser,
  }));

  describeLoginAttemptRepository(
    'postgres',
    async () => new PostgresLoginAttemptRepository(testDb.db),
  );

  describeLoginCodeRepository('postgres', async () => new PostgresLoginCodeRepository(testDb.db));

  it('PostgresLoginCodeRepository はアドレスのほかに、コードも秘密の値もそのまま保存しない', async () => {
    const email = `user-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const { challenge, code } = await new PostgresLoginCodeRepository(testDb.db).issue(
      email,
      new Date('2026-12-15T10:10:00+09:00'),
    );
    const [row] = await testDb.db
      .select()
      .from(schema.loginCodes)
      .where(eq(schema.loginCodes.email, email));
    expect(row?.challengeHash).not.toContain(challenge);
    expect(row?.codeHash).not.toBe(code);
    expect(row?.codeHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('PostgresLoginAttemptRepository は数える単位をそのまま保存しない', async () => {
    const key = `password-typed-as-username-${crypto.randomUUID()}`;
    const now = new Date('2026-11-27T10:00:00+09:00');
    await new PostgresLoginAttemptRepository(testDb.db).hit(key, now, now);
    const rows = await testDb.db.select().from(schema.loginAttempts);
    expect(rows.some((r) => r.keyHash.includes(key))).toBe(false);
    expect(rows.length).toBeGreaterThan(0);
  });

  it.each([
    { name: 'まだ保存していない設定', base: null },
    {
      name: '保存した設定',
      base: {
        defaultEditorMode: 'live' as const,
        searchParaphrases: [],
        fileMaxMib: 100,
        uploadQuotaGib: null,
        showProfileEmail: false,
        linkCards: true,
        linkCardExcludedHosts: [],
        timeZone: 'Asia/Tokyo',
      },
    },
  ])(
    'PostgresSiteSettingsRepository は、$name を 2 人が同時に変えたら、先に書いた人の分だけを残す',
    async ({ base }) => {
      const { siteSettings } = schema;
      const [first, second] = [createDb(testDb.url), createDb(testDb.url)];
      const at = new Date('2026-12-24T10:00:00+09:00');
      const audit = {
        actorId: null,
        action: 'settings.changed' as const,
        targetId: null,
        detail: null,
        at,
      };
      const settingsOf = (pair: string[]) => ({
        defaultEditorMode: 'live' as const,
        searchParaphrases: [pair],
        fileMaxMib: 100,
        uploadQuotaGib: null,
        showProfileEmail: false,
        linkCards: true,
        linkCardExcludedHosts: [],
        timeZone: 'Asia/Tokyo',
      });
      try {
        await testDb.db.delete(siteSettings);
        if (base !== null) await testDb.db.insert(siteSettings).values({ ...base, updatedAt: at });
        // 先に書いた人のトランザクションが終わる前に、あとの人が書きに来る
        let saving: Promise<boolean> | undefined;
        await first.db.transaction(async (tx) => {
          const values = { ...settingsOf(['稟議', '決裁']), updatedAt: at };
          await tx
            .insert(siteSettings)
            .values(values)
            .onConflictDoUpdate({ target: siteSettings.id, set: values });
          ({ finished: saving } = await testDb.untilQueued(() =>
            new PostgresSiteSettingsRepository(second.db).update(
              settingsOf(['PC', 'パソコン']),
              base,
              audit,
            ),
          ));
        });
        expect(await saving).toBe(false);
        expect(await new PostgresSiteSettingsRepository(testDb.db).get()).toEqual(
          settingsOf(['稟議', '決裁']),
        );
      } finally {
        await first.close();
        await second.close();
      }
    },
  );

  it('PostgresSessionRepository と、ログインのリンクは、秘密の値をそのまま保存しない', async () => {
    const at = new Date('2026-12-15T10:00:00+09:00');
    const session = { createdAt: at, expiresAt: new Date('2026-12-22T10:00:00+09:00') };
    const userId = await insertUser({ role: 'member', disabled: false });
    const secret = await newSession(new PostgresSessionRepository(testDb.db), {
      userId,
      ...session,
    });
    const email = `user-${crypto.randomUUID().slice(0, 8)}@example.com`;
    const link = await new PostgresLoginCodeRepository(testDb.db).issueLink(
      email,
      session.expiresAt,
    );
    const [saved] = await testDb.db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.userId, userId));
    const [savedLink] = await testDb.db
      .select()
      .from(schema.loginLinks)
      .where(eq(schema.loginLinks.email, email));
    expect(saved?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(saved)).not.toContain(secret);
    expect(savedLink?.tokenHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(savedLink)).not.toContain(link);
  });

  describe('PostgresUserRepository', () => {
    it('2 人の管理者が同時に相手を外しても、管理者が 1 人は残る', async () => {
      const [first, second] = [createDb(testDb.url), createDb(testDb.url)];
      const alice = await insertUser({ role: 'admin', disabled: false });
      const bob = await insertUser({ role: 'admin', disabled: false });
      const audit = {
        actorId: bob,
        action: 'user.role_changed' as const,
        targetId: alice,
        detail: null,
        at: new Date('2026-12-24T10:00:00+09:00'),
      };
      try {
        let answer: Promise<unknown> | undefined;
        // alice が bob を外すトランザクションが終わる前に、bob が alice を外しに来る
        await first.db.transaction(async (tx) => {
          await tx.update(schema.users).set({ role: 'member' }).where(eq(schema.users.id, bob));
          ({ finished: answer } = await testDb.untilQueued(() =>
            new PostgresUserRepository(second.db).setRole(alice, 'member', audit),
          ));
        });
        expect(await answer).toBe('actor_not_admin');
        expect(await new PostgresUserRepository(testDb.db).findById(alice)).toMatchObject({
          role: 'admin',
        });
      } finally {
        await first.close();
        await second.close();
      }
    });

    it.each(['セッション', 'SSO の紐付け'])(
      '一括の失効の途中に終えようとしたログインは、%sを残さない',
      async (kind) => {
        const users = new PostgresUserRepository(testDb.db);
        const at = new Date('2026-11-27T10:00:00+09:00');
        const user = await users.signIn(`user-${crypto.randomUUID().slice(0, 8)}@example.com`, at);
        const sso = { issuer: 'https://idp.example.com', subject: crypto.randomUUID() };
        const gate = createDb(testDb.url);
        const login = createDb(testDb.url);
        try {
          let ending: Promise<unknown> | undefined;
          await gate.db.transaction(async (tx) => {
            // revokeAccess と同じ順
            const own = eq(schema.users.id, user.id);
            await tx.select().from(schema.users).where(own).for('update');
            ({ finished: ending } = await testDb.untilQueued(() =>
              (kind === 'セッション'
                ? new PostgresSessionRepository(login.db).create({
                    userId: user.id,
                    createdAt: at,
                    expiresAt: at,
                    confirmedAt: null,
                    accessGeneration: 0,
                  })
                : new PostgresUserRepository(login.db).signIn(user.email, at, {
                    sso,
                    linkConfirmedAt: 0,
                  })
              ).catch((error) => error),
            ));
            await tx.update(schema.users).set({ accessGeneration: 1 }).where(own);
          });
          expect(await ending).toEqual(
            kind === 'セッション' ? null : new SsoLinkUnconfirmedError(),
          );
          expect(await users.findBySsoIdentity(sso)).toBeNull();
        } finally {
          await Promise.all([gate.close(), login.close()]);
        }
      },
    );

    it('ログイン方式（email とアドレス）との紐付けに最終ログインを記録する', async () => {
      const repository = new PostgresUserRepository(testDb.db);
      const email = `user-${crypto.randomUUID().slice(0, 8)}@example.com`;
      const first = new Date('2026-11-27T10:00:00.123+09:00');
      const later = new Date('2026-11-28T09:00:00.456+09:00');
      const { id } = await repository.signIn(email, first);
      await repository.signIn(email, later);
      const identities = await testDb.db
        .select()
        .from(schema.userIdentities)
        .where(eq(schema.userIdentities.userId, id));
      expect(identities).toEqual([
        expect.objectContaining({ provider: 'email', subject: email, lastLoginAt: later }),
      ]);
    });
  });
});
