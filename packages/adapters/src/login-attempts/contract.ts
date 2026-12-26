import type { LoginAttemptRepository } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/**
 * ログインの試行の回数の接続口に共通のテスト。
 * どの実装も、このテストを通ること。create はテストごとに呼び、テストはそれぞれ別の key を使う。
 */
export function describeLoginAttemptRepository(
  name: string,
  create: () => Promise<LoginAttemptRepository>,
) {
  describe(`LoginAttemptRepository: ${name}`, () => {
    const t0 = new Date('2026-11-27T10:00:00.123+09:00');
    const end = new Date(t0.getTime() + 15 * 60 * 1000);
    const later = (ms: number) => new Date(t0.getTime() + ms);
    const key = () => `user-${crypto.randomUUID()}`;

    it('最初の試行で回数 1 の窓を始め、窓の間は終わりを変えずに数える', async () => {
      const repository = await create();
      const k = key();
      expect(await repository.hit(k, t0, end)).toEqual({ count: 1, expiresAt: end });
      expect(await repository.hit(k, later(1000), later(1000 + 15 * 60 * 1000))).toEqual({
        count: 2,
        expiresAt: end,
      });
    });

    it('窓の終わりちょうどから、新しい窓で数え直す', async () => {
      const repository = await create();
      const k = key();
      await repository.hit(k, t0, end);
      await repository.hit(k, t0, end);
      const next = later(30 * 60 * 1000);
      expect(await repository.hit(k, end, next)).toEqual({ count: 1, expiresAt: next });
    });

    it('key ごとに数え、消した key は数え直す', async () => {
      const repository = await create();
      const [a, b] = [key(), key()];
      await repository.hit(a, t0, end);
      await repository.hit(a, t0, end);
      expect(await repository.hit(b, t0, end)).toEqual({ count: 1, expiresAt: end });
      await repository.clear(a);
      expect(await repository.hit(a, t0, end)).toEqual({ count: 1, expiresAt: end });
      // ない key を消しても何も起きない
      await repository.clear(key());
    });

    it('数えた 1 回を取り消す。窓の終わりは変えず、数え直したあとの窓と、ほかの key の回数は変えない', async () => {
      const repository = await create();
      const [k, other] = [key(), key()];
      await repository.hit(k, t0, end);
      await repository.hit(other, t0, end);
      await repository.hit(k, t0, end);
      await repository.undo(k, end);
      expect(await repository.hit(k, later(1000), later(1000 + 15 * 60 * 1000))).toEqual({
        count: 2,
        expiresAt: end,
      });
      expect((await repository.hit(other, t0, end)).count).toBe(2);

      const next = later(30 * 60 * 1000);
      expect(await repository.hit(k, end, next)).toEqual({ count: 1, expiresAt: next });
      // 前の窓で数えた 1 回は、もう数えていない
      await repository.undo(k, end);
      expect(await repository.hit(k, end, next)).toEqual({ count: 2, expiresAt: next });
      // ない key を取り消しても何も起きない
      await repository.undo(key(), end);
    });

    it('同時の試行も数え落とさない', async () => {
      const repository = await create();
      const k = key();
      const results = await Promise.all(
        Array.from({ length: 20 }, () => repository.hit(k, t0, end)),
      );
      expect(results.map((r) => r.count).sort((x, y) => x - y)).toEqual(
        Array.from({ length: 20 }, (_, i) => i + 1),
      );
    });

    it('終わり（ちょうどを含む）が過ぎた窓だけを消し、消した数を返す', async () => {
      const repository = await create();
      // ほかのテストの窓（t0 から 15 分後に終わる）より前の時刻で確かめる
      const now = new Date('2026-11-26T10:00:00.456+09:00');
      const [gone, kept] = [key(), key()];
      await repository.hit(gone, later(-48 * 3600 * 1000), now);
      await repository.hit(kept, later(-48 * 3600 * 1000), new Date(now.getTime() + 1));
      expect(await repository.deleteExpired(now)).toBe(1);
      expect(await repository.deleteExpired(now)).toBe(0);
      // 残した窓は数え続け、消した窓は数え直す
      expect((await repository.hit(kept, now, end)).count).toBe(2);
      expect((await repository.hit(gone, now, end)).count).toBe(1);
    });
  });
}
