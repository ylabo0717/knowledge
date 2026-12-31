import type { SessionRepository, UserRole } from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { newSession } from '../testing/new-session.js';

/** 共通テストに渡すもの */
export interface SessionRepositoryFixture {
  repository: SessionRepository;
  /** セッションの持ち主になるユーザーを書き、ID を返す */
  insertUser(user: { role: UserRole; disabled: boolean }): Promise<string>;
}

/**
 * セッションの保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 */
export function describeSessionRepository(
  name: string,
  create: () => Promise<SessionRepositoryFixture>,
) {
  describe(`SessionRepository: ${name}`, () => {
    const createdAt = new Date('2026-11-27T10:00:00.123+09:00');
    const expiresAt = new Date('2026-12-04T10:00:00.456+09:00');

    it('作ったセッションを、返した秘密の値で読み出せる', async () => {
      const f = await create();
      const userId = await f.insertUser({ role: 'admin', disabled: false });
      for (const confirmedAt of [createdAt, null]) {
        const secret = await newSession(f.repository, {
          userId,
          createdAt,
          expiresAt,
          confirmedAt,
        });
        expect(await f.repository.findBySecret(secret)).toEqual({
          id: expect.any(String),
          user: { id: userId, role: 'admin', disabled: false },
          expiresAt,
          confirmedAt,
        });
      }
    });

    it('秘密の値は作るたびに違い、推測しにくい長さがある', async () => {
      const f = await create();
      const userId = await f.insertUser({ role: 'member', disabled: false });
      const secrets = await Promise.all(
        [1, 2, 3].map(() => newSession(f.repository, { userId, createdAt, expiresAt })),
      );
      expect(new Set(secrets).size).toBe(3);
      for (const secret of secrets) expect(secret.length).toBeGreaterThanOrEqual(43);
    });

    it('持ち主の失効の回数がいまと違えば、作らず null。いない人も同じ', async () => {
      const f = await create();
      const userId = await f.insertUser({ role: 'member', disabled: false });
      const session = { userId, createdAt, expiresAt, confirmedAt: null };
      expect(await f.repository.create({ ...session, accessGeneration: 1 })).toBeNull();
      const nobody = { ...session, userId: crypto.randomUUID(), accessGeneration: 0 };
      expect(await f.repository.create(nobody)).toBeNull();
    });

    it('持ち主が無効になったら、それを返す（使えるかは中核が決める）', async () => {
      const f = await create();
      const userId = await f.insertUser({ role: 'member', disabled: true });
      const secret = await newSession(f.repository, { userId, createdAt, expiresAt });
      expect((await f.repository.findBySecret(secret))?.user.disabled).toBe(true);
    });

    it('秘密の値が 1 文字でも違えば見つからない', async () => {
      const f = await create();
      const userId = await f.insertUser({ role: 'member', disabled: false });
      const secret = await newSession(f.repository, { userId, createdAt, expiresAt });
      for (const other of [secret.slice(1), `${secret}a`, secret.toUpperCase(), '']) {
        if (other !== secret) expect(await f.repository.findBySecret(other)).toBeNull();
      }
    });

    it('消したセッションは見つからず、ほかのセッションは残る', async () => {
      const f = await create();
      const userId = await f.insertUser({ role: 'member', disabled: false });
      const gone = await newSession(f.repository, { userId, createdAt, expiresAt });
      const kept = await newSession(f.repository, { userId, createdAt, expiresAt });
      await f.repository.deleteBySecret(gone);
      expect(await f.repository.findBySecret(gone)).toBeNull();
      expect(await f.repository.findBySecret(kept)).not.toBeNull();
      // もうないセッションを消しても何も起きない
      await f.repository.deleteBySecret(gone);
    });

    it('期限（expiresAt ちょうどを含む）が過ぎたセッションだけを消し、消した数を返す', async () => {
      const f = await create();
      const userId = await f.insertUser({ role: 'member', disabled: false });
      const now = new Date('2026-11-28T10:00:00.789+09:00');
      const expired = await newSession(f.repository, {
        userId,
        createdAt,
        expiresAt: now,
      });
      const live = await newSession(f.repository, {
        userId,
        createdAt,
        expiresAt: new Date(now.getTime() + 1),
      });
      expect(await f.repository.deleteExpired(now)).toBe(1);
      expect(await f.repository.findBySecret(expired)).toBeNull();
      expect(await f.repository.findBySecret(live)).not.toBeNull();
      expect(await f.repository.deleteExpired(now)).toBe(0);
    });
  });
}
