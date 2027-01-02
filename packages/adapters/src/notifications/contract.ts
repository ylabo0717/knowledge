import type { NamedKind, NotificationRepository, NotificationTarget } from '@knowledge/core';
import { notificationKey } from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。create はテストごとに呼び、通知のない状態で返す */
export interface NotificationRepositoryFixture {
  repository: NotificationRepository;
}

/**
 * 通知の記録の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
/** 一覧でいいねをまとめる日の時間帯 */
const timeZone = 'Asia/Tokyo';

export function describeNotificationRepository(
  name: string,
  create: () => Promise<NotificationRepositoryFixture>,
) {
  describe(`NotificationRepository: ${name}`, () => {
    const at = new Date('2026-12-15T09:00:00.123+09:00');
    const later = (ms: number) => new Date(at.getTime() + ms);
    const uuid = () => crypto.randomUUID();
    // UUID v7 のように、作った順に並ぶ ID
    let seq = 0;
    const nextId = () => `0193c000-0000-7000-8000-${String(++seq).padStart(12, '0')}`;

    const target = (over: Partial<NotificationTarget> = {}): NotificationTarget => ({
      recipientId: uuid(),
      kind: 'comment',
      noteId: uuid(),
      actorId: uuid(),
      commentId: uuid(),
      linkedNoteIds: null,
      suggestionId: null,
      ...over,
    });
    const add = async (f: NotificationRepositoryFixture, t: NotificationTarget, when = at) => {
      const id = nextId();
      await f.repository.add([{ ...t, id, key: notificationKey({ ...t, id }), at: when }]);
      return id;
    };

    it('作った通知を、作った順に、作ったとおりの中身で返す', async () => {
      const f = await create();
      const like = target({ kind: 'like', commentId: null });
      const comment = target();
      const link = target({ kind: 'link', commentId: null, linkedNoteIds: [uuid(), uuid()] });
      const third = await add(f, link, later(2000));
      const second = await add(f, comment, later(1000));
      const first = await add(f, like);
      expect(await f.repository.listPending(10)).toEqual([
        { id: first, ...like, createdAt: at, read: false },
        { id: second, ...comment, createdAt: later(1000), read: false },
        { id: third, ...link, createdAt: later(2000), read: false },
      ]);
    });

    it('同じ鍵の通知は 2 つ目を作らない', async () => {
      const f = await create();
      const t = target();
      const id = await add(f, t);
      await add(f, t, later(1000));
      expect((await f.repository.listPending(10)).map((n) => n.id)).toEqual([id]);
    });

    it('まとめて渡しても、もうある鍵の通知のほかをすべて作る。1 つもなければ何もしない', async () => {
      const f = await create();
      const noteId = uuid();
      const published = () => target({ kind: 'published', noteId, commentId: null });
      const [first, ...others] = Array.from({ length: 1001 }, published) as [
        NotificationTarget,
        ...NotificationTarget[],
      ];
      await add(f, first);
      await f.repository.add(
        [first, ...others].map((t) => {
          const id = nextId();
          return { ...t, id, key: notificationKey({ ...t, id }), at };
        }),
      );
      await f.repository.add([]);
      const pending = await f.repository.listPending(2000);
      expect(pending.map((n) => n.recipientId)).toEqual(
        [first, ...others].map((t) => t.recipientId),
      );
    });

    it('大勢に送る初めて公開した知らせは、あとからできたほかの通知のあとに返す。送れなかった通知よりは先に返す', async () => {
      const f = await create();
      const failed = await add(f, target());
      await f.repository.postpone([failed], later(500));
      const published = await add(f, target({ kind: 'published', commentId: null }));
      const comment = await add(f, target(), later(1000));
      expect((await f.repository.listPending(10)).map((n) => n.id)).toEqual([
        comment,
        published,
        failed,
      ]);
    });

    it('deletePublished は、before までに結果を記録した初めて公開した知らせだけを消して数を返す', async () => {
      const f = await create();
      const published = () => add(f, target({ kind: 'published', commentId: null }));
      const noteId = uuid();
      const recipientId = uuid();
      await f.repository.finish([await published()], 'sent', later(1000));
      await f.repository.finish([await published()], 'mail_off', later(2000));
      await f.repository.finish([await published()], 'sent', later(3000));
      const pending = await published();
      const shared = target({ kind: 'shared', commentId: null, noteId, recipientId });
      await f.repository.finish([await add(f, shared)], 'sent', later(1000));
      expect(await f.repository.deletePublished(later(999))).toBe(0);
      expect(await f.repository.deletePublished(later(2000))).toBe(2);
      expect(await f.repository.deletePublished(later(9000))).toBe(1);
      expect((await f.repository.listPending(10)).map((n) => n.id)).toEqual([pending]);
      expect(await f.repository.listNotified(noteId, ['shared'], [recipientId])).toHaveLength(1);
    });

    it('リンク元のノートから知らせたリンク先を、送り終えたものも含めてすべて返す。知らせる意味がなくなったものは含めない', async () => {
      const f = await create();
      const noteId = uuid();
      const [a, b, c, d] = [uuid(), uuid(), uuid(), uuid()];
      const link = { kind: 'link', commentId: null } as const;
      const sent = await add(f, target({ ...link, noteId, linkedNoteIds: [a, b] }));
      await f.repository.finish([sent], 'sent', later(1000));
      await add(f, target({ ...link, noteId, linkedNoteIds: [c] }));
      const expired = await add(f, target({ ...link, noteId, linkedNoteIds: [d] }));
      await f.repository.finish([expired], 'expired', later(1000));
      await add(f, target({ ...link, linkedNoteIds: [uuid()] }));
      const dropped = await add(f, target({ ...link, noteId, linkedNoteIds: [uuid()] }));
      await f.repository.finish([dropped], 'dropped', later(1000));
      await add(f, target({ noteId }));
      expect((await f.repository.listNotifiedLinks(noteId)).toSorted()).toEqual(
        [a, b, c, d].toSorted(),
      );
      expect(await f.repository.listNotifiedLinks(uuid())).toEqual([]);
    });

    it('ノートの本文で呼んだことを知らせた人を、送り終えたものも含めて返す。コメントで呼んだことと、知らせる意味がなくなったものは含めない', async () => {
      const f = await create();
      const noteId = uuid();
      const [pending, sent, dropped, inComment, byLink, elsewhere, notAsked] = Array.from(
        { length: 7 },
        uuid,
      ) as [string, string, string, string, string, string, string];
      const actorId = uuid();
      const mention = (recipientId: string, over: Partial<NotificationTarget> = {}) =>
        add(f, target({ kind: 'mention', noteId, recipientId, commentId: null, actorId, ...over }));
      await mention(pending);
      await f.repository.finish([await mention(sent)], 'sent', later(1000));
      await f.repository.finish([await mention(dropped)], 'dropped', later(1000));
      await mention(inComment, { commentId: uuid() });
      await mention(byLink, { kind: 'link', linkedNoteIds: [uuid()] });
      await mention(elsewhere, { noteId: uuid() });
      await mention(notAsked);
      const asked = [pending, sent, dropped, inComment, byLink, elsewhere];
      const told = await f.repository.listNotified(noteId, ['mention'], asked);
      expect(told).toHaveLength(2);
      expect(told).toEqual(
        expect.arrayContaining([
          { kind: 'mention', recipientId: pending, actorId },
          { kind: 'mention', recipientId: sent, actorId },
        ]),
      );
      expect(await f.repository.listNotified(noteId, ['mention'], [])).toEqual([]);
    });

    it('読める人に指定したことを知らせた人を、送り終えたものも含めて返す。本文で呼んだことと、知らせる意味がなくなったものは含めない', async () => {
      const f = await create();
      const noteId = uuid();
      const [pending, sent, dropped, mentioned, elsewhere, notAsked] = Array.from(
        { length: 6 },
        uuid,
      ) as [string, string, string, string, string, string];
      const share = (recipientId: string, over: Partial<NotificationTarget> = {}) =>
        add(f, target({ kind: 'shared', noteId, recipientId, commentId: null, ...over }));
      await share(pending);
      await f.repository.finish([await share(sent)], 'sent', later(1000));
      await f.repository.finish([await share(dropped)], 'dropped', later(1000));
      await share(mentioned, { kind: 'mention' });
      await share(elsewhere, { noteId: uuid() });
      await share(notAsked);
      const asked = [pending, sent, dropped, mentioned, elsewhere];
      const told = async (kinds: NamedKind[]) =>
        (await f.repository.listNotified(noteId, kinds, asked))
          .map((n) => n.recipientId)
          .toSorted();
      expect(await told(['shared'])).toEqual([pending, sent].toSorted());
      expect(await told(['mention', 'shared'])).toEqual([pending, sent, mentioned].toSorted());
    });

    it('送れなかった通知は、送れなかったことのない通知のあとに、最後に送れなかった順に返す', async () => {
      const f = await create();
      const [a, b, c, d] = [
        await add(f, target()),
        await add(f, target()),
        await add(f, target()),
        await add(f, target(), later(5000)),
      ];
      await f.repository.postpone([b], later(2000));
      await f.repository.postpone([a], later(3000));
      expect((await f.repository.listPending(10)).map((n) => n.id)).toEqual([c, d, b, a]);
      expect((await f.repository.listPending(2)).map((n) => n.id)).toEqual([c, d]);
    });

    it('limit 件までを返し、同じ時刻なら ID の小さい順', async () => {
      const f = await create();
      const ids = [await add(f, target()), await add(f, target()), await add(f, target())];
      expect((await f.repository.listPending(2)).map((n) => n.id)).toEqual(ids.slice(0, 2));
    });

    it('決めた日時よりあとに付いたいいねを除いて返す。ほかの種類は除かない', async () => {
      const f = await create();
      const old = await add(f, target({ kind: 'like' }));
      await add(f, target({ kind: 'like' }), later(1));
      const comment = await add(f, target(), later(2));
      expect((await f.repository.listPending(10, at)).map((n) => n.id)).toEqual([old, comment]);
      expect(await f.repository.listPending(10)).toHaveLength(3);
    });

    it('同じ人の同じノートかコメントに付いた、まだ送らず読まれてもいないいいねをすべて返し、まとめて終える', async () => {
      const f = await create();
      const onNote = target({ kind: 'like', commentId: null });
      const onComment = { ...onNote, commentId: uuid() };
      const by = (like: NotificationTarget) => add(f, { ...like, actorId: uuid() });
      const [first, second, sent] = [await by(onNote), await by(onNote), await by(onNote)];
      await f.repository.finish([sent], 'sent', later(1));
      const commented = await by(onComment);
      await by({ ...onNote, noteId: uuid() });
      await by({ ...onNote, recipientId: uuid() });
      await by({ ...onNote, kind: 'link' });

      const likes = await f.repository.listPendingLikes(onNote);
      expect(likes.toSorted()).toEqual([first, second].toSorted());
      expect(await f.repository.listPendingLikes(onComment)).toEqual([commented]);
      await f.repository.finish(likes, 'sent', later(2));
      expect(await f.repository.listPendingLikes(onNote)).toEqual([]);
      await f.repository.markRead(onComment.recipientId, { noteId: onComment.noteId }, later(3));
      expect(await f.repository.listPendingLikes(onComment)).toEqual([]);
    });

    it('決めた日時より前に作った、まだ送っていないものだけをまとめて時間切れにし、その数を返す', async () => {
      const f = await create();
      const sent = await add(f, target());
      await f.repository.finish([sent], 'sent', later(500));
      await add(f, target());
      await f.repository.postpone([await add(f, target())], later(500));
      const kept = await add(f, target(), later(1000));
      expect(await f.repository.expirePending(later(1000), later(2000))).toBe(2);
      expect((await f.repository.listPending(10)).map((n) => n.id)).toEqual([kept]);
      expect(await f.repository.expirePending(later(1000), later(2000))).toBe(0);
    });

    it('送り終えたものと送るのをやめたものは返さない。終えたものを終え直しても、同じ鍵で作り直しても何も変わらない', async () => {
      const f = await create();
      const t = target();
      const [sent, dropped, pending] = [
        await add(f, t),
        await add(f, target()),
        await add(f, target()),
      ];
      await f.repository.finish([sent], 'sent', later(1000));
      await f.repository.finish([dropped], 'dropped', later(1000));
      await f.repository.finish([sent], 'dropped', later(2000));
      await add(f, t, later(3000));
      expect((await f.repository.listPending(10)).map((n) => n.id)).toEqual([pending]);
    });

    it('まだ送っていない通知を、いまの状態で 1 つ取り直す。送り終えたか、送るのをやめていれば null', async () => {
      const f = await create();
      const n = target();
      const id = await add(f, n);
      await add(f, target());
      expect(await f.repository.findPending(id)).toEqual((await f.repository.listPending(1))[0]);
      await f.repository.postpone([id], later(500));
      await f.repository.markRead(n.recipientId, { noteId: n.noteId }, later(1000));
      expect(await f.repository.findPending(id)).toMatchObject({ id, read: true });
      await f.repository.finish([id], 'read', later(2000));
      expect(await f.repository.findPending(id)).toBeNull();
    });

    it('まだ送っていない通知に、画面で既読にしたかを添える', async () => {
      const f = await create();
      const n = target();
      await add(f, n);
      await add(f, target({ recipientId: n.recipientId }));
      await f.repository.markRead(n.recipientId, { noteId: n.noteId }, later(1000));
      expect((await f.repository.listPending(10)).map((p) => p.read)).toEqual([true, false]);
    });

    describe('一覧', () => {
      const me = uuid();
      const to = (over: Partial<NotificationTarget> = {}) => target({ recipientId: me, ...over });
      const like = (noteId: string) => to({ kind: 'like', commentId: null, noteId });
      const list = (f: NotificationRepositoryFixture, unseen = false) =>
        f.repository.list(me, { timeZone, limit: 100, unseen });
      const ids = async (f: NotificationRepositoryFixture, unseen = false) =>
        (await list(f, unseen)).items.map((n) => n.id);

      it('自分への通知を、新しい順（同じ時刻なら ID の大きい順）に、続きの位置を付けて返す', async () => {
        const f = await create();
        const comment = to();
        const link = to({ kind: 'link', commentId: null, linkedNoteIds: [uuid(), uuid()] });
        const first = await add(f, comment);
        const second = await add(f, to());
        const third = await add(f, link, later(1000));
        await add(f, target(), later(2000));
        const page = await f.repository.list(me, { timeZone, limit: 2 });
        expect(page).toEqual({
          items: [
            {
              id: third,
              kind: 'link',
              noteId: link.noteId,
              actorId: link.actorId,
              commentId: null,
              linkedNoteIds: link.linkedNoteIds,
              suggestionId: null,
              createdAt: later(1000),
              count: 1,
              read: false,
            },
            expect.objectContaining({ id: second }),
          ],
          next: { at, id: second },
        });
        expect(
          await f.repository.list(me, { timeZone, limit: 2, after: page.next ?? undefined }),
        ).toEqual({
          items: [
            expect.objectContaining({ id: first, commentId: comment.commentId, createdAt: at }),
          ],
          next: null,
        });
      });

      it('初めて公開した知らせは返さず、まだ見ていないものにも数えない', async () => {
        const f = await create();
        const recipientId = uuid();
        await add(f, target({ recipientId, kind: 'published', commentId: null }), later(1000));
        const comment = await add(f, target({ recipientId }));
        for (const unseen of [false, true]) {
          const page = await f.repository.list(recipientId, { timeZone, limit: 1, unseen });
          expect(page).toMatchObject({ items: [{ id: comment }], next: null });
        }
      });

      it('同じノートに同じ日（日本時間）に付いたいいねを 1 行にまとめ、いちばん新しいもので並べる', async () => {
        const f = await create();
        const [n, other] = [uuid(), uuid()];
        // 日本時間の 23:59 と、次の日の 0:00
        const night = new Date('2026-12-15T23:59:00+09:00');
        const midnight = new Date('2026-12-16T00:00:00+09:00');
        await add(f, like(n));
        const comment = await add(f, to({ noteId: n }), later(1000));
        const newest = await add(f, like(n), night);
        const elsewhere = await add(f, like(other), later(2000));
        const nextDay = await add(f, like(n), midnight);
        expect((await list(f)).items.map(({ id, count }) => [id, count])).toEqual([
          [nextDay, 1],
          [newest, 2],
          [elsewhere, 1],
          [comment, 1],
        ]);

        // UTC ではどちらも 15 日なので、読む時間帯を変えると 1 行になり、既読にするときも同じ行として扱う
        const query = { timeZone: 'UTC', limit: 100 };
        const inUtc = async () => (await f.repository.list(me, query)).items;
        expect((await inUtc()).map(({ id, count }) => [id, count])).toEqual([
          [nextDay, 3],
          [elsewhere, 1],
          [comment, 1],
        ]);
        await f.repository.markRead(me, { notificationId: nextDay, timeZone: 'UTC' }, later(3000));
        expect((await inUtc()).map(({ id, read }) => [id, read])).toEqual([
          [nextDay, true],
          [elsewhere, false],
          [comment, false],
        ]);
      });

      it('コメントへのいいねは、同じ日でもコメントごとに分け、ノートへのいいねともまとめない', async () => {
        const f = await create();
        const n = uuid();
        const [c, d] = [uuid(), uuid()];
        const onComment = (commentId: string) => to({ kind: 'like', noteId: n, commentId });
        await add(f, onComment(c));
        const other = await add(f, onComment(d), later(1000));
        const onNote = await add(f, like(n), later(2000));
        const newest = await add(f, onComment(c), later(3000));
        expect(
          (await list(f)).items.map(({ id, commentId, count }) => [id, commentId, count]),
        ).toEqual([
          [newest, c, 2],
          [onNote, null, 1],
          [other, d, 1],
        ]);
      });

      it('メールを送り終えたものも、送らずに終えたものも返し、知らせる意味がなくなったものだけを除く', async () => {
        const f = await create();
        const [pending, sent, expired, dropped] = [
          await add(f, to()),
          await add(f, to()),
          await add(f, to()),
          await add(f, to()),
        ];
        await f.repository.finish([sent], 'sent', at);
        await f.repository.finish([expired], 'expired', at);
        await f.repository.finish([dropped], 'dropped', at);
        const off = await add(f, to());
        await f.repository.finish([off], 'mail_off', at);
        const read = await add(f, to());
        await f.repository.finish([read], 'read', at);
        expect(await ids(f)).toEqual([read, off, expired, sent, pending]);
      });

      it('mutedNoteIds のノートの通知は、どの種類も、新しいものがページより多くても、ほかの通知を押し出さずに除く。まだ見ていないものだけを読むときと続きのページも同じ', async () => {
        const f = await create();
        const [muted, linking, other] = [uuid(), uuid(), uuid()];
        const first = await add(f, to({ noteId: other }));
        const second = await add(f, like(other), later(1000));
        const about: Partial<NotificationTarget>[] = [
          { kind: 'comment', noteId: muted },
          { kind: 'reply', noteId: muted },
          { kind: 'mention', noteId: muted, commentId: null },
          { kind: 'like', noteId: muted, commentId: null },
          // リンクの通知の noteId はリンク元のノート
          { kind: 'link', noteId: linking, commentId: null, linkedNoteIds: [other] },
        ];
        for (const [i, over] of about.entries()) await add(f, to(over), later(2000 + i));

        const query = { timeZone, limit: 1, mutedNoteIds: [uuid(), muted, linking] };
        const page = await f.repository.list(me, query);
        expect(page).toMatchObject({ items: [{ id: second }], next: { id: second } });
        const rest = await f.repository.list(me, { ...query, after: page.next ?? undefined });
        expect(rest).toMatchObject({ items: [{ id: first }], next: null });
        const unseen = await f.repository.list(me, { ...query, limit: 100, unseen: true });
        expect(unseen.items.map((i) => i.id)).toEqual([second, first]);
        expect(
          (await f.repository.list(me, { timeZone, limit: 100, mutedNoteIds: [] })).items,
        ).toHaveLength(7);
      });

      it('見たことにすると、その通知までがまだ見ていないものから外れる。既読にはならず、あとから届いたものは残る', async () => {
        const f = await create();
        const old = await add(f, to());
        const top = await add(f, to(), later(1000));
        const late = await add(f, to(), later(2000));
        await f.repository.markSeen(me, top, later(3000));
        expect(await ids(f, true)).toEqual([late]);
        expect((await list(f)).items.map(({ id, read }) => [id, read])).toEqual([
          [late, false],
          [top, false],
          [old, false],
        ]);
      });

      it('まだ見ていないいいねだけをまとめて数える', async () => {
        const f = await create();
        const n = uuid();
        const seen = await add(f, like(n));
        await f.repository.markSeen(me, seen, later(1000));
        const newest = await add(f, like(n), later(2000));
        expect((await list(f, true)).items.map(({ id, count }) => [id, count])).toEqual([
          [newest, 1],
        ]);
        expect((await list(f)).items.map(({ id, count }) => [id, count])).toEqual([[newest, 2]]);
      });

      it('指定した行のいいねだけを既読にし、同じノートのコメントやあとから付いたいいねを残す', async () => {
        const f = await create();
        const noteId = uuid();
        const comment = await add(f, to({ noteId }));
        await add(f, like(noteId));
        const notificationId = await add(f, like(noteId));
        const newest = await add(f, like(noteId));
        await f.repository.markRead(me, { notificationId, timeZone }, later(1000));
        expect(await ids(f, true)).toEqual([newest, comment]);
        const unread = { timeZone, limit: 10, unread: true };
        expect(await f.repository.list(me, { ...unread, comments: true })).toMatchObject({
          items: [{ id: comment }],
        });
        expect(await f.repository.list(me, unread)).toMatchObject({
          items: [{ id: newest, count: 3 }, { id: comment }],
        });
        await f.repository.markRead(me, { notificationId: newest, timeZone }, later(2000));
        expect(await f.repository.list(me, unread)).toMatchObject({ items: [{ id: comment }] });
        await f.repository.markRead(me, { notificationId: comment, timeZone }, later(3000));
        expect((await f.repository.list(me, unread)).items).toEqual([]);
      });

      it('ノートの通知をまとめて既読にすると、見たことにもなる。まとめた行は、すべて既読のときだけ既読', async () => {
        const f = await create();
        const n = uuid();
        const comment = await add(f, to({ noteId: n }));
        const other = await add(f, to());
        await add(f, like(n));
        await f.repository.markRead(me, { noteId: n }, later(1000));
        expect(await ids(f, true)).toEqual([other]);
        const again = await add(f, like(n), later(2000));
        const read = async () =>
          Object.fromEntries((await list(f)).items.map((i) => [i.id, i.read]));
        expect(await read()).toEqual({ [again]: false, [other]: false, [comment]: true });
        await f.repository.markRead(me, { noteId: n }, later(3000));
        expect(await read()).toEqual({ [again]: true, [other]: false, [comment]: true });
      });

      it('見たコメントの通知だけを既読にし、同じノートのほかのコメント、コメントへのいいね、ほかの人への通知を残す', async () => {
        const f = await create();
        const noteId = uuid();
        const [a, b] = [to({ noteId }), to({ noteId, kind: 'mention' })];
        const seen = [await add(f, a), await add(f, b)];
        const other = await add(f, to({ noteId }));
        const liked = await add(f, to({ noteId, kind: 'like', commentId: a.commentId }));
        const theirs = target({ noteId, commentId: a.commentId });
        await add(f, theirs);
        const commentIds = [a.commentId ?? '', b.commentId ?? ''];
        await f.repository.markRead(me, { commentIds }, later(1000));
        const read = Object.fromEntries((await list(f)).items.map((i) => [i.id, i.read]));
        expect(read).toEqual({
          ...Object.fromEntries(seen.map((id) => [id, true])),
          [other]: false,
          [liked]: false,
        });
        const unread = { timeZone, limit: 10, unread: true };
        expect((await f.repository.list(theirs.recipientId, unread)).items).toHaveLength(1);
      });

      it('その通知までをすべて既読にする', async () => {
        const f = await create();
        const old = await add(f, to());
        const top = await add(f, to(), later(1000));
        const late = await add(f, to(), later(2000));
        await f.repository.markRead(me, { throughId: top }, later(3000));
        expect((await list(f)).items.map(({ id, read }) => [id, read])).toEqual([
          [late, false],
          [top, true],
          [old, true],
        ]);
        expect(await ids(f, true)).toEqual([late]);
      });

      it('すべて既読にしても、一覧に出ない初めて公開した知らせは既読にせず、そのノートを開くと既読にする', async () => {
        const f = await create();
        const noteId = uuid();
        const published = await add(f, to({ kind: 'published', noteId, commentId: null }));
        const top = await add(f, to(), later(1000));
        await f.repository.markSeen(me, top, later(2000));
        await f.repository.markRead(me, { throughId: top }, later(3000));
        expect(await f.repository.findPending(published)).toMatchObject({ read: false });
        await f.repository.markRead(me, { noteId }, later(4000));
        expect(await f.repository.findPending(published)).toMatchObject({ read: true });
      });

      it('画面だけで知らせる修正提案の通知は、送る順番に入れずに一覧に出し、鍵の通知だけを既読にする', async () => {
        const f = await create();
        const suggestionId = uuid();
        const about = { commentId: null, suggestionId };
        const suggested = await add(f, to({ ...about, kind: 'suggested' }));
        const decided = { ...about, kind: 'suggestion_decided' } as const;
        const theirs = await add(f, target(decided), later(1000));
        const other = await add(f, to({ ...decided, suggestionId: uuid() }), later(2000));
        expect(await f.repository.findPending(suggested)).toBeNull();
        expect(await f.repository.findPending(theirs)).toBeNull();
        // ほかのテストの通知が残っていることがあるので、ここで足したものだけを見る
        const pending = (await f.repository.listPending(1000)).map(({ id }) => id);
        expect(pending).not.toContain(other);

        await f.repository.markKeyRead(`suggested:${suggestionId}`, later(3000));
        await f.repository.markKeyRead('ない鍵', later(3000));
        expect((await list(f)).items.map(({ id, read }) => [id, read])).toEqual([
          [other, false],
          [suggested, true],
        ]);
      });

      it('ほかの人への通知は、その ID を渡しても変えない。ID の形でなければ何もしない', async () => {
        const f = await create();
        const theirs = target({ noteId: uuid() });
        const mine = await add(f, to());
        const id = await add(f, theirs, later(1000));
        await f.repository.markSeen(me, id, later(2000));
        await f.repository.markRead(me, { notificationId: id, timeZone }, later(2000));
        await f.repository.markRead(me, { throughId: id }, later(2000));
        await f.repository.markRead(me, { noteId: theirs.noteId }, later(2000));
        await f.repository.markSeen(me, 'x', later(2000));
        await f.repository.markRead(me, { throughId: 'x' }, later(2000));
        await f.repository.markRead(me, { noteId: 'x' }, later(2000));
        expect(await ids(f, true)).toEqual([mine]);
        const other = await f.repository.list(theirs.recipientId, {
          timeZone,
          limit: 10,
          unseen: true,
        });
        expect(other.items.map((i) => i.id)).toEqual([id]);
      });
    });
  });
}
