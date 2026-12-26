import type { DomainEvent, EventOutbox, LikeRepository } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create はテストごとに呼び、いいねのない状態で返す */
export interface LikeRepositoryFixture {
  repository: LikeRepository;
  /** repository が書いたイベントを配るアウトボックス。create の時点で配っていないイベントはない */
  outbox: EventOutbox;
}

/**
 * いいねの保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeLikeRepository(name: string, create: () => Promise<LikeRepositoryFixture>) {
  describe(`LikeRepository: ${name}`, () => {
    const at = new Date('2026-11-28T10:00:00.123+09:00');
    const note = () => crypto.randomUUID();
    const user = () => crypto.randomUUID();

    it('付いていなかったいいねを付けたときだけ、いいねを付けたイベントを記録する。取り消してから付け直したら、また記録する', async () => {
      const f = await create();
      const [n, alice] = [note(), user()];
      await f.repository.add({ noteId: n, userId: alice, at });
      await f.repository.add({ noteId: n, userId: alice, at });
      await f.repository.remove(n, alice);
      await f.repository.add({ noteId: n, userId: alice, at });
      const events: DomainEvent[] = [];
      await f.outbox.deliver(10, at, async (e) => {
        events.push(e);
      });
      const liked = { type: 'note.liked', noteId: n, userId: alice };
      expect(events).toEqual([liked, liked]);
    });

    it('いいねのないノートは 0 件で、付けていない', async () => {
      const f = await create();
      expect(await f.repository.count(note(), user())).toEqual({ count: 0, liked: false });
    });

    it('付けた人ごとに数え、付けた人には liked が true。ほかのノートは数えない', async () => {
      const f = await create();
      const [n, other] = [note(), note()];
      const [alice, bob, carol] = [user(), user(), user()];
      await f.repository.add({ noteId: n, userId: alice, at });
      await f.repository.add({ noteId: n, userId: bob, at });
      await f.repository.add({ noteId: other, userId: carol, at });

      expect(await f.repository.count(n, alice)).toEqual({ count: 2, liked: true });
      expect(await f.repository.count(n, carol)).toEqual({ count: 2, liked: false });
    });

    it('同じ人が何度付けても 1 件', async () => {
      const f = await create();
      const [n, alice] = [note(), user()];
      await f.repository.add({ noteId: n, userId: alice, at });
      await f.repository.add({ noteId: n, userId: alice, at: new Date(at.getTime() + 60_000) });

      expect(await f.repository.count(n, alice)).toEqual({ count: 1, liked: true });
    });

    it('取り消すとその人の分だけ減り、付けていない取り消しは何もしない', async () => {
      const f = await create();
      const [n, alice, bob] = [note(), user(), user()];
      await f.repository.add({ noteId: n, userId: alice, at });
      await f.repository.add({ noteId: n, userId: bob, at });
      await f.repository.remove(n, alice);
      await f.repository.remove(n, alice);
      await f.repository.remove(note(), bob);

      expect(await f.repository.count(n, alice)).toEqual({ count: 1, liked: false });
      expect(await f.repository.count(n, bob)).toEqual({ count: 1, liked: true });
    });
    it('ノートのいいねをまとめて消すと、そのノートは 0 件になり、ほかのノートのいいねは残る。いいねのないノートは何もしない', async () => {
      const f = await create();
      const [n, other] = [note(), note()];
      const [alice, bob] = [user(), user()];
      await f.repository.add({ noteId: n, userId: alice, at });
      await f.repository.add({ noteId: n, userId: bob, at });
      await f.repository.add({ noteId: other, userId: alice, at });
      await f.repository.removeAll(n);
      await f.repository.removeAll(n);

      expect(await f.repository.count(n, alice)).toEqual({ count: 0, liked: false });
      expect(await f.repository.count(other, alice)).toEqual({ count: 1, liked: true });
    });

    it('countMany は、渡したノートごとのいいねの数を返す。いいねのないノートと、渡さなかったノートは含めない', async () => {
      const f = await create();
      const [two, one, none, notAsked] = [note(), note(), note(), note()];
      const [alice, bob] = [user(), user()];
      await f.repository.add({ noteId: two, userId: alice, at });
      await f.repository.add({ noteId: two, userId: bob, at });
      await f.repository.add({ noteId: one, userId: alice, at });
      await f.repository.add({ noteId: notAsked, userId: alice, at });
      // 取り消したいいねは数えない
      await f.repository.add({ noteId: none, userId: bob, at });
      await f.repository.remove(none, bob);

      expect(await f.repository.countMany([two, one, none])).toEqual(
        new Map([
          [two, 2],
          [one, 1],
        ]),
      );
      expect(await f.repository.countMany([])).toEqual(new Map());
    });

    it('countReceived は、渡したノートに期間（from 以上 until 未満）に付いたいいねを、except の人の分を除いて数える', async () => {
      const f = await create();
      const [n, m, notAsked] = [note(), note(), note()];
      const [owner, alice, bob, carol, dave] = [user(), user(), user(), user(), user()];
      const from = new Date('2026-01-01T00:00:00+09:00');
      const until = new Date('2027-01-01T00:00:00+09:00');
      const before = (time: Date) => new Date(time.getTime() - 1);
      await f.repository.add({ noteId: n, userId: alice, at: from });
      await f.repository.add({ noteId: m, userId: alice, at: before(until) });
      // 期間の外で付けたいいね。付けた日時は最初のままなので、期間の中で付け直そうとしても増えない
      await f.repository.add({ noteId: n, userId: bob, at: before(from) });
      await f.repository.add({ noteId: n, userId: bob, at });
      await f.repository.add({ noteId: n, userId: carol, at: until });
      // 除く人、取り消した人、渡さないノート
      await f.repository.add({ noteId: n, userId: owner, at });
      await f.repository.add({ noteId: m, userId: dave, at });
      await f.repository.remove(m, dave);
      await f.repository.add({ noteId: notAsked, userId: alice, at });

      const period = { from, until, except: owner };
      expect(await f.repository.countReceived([n, m, note()], period)).toBe(2);
      expect(await f.repository.countReceived([m], period)).toBe(1);
      expect(await f.repository.countReceived([], period)).toBe(0);
    });
  });
}
