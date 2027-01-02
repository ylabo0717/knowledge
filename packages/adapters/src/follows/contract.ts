import { type FollowRepository, type NoteOwner, tagOf } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create はテストごとに呼ぶ。人はユーザーのモジュールが持つので、用意する側が作る */
export interface FollowRepositoryFixture {
  repository: FollowRepository;
  /** ユーザーを作る。ユーザー名はほかと重ならないもの */
  addUser(user: { displayName: string; disabled?: boolean }): Promise<NoteOwner>;
  /** ユーザーの表示名を変える（フォローの一覧が読むときの名前を返すことを確かめるのに使う） */
  rename(id: string, displayName: string): Promise<void>;
}

/**
 * フォローの保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeFollowRepository(
  name: string,
  create: () => Promise<FollowRepositoryFixture>,
) {
  describe(`FollowRepository: ${name}`, () => {
    const at = new Date('2026-12-17T09:00:00.123+09:00');
    const later = (ms: number) => new Date(at.getTime() + ms);
    const uuid = () => crypto.randomUUID();

    it('タグと人を、フォローした日時の新しい順（同じならタグの名前・ユーザー名の順）に返す。何度足しても 1 つで、日時も最初のまま', async () => {
      const f = await create();
      const [alice, bob] = [uuid(), uuid()];
      const sato = await f.addUser({ displayName: '佐藤' });
      const suzuki = await f.addUser({ displayName: '鈴木' });
      await f.repository.add(alice, { kind: 'tag', tag: tagOf('csv') }, at);
      await f.repository.add(alice, { kind: 'tag', tag: tagOf('mysql') }, later(1000));
      await f.repository.add(alice, { kind: 'tag', tag: tagOf('excel') }, later(1000));
      await f.repository.add(alice, { kind: 'tag', tag: tagOf('csv') }, later(2000));
      await f.repository.add(alice, { kind: 'author', authorId: sato.id }, at);
      await f.repository.add(alice, { kind: 'author', authorId: suzuki.id }, later(1000));
      await f.repository.add(alice, { kind: 'author', authorId: sato.id }, later(2000));
      await f.repository.add(bob, { kind: 'tag', tag: tagOf('go') }, at);

      expect(await f.repository.list(alice)).toEqual({
        tags: [
          { ...tagOf('excel'), at: later(1000) },
          { ...tagOf('mysql'), at: later(1000) },
          { ...tagOf('csv'), at },
        ],
        mutedTags: [],
        authors: [
          { author: suzuki, at: later(1000) },
          { author: sato, at },
        ],
        mutedAuthors: [],
        mutedNotes: [],
      });
      expect(await f.repository.list(bob)).toEqual({
        tags: [{ ...tagOf('go'), at }],
        mutedTags: [],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [],
      });
    });

    it('同じ日時の人は、ユーザー名の文字コードの順に返す', async () => {
      const f = await create();
      const alice = uuid();
      const users = [
        await f.addUser({ displayName: 'A' }),
        await f.addUser({ displayName: 'B' }),
        await f.addUser({ displayName: 'C' }),
      ];
      for (const u of users) await f.repository.add(alice, { kind: 'author', authorId: u.id }, at);
      expect((await f.repository.list(alice)).authors.map((a) => a.author.handle)).toEqual(
        users.map((u) => u.handle).toSorted(),
      );
    });

    it('やめたものは返さない。していないものをやめても何もしない', async () => {
      const f = await create();
      const [alice, bob] = [uuid(), uuid()];
      const sato = await f.addUser({ displayName: '佐藤' });
      await f.repository.add(alice, { kind: 'tag', tag: tagOf('csv') }, at);
      await f.repository.add(bob, { kind: 'tag', tag: tagOf('csv') }, at);
      await f.repository.add(alice, { kind: 'author', authorId: sato.id }, at);
      await f.repository.remove(alice, { kind: 'tag', tag: tagOf('csv') });
      await f.repository.remove(alice, { kind: 'tag', tag: tagOf('csv') });
      await f.repository.remove(alice, { kind: 'author', authorId: sato.id });
      await f.repository.remove(alice, { kind: 'author', authorId: uuid() });
      expect(await f.repository.list(alice)).toEqual({
        tags: [],
        mutedTags: [],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [],
      });
      expect(await f.repository.list(bob)).toEqual({
        tags: [{ ...tagOf('csv'), at }],
        mutedTags: [],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [],
      });
    });

    it('人は読むときの表示名と状態で返す（フォローしたときの名前を覚えない）', async () => {
      const f = await create();
      const alice = uuid();
      const sato = await f.addUser({ displayName: '佐藤' });
      const retired = await f.addUser({ displayName: '利用を終了した人', disabled: true });
      await f.repository.add(alice, { kind: 'author', authorId: sato.id }, at);
      await f.repository.add(alice, { kind: 'author', authorId: retired.id }, later(1000));
      await f.rename(sato.id, '佐藤 花子');
      expect((await f.repository.list(alice)).authors).toEqual([
        { author: { ...retired, disabled: true }, at: later(1000) },
        { author: { ...sato, displayName: '佐藤 花子' }, at },
      ]);
    });

    it('タグはフォローかミュートのどちらか一方で、もう一方にすると入れ替わる。やめるのは、いまの方だけ', async () => {
      const f = await create();
      const alice = uuid();
      const { repository: r } = f;
      await r.add(alice, { kind: 'tag', tag: tagOf('csv') }, at);
      await r.add(alice, { kind: 'mutedTag', tag: tagOf('go') }, at);
      await r.add(alice, { kind: 'mutedTag', tag: tagOf('csv') }, later(1000));
      await r.add(alice, { kind: 'mutedTag', tag: tagOf('csv') }, later(2000));
      expect(await r.list(alice)).toEqual({
        tags: [],
        mutedTags: [
          { ...tagOf('csv'), at: later(1000) },
          { ...tagOf('go'), at },
        ],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [],
      });
      await r.remove(alice, { kind: 'tag', tag: tagOf('csv') });
      await r.remove(alice, { kind: 'mutedTag', tag: tagOf('go') });
      expect((await r.list(alice)).mutedTags).toEqual([{ ...tagOf('csv'), at: later(1000) }]);
      await r.add(alice, { kind: 'tag', tag: tagOf('csv') }, later(3000));
      expect(await r.list(alice)).toEqual({
        tags: [{ ...tagOf('csv'), at: later(3000) }],
        mutedTags: [],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [],
      });
    });

    it('大文字と小文字だけが違うタグは同じ 1 つ。表記と日時は最初に足したもののままで、フォローとミュートを入れ替えると送った表記に変わる', async () => {
      const { repository: r } = await create();
      const alice = uuid();
      await r.add(alice, { kind: 'tag', tag: tagOf('GitHub Copilot') }, at);
      await r.add(alice, { kind: 'tag', tag: tagOf('github copilot') }, later(1000));
      await r.add(alice, { kind: 'tag', tag: tagOf('C++') }, at);
      expect((await r.list(alice)).tags).toEqual([
        { ...tagOf('C++'), at },
        { ...tagOf('GitHub Copilot'), at },
      ]);
      await r.add(alice, { kind: 'mutedTag', tag: tagOf('Github Copilot') }, later(2000));
      expect((await r.list(alice)).mutedTags).toEqual([
        { ...tagOf('Github Copilot'), at: later(2000) },
      ]);
      await r.remove(alice, { kind: 'mutedTag', tag: tagOf('GITHUB COPILOT') });
      await r.remove(alice, { kind: 'tag', tag: tagOf('c++') });
      expect(await r.list(alice)).toMatchObject({ tags: [], mutedTags: [] });
    });

    it('人もフォローかミュートのどちらか一方で、もう一方にすると入れ替わる。やめるのは、いまの方だけ。無効になった人のミュートも返す', async () => {
      const f = await create();
      const [alice, bob] = [uuid(), uuid()];
      const sato = await f.addUser({ displayName: '佐藤' });
      const retired = await f.addUser({ displayName: '利用を終了した人', disabled: true });
      const { repository: r } = f;
      await r.add(alice, { kind: 'author', authorId: sato.id }, at);
      await r.add(bob, { kind: 'author', authorId: sato.id }, at);
      await r.add(alice, { kind: 'mutedAuthor', authorId: retired.id }, at);
      await r.add(alice, { kind: 'mutedAuthor', authorId: sato.id }, later(1000));
      await r.add(alice, { kind: 'mutedAuthor', authorId: sato.id }, later(2000));
      expect(await r.list(alice)).toEqual({
        tags: [],
        mutedTags: [],
        authors: [],
        mutedAuthors: [
          { author: sato, at: later(1000) },
          { author: { ...retired, disabled: true }, at },
        ],
        mutedNotes: [],
      });
      expect((await r.list(bob)).authors).toEqual([{ author: sato, at }]);
      await r.remove(alice, { kind: 'author', authorId: sato.id });
      await r.remove(alice, { kind: 'mutedAuthor', authorId: retired.id });
      expect((await r.list(alice)).mutedAuthors).toEqual([{ author: sato, at: later(1000) }]);
      await r.add(alice, { kind: 'author', authorId: sato.id }, later(3000));
      expect(await r.list(alice)).toEqual({
        tags: [],
        mutedTags: [],
        authors: [{ author: sato, at: later(3000) }],
        mutedAuthors: [],
        mutedNotes: [],
      });
    });

    it('ノートのミュートを、ミュートした日時の新しい順（同じならノートの ID の大きい順）に返す。何度足しても 1 つで日時も最初のまま、やめたものは返さない', async () => {
      const { repository: r } = await create();
      const [alice, bob] = [uuid(), uuid()];
      const ordered = (i: number) => `0193c000-0000-7000-8000-${String(i).padStart(12, '0')}`;
      const [n1, n2, n3, n4] = [ordered(1), ordered(2), ordered(3), ordered(4)];
      const mute = (noteId: string) => ({ kind: 'mutedNote', noteId }) as const;
      await r.add(alice, mute(n1), at);
      await r.add(alice, mute(n2), later(1000));
      await r.add(alice, mute(n3), later(1000));
      await r.add(alice, mute(n4), later(1000));
      await r.add(alice, mute(n1), later(2000));
      await r.add(bob, mute(n1), later(3000));
      await r.remove(alice, mute(n4));
      await r.remove(alice, mute(n4));
      expect(await r.list(alice)).toEqual({
        tags: [],
        mutedTags: [],
        authors: [],
        mutedAuthors: [],
        mutedNotes: [
          { noteId: n3, at: later(1000) },
          { noteId: n2, at: later(1000) },
          { noteId: n1, at },
        ],
      });
      expect((await r.list(bob)).mutedNotes).toEqual([{ noteId: n1, at: later(3000) }]);
    });

    it('mutesNote は、本人がそのノートをミュートしているときだけ true。やめたら false', async () => {
      const { repository: r } = await create();
      const [alice, bob, n, other] = [uuid(), uuid(), uuid(), uuid()];
      await r.add(alice, { kind: 'mutedNote', noteId: n }, at);
      expect(await r.mutesNote(alice, n)).toBe(true);
      expect(await r.mutesNote(alice, other)).toBe(false);
      expect(await r.mutesNote(bob, n)).toBe(false);
      await r.remove(alice, { kind: 'mutedNote', noteId: n });
      expect(await r.mutesNote(alice, n)).toBe(false);
    });

    it('findAudience は、書いた人かタグのどれかをフォロー・ミュートしている人を、重複なく返す', async () => {
      const f = await create();
      const sato = await f.addUser({ displayName: '佐藤' });
      const suzuki = await f.addUser({ displayName: '鈴木' });
      const [both, byTag, muter, mixed, other] = [uuid(), uuid(), uuid(), uuid(), uuid()];
      // ほかのテストの行と混ざらないタグ
      const [csv, sql, unused] = [tagOf(`CSV ${uuid()}`), tagOf(uuid()), tagOf(uuid())];
      await f.repository.add(both, { kind: 'author', authorId: sato.id }, at);
      await f.repository.add(both, { kind: 'tag', tag: csv }, at);
      await f.repository.add(both, { kind: 'tag', tag: sql }, at);
      await f.repository.add(byTag, { kind: 'tag', tag: tagOf(csv.name.toLowerCase()) }, at);
      await f.repository.add(muter, { kind: 'mutedAuthor', authorId: sato.id }, at);
      await f.repository.add(mixed, { kind: 'author', authorId: sato.id }, at);
      await f.repository.add(mixed, { kind: 'mutedTag', tag: sql }, at);
      await f.repository.add(other, { kind: 'author', authorId: suzuki.id }, at);
      await f.repository.add(other, { kind: 'mutedTag', tag: unused }, at);
      const { followerIds, muterIds } = await f.repository.findAudience({
        ownerId: sato.id,
        tags: [csv.key, sql.key],
      });
      expect(followerIds.toSorted()).toEqual([both, byTag, mixed].toSorted());
      expect(muterIds.toSorted()).toEqual([muter, mixed].toSorted());
      const untagged = await f.repository.findAudience({ ownerId: suzuki.id, tags: [] });
      expect(untagged).toEqual({ followerIds: [other], muterIds: [] });
    });

    it('removeNote はそのノートのミュートを、だれのものも消す。ほかのノートとタグのミュートは残す', async () => {
      const { repository: r } = await create();
      const [alice, bob, n, other] = [uuid(), uuid(), uuid(), uuid()];
      await r.add(alice, { kind: 'mutedNote', noteId: n }, at);
      await r.add(bob, { kind: 'mutedNote', noteId: n }, at);
      await r.add(alice, { kind: 'mutedNote', noteId: other }, at);
      await r.add(alice, { kind: 'mutedTag', tag: tagOf('csv') }, at);
      await r.removeNote(n);
      await r.removeNote(n);
      expect(await r.mutesNote(alice, n)).toBe(false);
      expect(await r.mutesNote(bob, n)).toBe(false);
      expect(await r.list(alice)).toMatchObject({
        mutedTags: [{ ...tagOf('csv'), at }],
        mutedNotes: [{ noteId: other, at }],
      });
    });

    it('新着を見たところと読んだところを、人ごとに覚える。読めば見たことにもなり、前には戻さない', async () => {
      const f = await create();
      const [alice, bob] = [uuid(), uuid()];
      const { repository: r } = f;
      expect(await r.newsPosition(alice)).toEqual({ seen: 0, read: 0 });
      await r.advanceNews(alice, 'seen', 5);
      expect(await r.newsPosition(alice)).toEqual({ seen: 5, read: 0 });
      await r.advanceNews(alice, 'read', 3);
      expect(await r.newsPosition(alice)).toEqual({ seen: 5, read: 3 });
      await r.advanceNews(alice, 'read', 8);
      await r.advanceNews(alice, 'seen', 6);
      expect(await r.newsPosition(alice)).toEqual({ seen: 8, read: 8 });
      expect(await r.newsPosition(bob)).toEqual({ seen: 0, read: 0 });
    });
  });
}
