import type { BookmarkRepository } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create はテストごとに呼び、ブックマークのない状態で返す */
export interface BookmarkRepositoryFixture {
  repository: BookmarkRepository;
}

/**
 * ブックマークの保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeBookmarkRepository(
  name: string,
  create: () => Promise<BookmarkRepositoryFixture>,
) {
  describe(`BookmarkRepository: ${name}`, () => {
    const at = new Date('2026-12-15T09:00:00.123+09:00');
    const later = (ms: number) => new Date(at.getTime() + ms);
    const uuid = () => crypto.randomUUID();

    it('最初の保存版と最新の確認版を別に保ち、別人や付け直しの前の確認は反映しない', async () => {
      const { repository } = await create();
      const [userId, noteId] = [uuid(), uuid()];
      const bookId = uuid();
      const entry = { noteId, at };
      await repository.add({ ...entry, userId, bookId, savedRevision: 2 });
      await repository.add({ ...entry, userId, savedRevision: 5 });
      expect(await repository.review(uuid(), entry, 6)).toBe(false);
      await Promise.all([8, 4, 6].map((n) => repository.review(userId, entry, n)));
      expect(await repository.findMany(userId, [noteId])).toEqual([
        { ...entry, savedRevision: 2, bookId, reviewedRevision: 8 },
      ]);
      expect(await repository.review(userId, entry, 4)).toBe(false);
      await repository.remove(userId, noteId);
      expect(await repository.review(userId, entry, 9)).toBe(false);
      await repository.add({ ...entry, userId, at: later(1), savedRevision: null });
      expect(await repository.review(userId, entry, 9)).toBe(false);
      expect(await repository.review(userId, { noteId, at: later(1) }, 9)).toBe(true);
      expect((await repository.list(userId, { limit: 1 })).items[0]).toMatchObject({
        savedRevision: null,
        bookId: null,
        reviewedRevision: 9,
      });
    });

    it('付けたものは has が true で、外したら false。何度付けても外しても同じ', async () => {
      const f = await create();
      const [alice, bob, n] = [uuid(), uuid(), uuid()];
      expect(await f.repository.has(alice, n)).toBe(false);
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n, at });
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n, at: later(1000) });
      expect(await f.repository.has(alice, n)).toBe(true);
      expect(await f.repository.has(bob, n)).toBe(false);
      await f.repository.remove(alice, n);
      await f.repository.remove(alice, n);
      expect(await f.repository.has(alice, n)).toBe(false);
    });

    it('hasMany は noteIds のうち本人がブックマークしているものを返す。ID の形でない値と空の noteIds は何も返さない', async () => {
      const f = await create();
      const [alice, bob, n1, n2, n3] = [uuid(), uuid(), uuid(), uuid(), uuid()];
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n1, at });
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n3, at });
      await f.repository.add({ savedRevision: null, userId: bob, noteId: n2, at });
      expect(await f.repository.hasMany(alice, [n1, n2, n3, 'not-a-uuid'])).toEqual(
        new Set([n1, n3]),
      );
      expect(await f.repository.hasMany(bob, [n1, n3])).toEqual(new Set());
      expect(await f.repository.hasMany(alice, [])).toEqual(new Set());
    });

    it('本人のものだけを、付けた日時の新しい順（同じならノートの ID の大きい順）に返す。付け直しても最初の日時のまま', async () => {
      const f = await create();
      const [alice, bob] = [uuid(), uuid()];
      // ID の小さい順に n1・n2・n3
      const ordered = (i: number) => `0193c000-0000-7000-8000-${String(i).padStart(12, '0')}`;
      const [n1, n2, n3] = [ordered(1), ordered(2), ordered(3)];
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n1, at });
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n2, at: later(1000) });
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n3, at: later(1000) });
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n1, at: later(2000) });
      await f.repository.add({ savedRevision: null, userId: bob, noteId: n1, at: later(3000) });
      expect(await f.repository.list(alice, { limit: 10 })).toEqual({
        items: [
          {
            noteId: n3,
            at: later(1000),
            savedRevision: null,
            bookId: null,
            reviewedRevision: null,
          },
          {
            noteId: n2,
            at: later(1000),
            savedRevision: null,
            bookId: null,
            reviewedRevision: null,
          },
          { noteId: n1, at, savedRevision: null, bookId: null, reviewedRevision: null },
        ],
        next: null,
      });
    });

    it('limit 件ずつ、前のページの next から続きを読む', async () => {
      const f = await create();
      const alice = uuid();
      const ids = [uuid(), uuid(), uuid()];
      for (const [i, noteId] of ids.entries()) {
        await f.repository.add({ savedRevision: null, userId: alice, noteId, at: later(i * 1000) });
      }
      const first = await f.repository.list(alice, { limit: 2 });
      expect(first.items.map((i) => i.noteId)).toEqual([ids[2], ids[1]]);
      expect(first.next).toEqual({ at: later(1000), noteId: ids[1] });
      const second = await f.repository.list(alice, { after: first.next ?? undefined, limit: 2 });
      expect(second).toEqual({
        items: [{ noteId: ids[0], at, savedRevision: null, bookId: null, reviewedRevision: null }],
        next: null,
      });
    });

    it('noteIdsOf は本人がブックマークしているノートの ID をすべて返し、外したものとほかの人のものは返さない', async () => {
      const f = await create();
      const [alice, bob, n1, n2, n3] = [uuid(), uuid(), uuid(), uuid(), uuid()];
      expect(await f.repository.noteIdsOf(alice)).toEqual([]);
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n1, at });
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n2, at: later(1000) });
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n3, at: later(2000) });
      await f.repository.add({ savedRevision: null, userId: bob, noteId: uuid(), at });
      await f.repository.remove(alice, n2);
      expect((await f.repository.noteIdsOf(alice)).toSorted()).toEqual([n1, n3].toSorted());
    });

    it('自分用のチェックは、人とノートごとに付けた順で持ち、外したものを除いて最後に足し、上限を超えたら先のものから捨てる', async () => {
      const { repository } = await create();
      const [alice, bob, n, other] = [uuid(), uuid(), uuid(), uuid()];
      const change = (add: string[], remove: string[] = [], max = 10) =>
        repository.changeTaskMarks(alice, n, { add, remove }, max);
      expect(await repository.taskMarks(alice, n)).toEqual([]);
      expect(await change([], ['ない'])).toEqual([]);
      expect(await change(['a', 'b', 'a'])).toEqual(['a', 'b']);
      expect(await change(['c', 'a'], ['b'])).toEqual(['c', 'a']);
      expect(await change(['d'], ['d'], 2)).toEqual(['a', 'd']);
      expect(await repository.taskMarks(alice, n)).toEqual(['a', 'd']);
      await repository.changeTaskMarks(alice, other, { add: ['x'], remove: [] }, 10);
      expect(await repository.taskMarks(bob, n)).toEqual([]);
      await repository.changeTaskMarks(bob, n, { add: ['y'], remove: [] }, 10);
      await repository.removeAll(n);
      expect(await repository.taskMarks(alice, n)).toEqual([]);
      expect(await repository.taskMarks(bob, n)).toEqual([]);
      expect(await repository.taskMarks(alice, other)).toEqual(['x']);
    });

    it('自分用のチェックを同時に変えても、どれも残る', async () => {
      const { repository } = await create();
      const [alice, n] = [uuid(), uuid()];
      const keys = ['a', 'b', 'c', 'd'];
      await Promise.all(
        keys.map((key) => repository.changeTaskMarks(alice, n, { add: [key], remove: [] }, 10)),
      );
      expect((await repository.taskMarks(alice, n)).toSorted()).toEqual(keys);
    });

    it('removeAll はそのノートのブックマークを、だれのものも消す', async () => {
      const f = await create();
      const [alice, bob, n, other] = [uuid(), uuid(), uuid(), uuid()];
      await f.repository.add({ savedRevision: null, userId: alice, noteId: n, at });
      await f.repository.add({ savedRevision: null, userId: bob, noteId: n, at });
      await f.repository.add({ savedRevision: null, userId: alice, noteId: other, at });
      await f.repository.removeAll(n);
      expect(await f.repository.has(alice, n)).toBe(false);
      expect(await f.repository.has(bob, n)).toBe(false);
      expect(await f.repository.has(alice, other)).toBe(true);
    });
  });
}
