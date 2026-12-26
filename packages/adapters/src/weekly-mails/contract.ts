import type { WeeklyMailRepository } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/**
 * 週次のお知らせの記録の保存の接続口に共通のテスト。create はテストごとに呼び、記録のない状態で返す。
 * どの実装も、このテストを通ること。
 */
export function describeWeeklyMailRepository(
  name: string,
  create: () => Promise<{ repository: WeeklyMailRepository }>,
) {
  describe(`WeeklyMailRepository: ${name}`, () => {
    const id = () => crypto.randomUUID();
    const at = new Date('2026-12-21T00:00:00Z');
    const later = new Date('2026-12-21T00:01:00Z');

    it('その週の記録だけを返す', async () => {
      const { repository } = await create();
      const [alice, bob] = [id(), id()];
      await repository.record('2026-12-14', alice, 'sent', at);
      await repository.record('2026-12-07', bob, 'skipped', at);
      expect(await repository.list('2026-12-14')).toEqual([
        { recipientId: alice, outcome: 'sent', at },
      ]);
      expect(await repository.list('2026-12-21')).toEqual([]);
    });

    it('同じ人の記録は、新しい結果と週で書き換える', async () => {
      const { repository } = await create();
      const alice = id();
      await repository.record('2026-12-14', alice, 'failed', at);
      await repository.record('2026-12-14', alice, 'sent', later);
      expect(await repository.list('2026-12-14')).toEqual([
        { recipientId: alice, outcome: 'sent', at: later },
      ]);
      await repository.record('2026-12-21', alice, 'skipped', later);
      expect(await repository.list('2026-12-14')).toEqual([]);
    });
  });
}
