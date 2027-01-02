import {
  type CommentRepository,
  type DomainEvent,
  type EventOutbox,
  LINK_CARD_SLOT,
  type NewComment,
  type NoteOwner,
  type StoredComment,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { interleaveOnFindById } from '../testing/interleave.js';

/** 共通テストに渡すもの。ユーザーは認証のモジュールが持つので、用意する側が作る。create はテストごとに呼ぶ */
export interface CommentRepositoryFixture {
  repository: CommentRepository;
  /** コメントを書く人 */
  author: NoteOwner;
  /** author とは別の人 */
  other: NoteOwner;
  /** アカウントが無効になった人 */
  retired: NoteOwner;
  /** repository が書いたイベントを配るアウトボックス。create の時点で配っていないイベントはない */
  outbox: EventOutbox;
}

/**
 * コメントの保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。
 */
export function describeCommentRepository(
  name: string,
  create: () => Promise<CommentRepositoryFixture>,
) {
  describe(`CommentRepository: ${name}`, () => {
    const at = new Date('2026-11-28T10:00:00.123+09:00');
    const later = new Date('2026-11-28T10:05:00.456+09:00');
    const note = () => crypto.randomUUID();

    const comment = (
      f: CommentRepositoryFixture,
      noteId: string,
      over: Partial<NewComment> = {},
    ): NewComment => ({
      id: crypto.randomUUID(),
      noteId,
      parentId: null,
      authorId: f.author.id,
      authorType: 'human',
      body: '参考になりました',
      html: '<p>参考になりました</p>',
      mentionedUserIds: [],
      quote: null,
      at,
      idempotency: null,
      ...over,
    });

    const quote = { exact: '金曜に出す', prefix: '次の版は', suffix: '。', revision: 3 };

    /** 書いたコメントが、保存したものとしてどう見えるか */
    const stored = (
      c: NewComment,
      author: NoteOwner,
      over: Partial<StoredComment> = {},
    ): StoredComment => ({
      id: c.id,
      noteId: c.noteId,
      parentId: c.parentId,
      author,
      authorType: c.authorType,
      body: c.body,
      html: c.html,
      mentionedUserIds: c.mentionedUserIds,
      quote: c.quote,
      createdAt: c.at,
      version: 0,
      editedAt: null,
      deletedAt: null,
      ...over,
    });

    /** だれも呼ばない本文 body への書き直し */
    const rewrite = (body: string) => ({ body, html: `<p>${body}</p>`, mentionedUserIds: [] });

    /** noteId のコメントを、listPlaces の順に */
    const listed = async (f: CommentRepositoryFixture, noteId: string) => {
      const ids = (await f.repository.listPlaces(noteId)).map((p) => p.id);
      const found = await f.repository.findMany(ids);
      return ids.map((id) => found.find((c) => c.id === id));
    };

    /** まだ配っていないイベント */
    const delivered = async (f: CommentRepositoryFixture): Promise<DomainEvent[]> => {
      const events: DomainEvent[] = [];
      await f.outbox.deliver(10, at, async (e) => {
        events.push(e);
      });
      return events;
    };

    it('書いたコメントを返し、ID で読める。返信も同じ形で、書いた人の種類と無効になった人を見分ける', async () => {
      const f = await create();
      const n = note();
      const top = comment(f, n);
      const reply = comment(f, n, {
        parentId: top.id,
        authorId: f.retired.id,
        authorType: 'agent',
        body: '1 行目\n2 行目',
        mentionedUserIds: [f.other.id, f.author.id],
      });

      expect(await f.repository.add(top)).toEqual({
        kind: 'added',
        comment: stored(top, f.author),
      });
      expect(await f.repository.add(reply)).toEqual({
        kind: 'added',
        comment: stored(reply, f.retired),
      });
      expect(await f.repository.findById(top.id)).toEqual(stored(top, f.author));
      expect(await f.repository.findById(reply.id)).toEqual(stored(reply, f.retired));
    });

    it('返信先のコメントが完全に消えていれば、何も書かずに parent_gone を返す', async () => {
      const f = await create();
      const n = note();
      const top = comment(f, n);
      await f.repository.add(top);
      await f.repository.removeAll(n);
      await delivered(f);
      const reply = comment(f, n, { parentId: top.id });
      expect(await f.repository.add(reply)).toEqual({ kind: 'parent_gone' });
      expect(await listed(f, n)).toEqual([]);
      expect(await delivered(f)).toEqual([]);
    });

    it('本文から選んだ文（quote）を一緒に保存し、編集しても変えず、削除したら消す', async () => {
      const f = await create();
      const n = note();
      // 前後の文字は、本文の先頭か末尾の文なら空
      const [quoted, whole] = [
        comment(f, n, { quote: { ...quote, start: 35, strikes: [[0, 2]] } }),
        comment(f, n, { quote: { ...quote, prefix: '', suffix: '' } }),
      ];
      await f.repository.add(quoted);
      await f.repository.add(whole);
      expect((await f.repository.findById(quoted.id))?.quote).toEqual(quoted.quote);
      expect((await f.repository.findById(whole.id))?.quote).toEqual(whole.quote);
      const edited = await f.repository.edit(quoted.id, {
        body: '書き直した',
        html: '<p>書き直した</p>',
        mentionedUserIds: [],
        at: later,
        baseVersion: 0,
      });
      expect(edited).toMatchObject({ kind: 'edited', comment: { quote: quoted.quote } });
      await f.repository.softDelete(quoted.id, later, 1);
      expect((await f.repository.findById(quoted.id))?.quote).toBeNull();
    });

    it('取消線なしの空配列と、取消線を記録していない旧形式の引用を区別して読み戻す', async () => {
      const f = await create();
      const n = note();
      const active = comment(f, n, { quote: { ...quote, strikes: [] } });
      const legacy = comment(f, n, { quote: { ...quote } });
      await f.repository.add(active);
      await f.repository.add(legacy);
      expect((await f.repository.findById(active.id))?.quote).toStrictEqual({
        ...quote,
        strikes: [],
      });
      expect((await f.repository.findById(legacy.id))?.quote).toStrictEqual(quote);
    });

    it('いくつものコメントをまとめて返す。削除したものも返し、ないものと ID の形でないものは含めない', async () => {
      const f = await create();
      const [a, b, c] = [comment(f, note()), comment(f, note()), comment(f, note())];
      for (const added of [a, b, c]) await f.repository.add(added);
      await f.repository.softDelete(b.id, later, 0);
      const found = await f.repository.findMany([a.id, b.id, crypto.randomUUID(), 'x']);
      expect(found.map(({ id, deletedAt }) => ({ id, deletedAt }))).toEqual(
        expect.arrayContaining([
          { id: a.id, deletedAt: null },
          { id: b.id, deletedAt: later },
        ]),
      );
      expect(found).toHaveLength(2);
      expect(await f.repository.findMany([])).toEqual([]);
    });

    it('書いたら、コメントを書いたイベントを記録する', async () => {
      const f = await create();
      const n = note();
      const top = comment(f, n);
      const reply = comment(f, n, { parentId: top.id });
      await f.repository.add(top);
      await f.repository.add(reply);
      expect(await delivered(f)).toEqual([
        { type: 'comment.posted', noteId: n, commentId: top.id },
        { type: 'comment.posted', noteId: n, commentId: reply.id },
      ]);
    });

    describe('add の Idempotency-Key', () => {
      const keyed = (
        f: CommentRepositoryFixture,
        noteId: string,
        key: string,
        over: Partial<NewComment> = {},
      ): NewComment => {
        const c = comment(f, noteId, over);
        return { ...c, idempotency: { key, fingerprint: `fp-${c.body}` } };
      };

      it('同じ人が同じ key で書くと、コメントもイベントも書かずに、先のコメントとその指紋を返す。key でも引ける', async () => {
        const f = await create();
        const [n, key] = [note(), crypto.randomUUID()];
        const first = keyed(f, n, key, { body: 'A' });
        const exists = { fingerprint: 'fp-A', comment: stored(first, f.author) };
        expect(await f.repository.findByIdempotencyKey(f.author.id, key)).toBeNull();
        expect(await f.repository.add(first)).toMatchObject({ kind: 'added' });

        expect(await f.repository.add(keyed(f, n, key, { body: 'B', at: later }))).toEqual({
          kind: 'exists',
          ...exists,
        });
        expect(await f.repository.findByIdempotencyKey(f.author.id, key)).toEqual(exists);
        expect(await listed(f, n)).toEqual([exists.comment]);
        expect(await delivered(f)).toEqual([
          { type: 'comment.posted', noteId: n, commentId: first.id },
        ]);
      });

      it('先のコメントが編集・削除されていれば、いまの内容を返す', async () => {
        const f = await create();
        const key = crypto.randomUUID();
        const first = keyed(f, note(), key, { body: 'A' });
        await f.repository.add(first);

        await f.repository.edit(first.id, {
          body: 'B',
          html: '<p>B</p>',
          mentionedUserIds: [],
          at: later,
          baseVersion: 0,
        });
        const edited = stored(first, f.author, {
          body: 'B',
          html: '<p>B</p>',
          editedAt: later,
          version: 1,
        });
        expect(await f.repository.add(keyed(f, first.noteId, key))).toMatchObject({
          kind: 'exists',
          comment: edited,
        });
        await f.repository.softDelete(first.id, later, 1);
        const deleted = { ...edited, body: '', html: '', deletedAt: later };
        expect(await f.repository.add(keyed(f, first.noteId, key))).toMatchObject({
          kind: 'exists',
          comment: deleted,
        });
        expect(await f.repository.findByIdempotencyKey(f.author.id, key)).toMatchObject({
          comment: deleted,
        });
      });

      it('ほかの人は同じ key でも別に書け、key がなければ同じ内容でも毎回書く', async () => {
        const f = await create();
        const [n, key] = [note(), crypto.randomUUID()];
        const mine = keyed(f, n, key);
        const theirs = keyed(f, n, key, { authorId: f.other.id });
        for (const c of [mine, theirs, comment(f, n), comment(f, n)]) {
          expect(await f.repository.add(c)).toMatchObject({ kind: 'added', comment: { id: c.id } });
        }
        expect(await listed(f, n)).toHaveLength(4);
        expect(await f.repository.findByIdempotencyKey(f.other.id, key)).toMatchObject({
          comment: { id: theirs.id },
        });
      });

      it.each(['コメント', '返信'])(
        '同じ key の%sが同時に届いても、書くのは 1 つで、ほかはそのコメントを返す',
        async (kind) => {
          const f = await create();
          const [n, key] = [note(), crypto.randomUUID()];
          const top = comment(f, n);
          await f.repository.add(top);
          await delivered(f);
          const parentId = kind === '返信' ? top.id : null;
          const racing = Array.from({ length: 5 }, () =>
            keyed(f, n, key, { body: '同時', parentId, at: later }),
          );
          const results = await Promise.all(racing.map((c) => f.repository.add(c)));

          const winner = racing.find((_, i) => results[i]?.kind === 'added');
          if (winner === undefined) throw new Error('どれも書かなかった');
          const written = stored(winner, f.author);
          expect(results.filter((r) => r.kind === 'added')).toEqual([
            { kind: 'added', comment: written },
          ]);
          expect(results.filter((r) => r.kind === 'exists')).toEqual(
            Array.from({ length: 4 }, () => ({
              kind: 'exists',
              fingerprint: 'fp-同時',
              comment: written,
            })),
          );
          expect(await listed(f, n)).toEqual([stored(top, f.author), written]);
          expect(await delivered(f)).toEqual([
            { type: 'comment.posted', noteId: n, commentId: winner.id },
          ]);
        },
      );
    });

    it('ないコメントと、ID の形が正しくないものは null', async () => {
      const f = await create();
      expect(await f.repository.findById(crypto.randomUUID())).toBeNull();
      expect(await f.repository.findById('not-a-uuid')).toBeNull();
    });

    it('ノートのコメントを、返信も削除したものも含めて作成日時の古い順（同じなら ID の小さい順）に返す。ほかのノートのものは含めない', async () => {
      const f = await create();
      const [n, other] = [note(), note()];
      const [low, high] = [crypto.randomUUID(), crypto.randomUUID()].sort();
      const first = comment(f, n, { id: high, at });
      const tie = comment(f, n, { id: low, at, authorId: f.other.id });
      const reply = comment(f, n, { parentId: first.id, at: later });
      const earliest = comment(f, n, { at: new Date(at.getTime() - 60_000) });
      // 書いた順と作成日時の順を変えておく（返信は返信先のあとにしか書けない）
      for (const c of [first, reply, tie, earliest, comment(f, other)]) await f.repository.add(c);
      await f.repository.softDelete(first.id, later, 0);

      expect(await listed(f, n)).toEqual([
        stored(earliest, f.author),
        stored(tie, f.other),
        stored(first, f.author, { body: '', html: '', deletedAt: later }),
        stored(reply, f.author),
      ]);
      expect(await listed(f, note())).toEqual([]);
      expect(await listed(f, 'not-a-uuid')).toEqual([]);
    });

    it('一覧の場所は、返信先・削除したか・本文と HTML のバイト数だけを返す', async () => {
      const f = await create();
      const n = note();
      const top = comment(f, n, { body: 'あa', html: '<p>あa</p>' });
      const reply = comment(f, n, { parentId: top.id, at: later });
      for (const c of [top, reply]) await f.repository.add(c);
      await f.repository.softDelete(reply.id, later, 0);
      expect(await f.repository.listPlaces(n)).toEqual([
        { id: top.id, parentId: null, deleted: false, size: 4 + 11 },
        { id: reply.id, parentId: top.id, deleted: true, size: 0 },
      ]);
    });

    it('findHeads は、本文を先頭の指定の文字数までにし、HTML を除いて返す。ないものと ID の形が正しくないものは含めない', async () => {
      const f = await create();
      const n = note();
      const long = comment(f, n, { body: '😀い\nう', mentionedUserIds: [f.other.id] });
      const short = comment(f, n, { body: 'あ' });
      const gone = comment(f, n);
      for (const c of [long, short, gone]) await f.repository.add(c);
      await f.repository.softDelete(gone.id, later, 0);
      const without = ({ html: _, ...rest }: StoredComment) => rest;
      const heads = await f.repository.findHeads(
        [long.id, short.id, gone.id, crypto.randomUUID(), 'not-a-uuid'],
        3,
      );
      expect(heads).toHaveLength(3);
      expect(heads).toEqual(
        expect.arrayContaining([
          without(stored(long, f.author, { body: '😀い\n' })),
          without(stored(short, f.author)),
          without(stored(gone, f.author, { body: '', deletedAt: later })),
        ]),
      );
      expect(await f.repository.findHeads([], 3)).toEqual([]);
    });

    it('versionOf は、書く・編集する・削除するたびに変わり、いいねとほかのノートのコメントでは変わらない', async () => {
      const f = await create();
      const n = note();
      const c = comment(f, n);
      const seen = [await f.repository.versionOf(n)];
      const next = async () => {
        const version = await f.repository.versionOf(n);
        expect(seen).not.toContain(version);
        seen.push(version);
      };
      await f.repository.add(c);
      await next();
      await f.repository.edit(c.id, { ...rewrite('直した'), at: later, baseVersion: 0 });
      await next();
      // 同じ時刻に書き直しても、本文で見分ける
      await f.repository.edit(c.id, {
        ...rewrite('また直した'),
        at: later,
        baseVersion: 1,
      });
      await next();
      // 同じ時刻に同じ本文を保存した場合も版が進み、公開範囲を変える前に確認し直す。
      await f.repository.edit(c.id, { ...rewrite('また直した'), at: later, baseVersion: 2 });
      await next();
      await f.repository.like({ commentId: c.id, userId: f.other.id, at: later });
      await f.repository.add(comment(f, note()));
      expect(await f.repository.versionOf(n)).toBe(seen.at(-1));
      await f.repository.softDelete(c.id, later, 3);
      expect(await f.repository.versionOf(n)).toBe(seen[0]);
      expect(await f.repository.versionOf('not-a-uuid')).toBe(seen[0]);
    });

    it('編集すると本文と HTML と呼んだ人と編集日時が変わり、変えたコメントを返す。ないコメントは null', async () => {
      const f = await create();
      const c = comment(f, note(), { mentionedUserIds: [f.author.id] });
      await f.repository.add(c);

      const rewritten = {
        body: '書き直した',
        html: '<p>書き直した</p>',
        mentionedUserIds: [f.other.id],
      };
      const edit = { ...rewritten, at: later, baseVersion: 0 };
      const edited = stored(c, f.author, { ...rewritten, editedAt: later, version: 1 });
      expect(await f.repository.edit(c.id, edit)).toEqual({ kind: 'edited', comment: edited });
      expect(await f.repository.findById(c.id)).toEqual(edited);
      await delivered(f);
      for (const id of [crypto.randomUUID(), 'not-a-uuid']) {
        expect(await f.repository.edit(id, edit)).toBeNull();
      }
      expect(await delivered(f)).toEqual([]);
    });

    it('書き直しのもとにした版がいまと違えば、何も変えず、イベントも出さず、いまのコメントを返す', async () => {
      const f = await create();
      const c = comment(f, note());
      await f.repository.add(c);
      await delivered(f);
      const latest = new Date(later.getTime() + 1);
      const first = { ...rewrite('A'), at: later, baseVersion: 0 };
      const second = { ...rewrite('B'), mentionedUserIds: [f.other.id], at: latest };
      const afterFirst = stored(c, f.author, { ...rewrite('A'), editedAt: later, version: 1 });

      await f.repository.edit(c.id, first);
      await delivered(f);
      for (const baseVersion of [0, 2]) {
        expect(await f.repository.edit(c.id, { ...second, baseVersion })).toEqual({
          kind: 'changed',
          current: afterFirst,
        });
      }
      expect(await f.repository.findById(c.id)).toEqual(afterFirst);
      expect(await delivered(f)).toEqual([]);

      expect(await f.repository.edit(c.id, { ...second, baseVersion: 1 })).toMatchObject({
        kind: 'edited',
        comment: { body: 'B', editedAt: latest },
      });
    });

    it('同じ版を同時に編集と削除に使っても、成功するのは片方だけで、本文と版が結果に合う', async () => {
      const f = await create();
      const c = comment(f, note());
      await f.repository.add(c);
      const [edit, remove] = await Promise.all([
        f.repository.edit(c.id, { ...rewrite('更新'), at, baseVersion: 0 }),
        f.repository.softDelete(c.id, at, 0),
      ]);
      const current = await f.repository.findById(c.id);
      if (remove === 'deleted') {
        expect(edit).toBeNull();
        expect(current).toMatchObject({ body: '', version: 0, deletedAt: at });
      } else {
        expect(remove).toBe('changed');
        expect(edit).toEqual({ kind: 'edited', comment: current });
        expect(current).toMatchObject({ body: '更新', version: 1, deletedAt: null });
      }
    });

    it('同時刻に元の本文に戻っても、前の版からの編集と削除を拒む', async () => {
      const f = await create();
      const c = comment(f, note());
      await f.repository.add(c);
      const edit = (baseVersion: number, body: string) =>
        f.repository.edit(c.id, { ...rewrite(body), at, baseVersion });
      await edit(0, '確認');
      await edit(1, '変更');
      await edit(2, '確認');
      expect(await edit(1, '別の本文')).toMatchObject({ kind: 'changed', current: { version: 3 } });
      expect(await f.repository.softDelete(c.id, at, 1)).toBe('changed');
      expect(await f.repository.findById(c.id)).toMatchObject({
        body: '確認',
        version: 3,
        deletedAt: null,
      });
      expect(await f.repository.softDelete(c.id, at, 3)).toBe('deleted');
    });

    it('同じコメントを同じもとから 2 つの画面が同時に書き直しても、片方だけが書け、もう片方にはその内容が返る', async () => {
      const f = await create();
      const c = comment(f, note());
      await f.repository.add(c);
      const results = await Promise.all(
        ['A', 'B'].map((body) =>
          f.repository.edit(c.id, { ...rewrite(body), at: later, baseVersion: 0 }),
        ),
      );
      const now = await f.repository.findById(c.id);
      expect(results).toHaveLength(2);
      expect(results).toEqual(
        expect.arrayContaining([
          { kind: 'edited', comment: now },
          { kind: 'changed', current: now },
        ]),
      );
    });

    it('編集したら、コメントを編集したイベントを記録する。版が古くて書かなかったときは記録しない', async () => {
      const f = await create();
      const c = comment(f, note(), { mentionedUserIds: [f.other.id] });
      await f.repository.add(c);
      await delivered(f);
      const edit = (baseVersion: number) =>
        f.repository.edit(c.id, { ...rewrite('x'), at: later, baseVersion });
      await edit(0);
      expect(await delivered(f)).toEqual([
        { type: 'comment.edited', noteId: c.noteId, commentId: c.id },
      ]);
      await edit(0);
      expect(await delivered(f)).toEqual([]);
    });

    it('削除したら、コメントを削除したイベントを 1 度だけ記録する。版が古くて消さなかったときは記録しない', async () => {
      const f = await create();
      const c = comment(f, note());
      await f.repository.add(c);
      await delivered(f);
      await f.repository.softDelete(c.id, later, 1);
      expect(await delivered(f)).toEqual([]);
      await f.repository.softDelete(c.id, later, 0);
      await f.repository.softDelete(c.id, later, 0);
      expect(await delivered(f)).toEqual([
        { type: 'comment.deleted', noteId: c.noteId, commentId: c.id },
      ]);
    });

    it('リンクのカードの印がある HTML だけを、古い順に limit 件まで返す。削除したもの・ほかのノートのものは返さない', async () => {
      const f = await create();
      const n = note();
      const slot = (name: string) =>
        `${LINK_CARD_SLOT}<a href="https://${name}.example.com/">x</a></p>`;
      const [b, a, gone] = [
        comment(f, n, { html: slot('b'), at: later }),
        comment(f, n, { html: slot('a') }),
        comment(f, n, { html: slot('gone') }),
      ];
      for (const c of [b, a, gone, comment(f, n), comment(f, note(), { html: slot('other') })]) {
        await f.repository.add(c);
      }
      await f.repository.softDelete(gone.id, later, 0);
      expect(await f.repository.listHtmlWithLinkCards(n, 10)).toEqual([slot('a'), slot('b')]);
      expect(await f.repository.listHtmlWithLinkCards(n, 1)).toEqual([slot('a')]);
    });

    it('削除すると本文と HTML と呼んだ人が空になって削除日時が入る。もう一度削除しても最初の日時のままで、削除したものは編集できない', async () => {
      const f = await create();
      const c = comment(f, note(), { mentionedUserIds: [f.other.id] });
      await f.repository.add(c);
      const empty = { body: '', html: '', mentionedUserIds: [] };
      const deleted = stored(c, f.author, { ...empty, deletedAt: at });

      expect(await f.repository.softDelete(c.id, at, 1)).toBe('changed');
      expect(await f.repository.softDelete(c.id, at, 0)).toBe('deleted');
      expect(await f.repository.softDelete(c.id, later, 0)).toBe('deleted');
      expect(await f.repository.findById(c.id)).toEqual(deleted);
      const restored = { ...rewrite('戻したい'), mentionedUserIds: [f.other.id], at: later };
      for (const baseVersion of [0, 1]) {
        expect(await f.repository.edit(c.id, { ...restored, baseVersion })).toBeNull();
      }
      expect(await f.repository.findById(c.id)).toEqual(deleted);
      // ないコメントの削除は何もしない
      await f.repository.softDelete(crypto.randomUUID(), at, 0);
      await f.repository.softDelete('not-a-uuid', at, 0);
    });

    describe('書いたあとにほかの画面が同じコメントを書き換えても、応答は自分が書いたコメント', () => {
      const b = { ...rewrite('B'), at: later, baseVersion: 0 };
      const a = rewrite('A');

      it.each([
        [
          '編集',
          (f: CommentRepositoryFixture, id: string) => f.repository.edit(id, b).then(() => {}),
        ],
        [
          '削除',
          (f: CommentRepositoryFixture, id: string) =>
            f.repository.softDelete(id, later, 0).then(() => {}),
        ],
      ])('投稿のあとの%s', async (_, other) => {
        const f = await create();
        const c = comment(f, note(), a);
        interleaveOnFindById(f.repository, () => other(f, c.id));
        expect(await f.repository.add(c)).toEqual({ kind: 'added', comment: stored(c, f.author) });
      });

      it.each([
        [
          '編集',
          (f: CommentRepositoryFixture, id: string) =>
            f.repository.edit(id, { ...b, baseVersion: 1 }).then(() => {}),
        ],
        [
          '削除',
          (f: CommentRepositoryFixture, id: string) =>
            f.repository.softDelete(id, later, 1).then(() => {}),
        ],
      ])('編集のあとの%s', async (_, other) => {
        const f = await create();
        const c = comment(f, note());
        await f.repository.add(c);
        interleaveOnFindById(f.repository, () => other(f, c.id));
        expect(await f.repository.edit(c.id, { ...a, at, baseVersion: 0 })).toEqual({
          kind: 'edited',
          comment: stored(c, f.author, { ...a, editedAt: at, version: 1 }),
        });
      });
    });

    it('noteIdsUsingAttachment は、上げた人の削除していないコメントのうち、本文でファイルを使うもののノートを重なりなしで返す', async () => {
      const f = await create();
      const file = crypto.randomUUID();
      const used = (path: string) => `![図](/files/${path}/図.png)`;
      const [n, m, k, gone] = [note(), note(), note(), note()];
      await f.repository.add(comment(f, n, { body: used(file) }));
      await f.repository.add(comment(f, n, { body: `[資料](/files/${file.toUpperCase()}/a.pdf)` }));
      await f.repository.add(comment(f, m, { body: `前置き\n${used(file)}` }));
      // ほかの人のコメント、削除したコメント、ID が途中までしか合わないもの、ほかのファイルは数えない
      await f.repository.add(comment(f, k, { authorId: f.other.id, body: used(file) }));
      const removed = comment(f, gone, { body: used(file) });
      await f.repository.add(removed);
      await f.repository.softDelete(removed.id, later, 0);
      await f.repository.add(comment(f, k, { body: `/files/${file}` }));
      await f.repository.add(comment(f, k, { body: used(crypto.randomUUID()) }));

      const attachment = { id: file, uploaderId: f.author.id };
      expect((await f.repository.noteIdsUsingAttachment(attachment)).toSorted()).toEqual(
        [n, m].toSorted(),
      );
      expect(
        await f.repository.noteIdsUsingAttachment({ id: 'not-a-uuid', uploaderId: f.author.id }),
      ).toEqual([]);
    });

    it('usedAttachmentIds は、だれかの削除していないコメントが本文で使うファイルだけを重なりなしで返す', async () => {
      const f = await create();
      const [a, b, removed, bare] = Array.from({ length: 4 }, () => crypto.randomUUID()) as [
        string,
        string,
        string,
        string,
      ];
      const used = (...ids: string[]) => ids.map((id) => `![図](/files/${id}/図.png)`).join('\n');
      await f.repository.add(comment(f, note(), { body: used(a, b.toUpperCase()) }));
      await f.repository.add(comment(f, note(), { authorId: f.other.id, body: used(a) }));
      const gone = comment(f, note(), { body: used(removed) });
      await f.repository.add(gone);
      await f.repository.softDelete(gone.id, later, 0);
      await f.repository.add(comment(f, note(), { body: `/files/${bare}` }));

      const found = await f.repository.usedAttachmentIds([a, b, removed, bare]);
      expect(found.toSorted()).toEqual([a, b].toSorted());
      expect(await f.repository.usedAttachmentIds([a])).toEqual([a]);
      expect(await f.repository.usedAttachmentIds([])).toEqual([]);
    });

    describe('countHumanByDay', () => {
      /** 数え始める時刻（日本時間の 25 日の 0 時） */
      const since = new Date('2026-11-25T00:00:00+09:00');
      /** 日本時間の 25 日の終わり（UTC でも 25 日） */
      const endOf25 = new Date('2026-11-25T14:59:59.999Z');
      /** 日本時間では 26 日の 0 時（UTC ではまだ 25 日） */
      const startOf26 = new Date('2026-11-25T15:00:00Z');

      it('人として書いた削除していないコメントの数を、書いた日本時間の日ごとに返す。AI のコメント、削除したもの、since より前のもの、ほかの人のものは数えない', async () => {
        const f = await create();
        const [n, m] = [note(), note()];
        const top = comment(f, n, { at: since });
        await f.repository.add(top);
        // 返信も、ほかのノートのものも数える。編集しても書いた日のまま 1 回
        await f.repository.add(comment(f, n, { parentId: top.id, at: endOf25 }));
        const edited = comment(f, m, { at: startOf26 });
        await f.repository.add(edited);
        await f.repository.edit(edited.id, {
          ...rewrite('書き直した'),
          at: later,
          baseVersion: 0,
        });
        // 数えないもの
        await f.repository.add(comment(f, n, { at: new Date(since.getTime() - 1) }));
        await f.repository.add(comment(f, n, { at: startOf26, authorType: 'agent' }));
        const deleted = comment(f, n, { at: startOf26 });
        await f.repository.add(deleted);
        await f.repository.softDelete(deleted.id, later, 0);
        await f.repository.add(comment(f, n, { at: since, authorId: f.other.id }));

        const counted = await f.repository.countHumanByDay(f.author.id, since, 'Asia/Tokyo');
        expect(counted.toSorted((a, b) => (a.day < b.day ? -1 : 1))).toEqual([
          { day: '2026-11-25', count: 2 },
          { day: '2026-11-26', count: 1 },
        ]);
        expect(await f.repository.countHumanByDay(f.other.id, since, 'Asia/Tokyo')).toEqual([
          { day: '2026-11-25', count: 1 },
        ]);
      });

      it('時間帯を変えると、その時間帯の日ごとに数える。夏時間のある地域では、差が日によって違う', async () => {
        const f = await create();
        const n = note();
        // ニューヨークの 10 月 31 日 23 時 30 分（夏時間）と、11 月 1 日 23 時 30 分（冬時間）
        for (const at of ['2026-11-01T03:30:00Z', '2026-11-02T04:30:00Z'])
          await f.repository.add(comment(f, n, { at: new Date(at) }));
        const count = async (timeZone: string) =>
          (await f.repository.countHumanByDay(f.author.id, new Date(0), timeZone))
            .map(({ day }) => day)
            .toSorted();
        expect(await count('America/New_York')).toEqual(['2026-10-31', '2026-11-01']);
        expect(await count('UTC')).toEqual(['2026-11-01', '2026-11-02']);
      });

      it('コメントがなければ空', async () => {
        const f = await create();
        expect(await f.repository.countHumanByDay(f.author.id, since, 'Asia/Tokyo')).toEqual([]);
      });
    });

    it('人としてコメントしたノートを、最後に書いた順に重なりなしで返す。AI のコメントと削除したものは数えない', async () => {
      const f = await create();
      const [n, m, byAgent, removed, byOther] = [note(), note(), note(), note(), note()];
      const minutes = (count: number) => new Date(at.getTime() + count * 60_000);
      await f.repository.add(comment(f, n, { at: minutes(1) }));
      await f.repository.add(comment(f, m, { at: minutes(2) }));
      await f.repository.add(comment(f, n, { at: minutes(3) }));
      await f.repository.add(comment(f, byAgent, { at: minutes(4), authorType: 'agent' }));
      const deleted = comment(f, removed, { at: minutes(5) });
      await f.repository.add(deleted);
      await f.repository.softDelete(deleted.id, minutes(6), 0);
      await f.repository.add(comment(f, byOther, { at: minutes(7), authorId: f.other.id }));
      expect(await f.repository.noteIdsCommentedBy(f.author.id, 10)).toEqual([n, m]);
      expect(await f.repository.noteIdsCommentedBy(f.author.id, 1)).toEqual([n]);
    });

    it('countMany は、渡したノートごとの削除していないコメントの数を、返信と AI のコメントも含めて返す。コメントのないノートと、渡さなかったノートは含めない', async () => {
      const f = await create();
      const [three, one, removed, none, notAsked] = [note(), note(), note(), note(), note()];
      const top = comment(f, three);
      await f.repository.add(top);
      await f.repository.add(comment(f, three, { parentId: top.id, authorId: f.other.id }));
      await f.repository.add(comment(f, three, { authorType: 'agent' }));
      // 削除したコメントは数えず、残っている返信は数える
      const deleted = comment(f, one);
      await f.repository.add(deleted);
      await f.repository.add(comment(f, one, { parentId: deleted.id }));
      await f.repository.softDelete(deleted.id, later, 0);
      const only = comment(f, removed);
      await f.repository.add(only);
      await f.repository.softDelete(only.id, later, 0);
      await f.repository.add(comment(f, notAsked));

      expect(await f.repository.countMany([three, one, removed, none])).toEqual(
        new Map([
          [three, 3],
          [one, 1],
        ]),
      );
      expect(await f.repository.countMany([])).toEqual(new Map());
    });

    it('ノートのコメントをまとめて消すと、返信も含めて消え、ほかのノートのコメントは残る。もう一度消しても何もしない', async () => {
      const f = await create();
      const [n, other] = [note(), note()];
      const top = comment(f, n);
      const reply = comment(f, n, { parentId: top.id, at: later });
      const kept = comment(f, other);
      for (const c of [top, reply, kept]) await f.repository.add(c);

      await f.repository.removeAll(n);
      await f.repository.removeAll(n);
      expect(await listed(f, n)).toEqual([]);
      expect(await f.repository.findById(reply.id)).toBeNull();
      expect(await listed(f, other)).toEqual([stored(kept, f.author)]);
    });

    describe('いいね', () => {
      const user = () => crypto.randomUUID();
      const none = new Map();

      it('付けた人ごとに数え、付けた人には liked が true。いいねのないコメントと、渡さなかったコメントは含めない', async () => {
        const f = await create();
        const n = note();
        const [two, one, zero, notAsked] = [
          comment(f, n),
          comment(f, n),
          comment(f, n),
          comment(f, n),
        ];
        for (const c of [two, one, zero, notAsked]) await f.repository.add(c);
        const [alice, bob] = [user(), user()];
        for (const [c, userId] of [
          [two, alice],
          [two, bob],
          [one, bob],
          [notAsked, alice],
        ] as const) {
          expect(await f.repository.like({ commentId: c.id, userId, at })).toBe(true);
        }
        const asked = [two.id, one.id, zero.id];
        expect(await f.repository.likesOf(asked, alice)).toEqual(
          new Map([
            [two.id, { count: 2, liked: true }],
            [one.id, { count: 1, liked: false }],
          ]),
        );
        expect(await f.repository.likesOf([], alice)).toEqual(none);
      });

      it('同じ人が何度付けても 1 件。取り消すとその人の分だけ減り、付けていない取り消しは何もしない', async () => {
        const f = await create();
        const c = comment(f, note());
        await f.repository.add(c);
        const [alice, bob] = [user(), user()];
        for (const userId of [alice, alice, bob]) {
          expect(await f.repository.like({ commentId: c.id, userId, at })).toBe(true);
        }
        await f.repository.unlike(c.id, alice);
        await f.repository.unlike(c.id, alice);
        await f.repository.unlike(crypto.randomUUID(), bob);
        expect(await f.repository.likesOf([c.id], alice)).toEqual(
          new Map([[c.id, { count: 1, liked: false }]]),
        );
      });

      it('付いていなかったいいねを付けたときだけ、いいねを付けたイベントを記録する', async () => {
        const f = await create();
        const c = comment(f, note());
        await f.repository.add(c);
        await delivered(f);
        const alice = user();
        await f.repository.like({ commentId: c.id, userId: alice, at });
        await f.repository.like({ commentId: c.id, userId: alice, at });
        expect(await delivered(f)).toEqual([
          { type: 'comment.liked', noteId: c.noteId, commentId: c.id, userId: alice },
        ]);
      });

      it('削除したコメントと、ないコメントには付けず、イベントも記録しない', async () => {
        const f = await create();
        const c = comment(f, note());
        await f.repository.add(c);
        await f.repository.softDelete(c.id, later, 0);
        await delivered(f);
        for (const commentId of [c.id, crypto.randomUUID()]) {
          expect(await f.repository.like({ commentId, userId: user(), at })).toBe(false);
        }
        expect(await f.repository.likesOf([c.id], user())).toEqual(none);
        expect(await delivered(f)).toEqual([]);
      });

      it('ノートのコメントをまとめて消すと、そのコメントのいいねも消え、ほかのノートのものは残る', async () => {
        const f = await create();
        const [c, kept] = [comment(f, note()), comment(f, note())];
        const alice = user();
        for (const each of [c, kept]) {
          await f.repository.add(each);
          await f.repository.like({ commentId: each.id, userId: alice, at });
        }
        await f.repository.removeAll(c.noteId);
        expect(await f.repository.likesOf([c.id, kept.id], alice)).toEqual(
          new Map([[kept.id, { count: 1, liked: true }]]),
        );
      });
    });
  });
}
