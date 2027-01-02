import {
  createNote,
  type EventOutbox,
  type LockedPeerReview,
  type NewPeerReviews,
  type NewSuggestion,
  type NoteForSuggestion,
  type NoteRepository,
  type PeerReview,
  type PeerReviewRepository,
  type PeerReviewState,
  type SessionViewer,
  type SuggestionContent,
  type SuggestionRepository,
  updateNote,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';

/** 共通テストに渡すもの */
export interface PeerReviewRepositoryFixture {
  repository: PeerReviewRepository;
  suggestions: SuggestionRepository;
  notes: NoteRepository;
  /** repository と suggestions が記録したイベントを配る */
  outbox: Pick<EventOutbox, 'deliver'>;
  /** 有効な人を書き、その ID を返す */
  insertUser(): Promise<string>;
  disable(userId: string): Promise<void>;
  /** userId の人のトークンを書き、その ID を返す */
  insertToken(userId: string): Promise<string>;
}

const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 1, minute, 0, 123));
const TITLE = '題';
const BODY = 'これをを使う🍣';
const stop = () => ({ kind: 'stop' as const });

/** 原稿の確認の依頼の保存の接続口に共通のテスト。create はテストごとに呼ぶ */
export function describePeerReviewRepository(
  name: string,
  create: () => Promise<PeerReviewRepositoryFixture>,
) {
  describe(`PeerReviewRepository: ${name}`, () => {
    const setup = async () => {
      const fixture = await create();
      const { repository, suggestions, notes, outbox, insertUser } = fixture;
      const [ownerId, alice, bob] = [await insertUser(), await insertUser(), await insertUser()];
      const viewer: SessionViewer = { kind: 'session', userId: ownerId, role: 'member' };
      const noteDeps = { notes, ids: uuidV7Ids, clock: { now: () => at(0) } };
      const newNote = async () => {
        const created = await createNote(
          noteDeps,
          viewer,
          { title: TITLE, tags: [], emoji: null, body: BODY, visibility: 'private' },
          null,
        );
        if (created.kind !== 'created') throw new Error('ノートを作れない');
        return created.draft.id;
      };
      const noteId = await newNote();
      const edit = async (change: { title?: string; body?: string }) => {
        const version = (await notes.findDraft(noteId))?.version ?? -1;
        const edited = await updateNote(noteDeps, viewer, noteId, version, change);
        expect(edited.kind).toBe('updated');
      };
      const requests = (
        reviewers: string[],
        {
          minute = 1,
          by = ownerId,
          message = '手順を\n見てください🍣',
          ...manuscript
        }: Partial<NewPeerReviews['manuscript']> & {
          minute?: number;
          by?: string;
          message?: string | null;
        } = {},
      ): NewPeerReviews => ({
        manuscript: {
          ...{ id: uuidV7Ids.newId(), version: 0, title: TITLE, body: BODY, html: '<p>これ</p>' },
          ...{ attachmentIds: [], ...manuscript },
        },
        ownerId: by,
        message,
        createdAt: at(minute),
        reviewers: reviewers.map((userId) => ({ id: uuidV7Ids.newId(), userId })),
      });
      const ask = async (
        reviewers: string[],
        { to = noteId, ...over }: Parameters<typeof requests>[1] & { to?: string } = {},
      ): Promise<PeerReview[]> => {
        const asked = await repository.create<{ kind: string }>(to, () =>
          requests(reviewers, over),
        );
        if ('kind' in asked) throw new Error('確認を頼めない');
        // 返る順は決まっていないので、頼んだ人の順にする
        return reviewers.flatMap(
          (id) => asked.added.find(({ reviewer }) => reviewer.id === id) ?? [],
        );
      };
      const askOne = async (reviewer: string, over: Parameters<typeof ask>[1] = {}) => {
        const [review] = await ask([reviewer], over);
        if (review === undefined) throw new Error('依頼がない');
        return review;
      };
      const settle = (review: Pick<PeerReview, 'noteId' | 'id'>, state: PeerReviewState) =>
        repository.settle<{ kind: string }>(review.noteId, review.id, () => ({ state }));
      const confirm = (review: PeerReview, minute = 8) =>
        settle(review, { kind: 'confirmed', at: at(minute) });
      const trash = (id: string) =>
        notes.changeAccess(id, () => ({
          kind: 'write',
          change: {
            ...{ visibility: 'private', readerIds: [], coEditorIds: [], at: at(3) },
            ...{ trash: { deletedAt: at(3), purgeAfter: at(4) }, share: null, events: [] },
          },
        }));
      const cancel = (review: PeerReview, minute = 9) =>
        settle(review, { kind: 'canceled', at: at(minute), confirmedAt: null });
      /** このノートの依頼のイベントのうち、まだ配っていないもの */
      const events = async () => {
        const seen: unknown[] = [];
        await outbox.deliver(1000, new Date(), async (event) => {
          const { type } = event;
          if (type !== 'peer_review.requested' && type !== 'peer_review.confirmed') return;
          if (event.noteId === noteId) seen.push(event);
        });
        return seen;
      };
      const comment = (
        { id: reviewId, version }: PeerReview,
        over: Partial<NewSuggestion> & { tokenId?: string | null } = {},
      ): NewSuggestion => {
        const { tokenId = null, ...rest } = over;
        return {
          ...{ id: uuidV7Ids.newId(), createdAt: at(5), reason: '分かりやすい' },
          ...{ category: null, priority: null, evidence: null },
          sender: { kind: 'peer', reviewId, baseVersion: version, tokenId },
          ...rest,
        };
      };
      const send = async (review: PeerReview, over: Parameters<typeof comment>[1] = {}) => {
        const sent = await repository.suggest<{ kind: string }>(
          ...([review.noteId, review.id, REMARK] as const),
          () => comment(review, over),
        );
        if ('kind' in sent) throw new Error('案を返せない');
        return sent;
      };
      return {
        ...{ ...fixture, suggestions, ownerId, alice, bob, noteId, newNote, edit, requests },
        ...{ ask, askOne, settle, confirm, trash, cancel, events, comment, send },
      };
    };
    const REMARK = { kind: 'remark', original: null, replacement: null } as const;
    type Id = Pick<PeerReview, 'id'>;
    const ids = (reviews: readonly (Id | { review: Id })[]) =>
      reviews.map((each) => ('review' in each ? each.review.id : each.id));

    describe('create', () => {
      it('ノートと、取り消していない依頼を渡して決めさせ、原稿と依頼を足してイベントを記録する', async () => {
        const s = await setup();
        const before = await s.ask([s.alice], { version: 4 });
        const canceled = await s.askOne(s.bob, { version: 4 });
        await s.cancel(canceled);
        await s.askOne(s.alice, { to: await s.newNote() });
        await s.events();

        const asked = s.requests([s.bob, s.alice], { minute: 2 });
        let seen: [NoteForSuggestion | null, PeerReview[]] | null = null;
        const result = await s.repository.create<{ kind: string }>(s.noteId, (...locked) => {
          seen = locked;
          return asked;
        });
        expect(seen).toEqual([
          expect.objectContaining({ ownerId: s.ownerId, coEditors: [], version: 0 }),
          before,
        ]);
        const person = (id: string) => ({
          ...{ id, handle: expect.any(String), displayName: expect.any(String), disabled: false },
        });
        const { attachmentIds: _, ...manuscript } = asked.manuscript;
        const added = asked.reviewers.map(({ id, userId }) => ({
          ...{ id, noteId: s.noteId, manuscriptId: manuscript.id, version: 0 },
          ...{ owner: person(s.ownerId), reviewer: person(userId), message: asked.message },
          ...{ createdAt: at(2), state: { kind: 'requested' } },
        }));
        expect(result).toEqual({ added: expect.arrayContaining(added) });
        expect(result).toMatchObject({ added: { length: added.length } });
        expect(await s.repository.findManuscript(manuscript.id)).toEqual({
          ...manuscript,
          noteId: s.noteId,
        });
        expect(await s.events()).toEqual(
          added.map(({ id }) => ({
            type: 'peer_review.requested',
            ...{ noteId: s.noteId, reviewId: id },
          })),
        );
      });

      it('同じ版でも、別に頼めば別の原稿にし、リンク先と見せるファイルを混ぜない', async () => {
        const s = await setup();
        const [file, another] = [uuidV7Ids.newId(), uuidV7Ids.newId()];
        const first = await s.askOne(s.alice, { html: '<p>前</p>', attachmentIds: [file] });
        const second = await s.askOne(s.bob, { html: '<p>後</p>', attachmentIds: [another] });
        for (const [review, html] of [
          [first, '<p>前</p>'],
          [second, '<p>後</p>'],
        ] as const) {
          expect(await s.repository.findManuscript(review.manuscriptId)).toMatchObject({ html });
        }
        const sharing = async (id: string, reviewer: string) =>
          (await s.repository.listSharing(id, reviewer)).length;
        expect([await sharing(file, s.bob), await sharing(another, s.bob)]).toEqual([0, 1]);
      });

      it('取り消した人には、同じ版をまた頼める。前の持ち主の依頼が残っていても、新しい持ち主が頼める', async () => {
        const s = await setup();
        const first = await s.askOne(s.alice);
        await s.cancel(first);
        const again = await s.askOne(s.alice);
        const byHeir = await s.askOne(s.alice, { by: s.bob });
        expect(new Set(ids([first, again, byHeir])).size).toBe(3);
        expect(byHeir.owner.id).toBe(s.bob);
      });

      it('断れば何も書かない。ないノートか、ID の形が正しくないノートなら、null と空の並びを渡す', async () => {
        const s = await setup();
        const seen: unknown[] = [];
        for (const id of [s.noteId, uuidV7Ids.newId(), 'x']) {
          const answer = await s.repository.create(id, (note, active) => {
            seen.push([note === null, active]);
            return stop();
          });
          expect(answer).toEqual({ kind: 'stop' });
        }
        expect(seen).toEqual([
          [false, []],
          [true, []],
          [true, []],
        ]);
        expect(await s.repository.listForNote(s.noteId, s.ownerId, 10)).toEqual([]);
        expect(await s.events()).toEqual([]);
      });
    });

    describe('settle', () => {
      it('ノートと依頼を渡して決めさせ、状態を変える。確認済みにしたときだけイベントを記録する', async () => {
        const s = await setup();
        const review = await s.askOne(s.alice);
        await s.events();
        const states: PeerReviewState[] = [
          { kind: 'confirmed', at: at(3) },
          { kind: 'canceled', at: at(4), confirmedAt: at(3) },
        ];
        let now: PeerReview = review;
        for (const state of states) {
          let seen: unknown = null;
          const settled = await s.repository.settle<{ kind: string }>(
            s.noteId,
            review.id,
            (...locked) => {
              seen = locked;
              return { state };
            },
          );
          expect(seen).toEqual([expect.objectContaining({ ownerId: s.ownerId }), now]);
          now = { ...review, state };
          expect(settled).toEqual(now);
          expect((await s.repository.find(review.id))?.review).toEqual(now);
        }
        expect(await s.events()).toEqual([
          { type: 'peer_review.confirmed', noteId: s.noteId, reviewId: review.id },
        ]);
      });

      it('確認の前に取り消した依頼には、確認した日時がない', async () => {
        const s = await setup();
        const review = await s.askOne(s.alice);
        await s.cancel(review, 3);
        expect((await s.repository.find(review.id))?.review.state).toEqual({
          ...{ kind: 'canceled', at: at(3), confirmedAt: null },
        });
      });

      it('ほかのノートの依頼、ない依頼、ID の形が正しくない依頼は null を渡し、断れば何も書かない', async () => {
        const s = await setup();
        const review = await s.askOne(s.alice);
        const other = await s.newNote();
        await s.events();
        const seen: unknown[] = [];
        for (const [noteId, id] of [
          [s.noteId, review.id],
          [other, review.id],
          [s.noteId, uuidV7Ids.newId()],
          [s.noteId, 'x'],
          ['x', review.id],
        ] as const) {
          const answer = await s.repository.settle(noteId, id, (note, found) => {
            seen.push([note !== null, found?.id ?? null]);
            return stop();
          });
          expect(answer).toEqual({ kind: 'stop' });
        }
        expect(seen).toEqual([
          [true, review.id],
          [true, null],
          [true, null],
          [true, null],
          [false, null],
        ]);
        expect((await s.repository.find(review.id))?.review).toEqual(review);
        expect(await s.events()).toEqual([]);
      });
    });

    describe('suggest', () => {
      it('ロックしたものを渡して決めさせ、案を足して返す。出した側は、頼まれた人と依頼から引く', async () => {
        const s = await setup();
        const review = await s.askOne(s.alice, { version: 3 });
        const tokenId = await s.insertToken(s.alice);
        const fromAi = await s.send(review, { tokenId });
        const { displayName } = review.reviewer;
        const origin = {
          ...{
            kind: 'peer',
            userId: s.alice,
            displayName,
            disabled: false,
            reviewId: review.id,
            baseVersion: 3,
          },
        };
        expect(fromAi).toEqual({
          ...{ id: fromAi.id, noteId: s.noteId, content: REMARK, reason: '分かりやすい' },
          ...{ category: null, priority: null, evidence: null, createdAt: at(5), status: 'open' },
          ...{ closedBy: null, closedAt: null, reply: null, appliedVersion: null },
          origin: { ...origin, byAgent: true },
        });

        let seen: LockedPeerReview | null = null;
        const text: SuggestionContent = {
          ...({ kind: 'text', original: 'をを', replacement: 'を' } as const),
          target: { heading: null, paragraph: BODY, start: 2 },
        };
        const byHand = await s.repository.suggest<{ kind: string }>(
          s.noteId,
          review.id,
          text,
          (locked) => {
            seen = locked;
            return s.comment(review, { reason: null });
          },
        );
        expect(seen).toEqual({
          ...{ note: expect.objectContaining({ ownerId: s.ownerId }), review },
          ...{ same: [], open: [fromAi] },
        });
        expect(byHand).toMatchObject({
          ...{ content: text, reason: null, origin: { ...origin, byAgent: false } },
        });
        const found: LockedPeerReview[] = [];
        await s.repository.suggest(s.noteId, review.id, REMARK, (locked) => {
          found.push(locked);
          return stop();
        });
        expect(found.map(({ same }) => same)).toEqual([[fromAi]]);

        await s.disable(s.alice);
        const open = await s.suggestions.listOpen(s.noteId, null);
        expect(open.map((each) => each.origin)).toEqual([
          { ...origin, disabled: true, byAgent: true },
          { ...origin, disabled: true, byAgent: false },
        ]);
      });

      it('依頼ごとと、ノートの全部とで並ぶ。送ったトークンや、読者としての案には混ざらない', async () => {
        const s = await setup();
        const tokenId = await s.insertToken(s.alice);
        const [first, second] = [await s.askOne(s.alice), await s.askOne(s.alice, { version: 1 })];
        const sent = [await s.send(first, { tokenId }), await s.send(second)];
        const listed = async (sender: Parameters<SuggestionRepository['listOpen']>[1]) => [
          (await s.suggestions.listOpen(s.noteId, sender)).map(({ id }) => id),
          await s.suggestions.countOpenTexts(s.noteId, sender),
        ];
        const closed = await s.send(second, { reason: '取り下げた' });
        await s.suggestions.close(s.noteId, closed.id, () => ({
          ...({ outcome: 'withdrawn', reply: null } as const),
          ...{ by: s.alice, at: at(6) },
        }));
        await s.send(await s.askOne(s.bob, { to: await s.newNote() }));
        await s.askOne(s.bob);
        expect(await s.suggestions.countOpenByPeerReview(s.noteId)).toEqual(
          new Map([
            [first.id, 1],
            [second.id, 1],
          ]),
        );
        expect(await s.suggestions.countOpenByPeerReview('x')).toEqual(new Map());
        expect(await listed(null)).toEqual([sent.map(({ id }) => id), 2]);
        expect(await listed({ kind: 'peer', reviewId: first.id })).toEqual([[sent[0]?.id], 1]);
        expect(await listed({ kind: 'peer', reviewId: second.id })).toEqual([[sent[1]?.id], 1]);
        for (const sender of [
          { kind: 'token', tokenId },
          { kind: 'reader', userId: s.alice },
          { kind: 'review', userId: s.alice, agent: 'codex' },
        ] as const) {
          expect(await listed(sender), sender.kind).toEqual([[], 0]);
        }
      });

      it('ほかのノートの依頼、ない依頼、ID の形が正しくない依頼は null を渡し、断れば何も書かない', async () => {
        const s = await setup();
        const review = await s.askOne(s.alice);
        const other = await s.newNote();
        const seen: unknown[] = [];
        for (const [noteId, id] of [
          [other, review.id],
          [s.noteId, uuidV7Ids.newId()],
          [s.noteId, 'x'],
          ['x', review.id],
        ] as const) {
          const answer = await s.repository.suggest(noteId, id, REMARK, (locked) => {
            seen.push([locked.note !== null, locked.review]);
            return stop();
          });
          expect(answer).toEqual({ kind: 'stop' });
        }
        expect(seen).toEqual([
          [true, null],
          [true, null],
          [true, null],
          [false, null],
        ]);
        expect(await s.suggestions.listOpen(s.noteId, null)).toEqual([]);
      });
    });

    describe('読む', () => {
      it('ない ID と、形が正しくない ID は null。大文字の ID でも見つける', async () => {
        const s = await setup();
        const review = await s.askOne(s.alice);
        for (const id of [uuidV7Ids.newId(), 'x']) {
          expect(await s.repository.find(id)).toBeNull();
          expect(await s.repository.findManuscript(id)).toBeNull();
        }
        expect((await s.repository.find(review.id.toUpperCase()))?.review).toEqual(review);
      });

      it('依頼は、いまのノートの持ち主と、ゴミ箱に入れた日時と一緒に返す', async () => {
        const s = await setup();
        const review = await s.askOne(s.alice);
        const note = { ownerId: s.ownerId, deletedAt: null };
        expect(await s.repository.find(review.id)).toEqual({ review, note });
        await s.trash(s.noteId);
        const trashed = { review, note: { ...note, deletedAt: at(3) } };
        expect(await s.repository.find(review.id)).toEqual(trashed);
        expect(await s.repository.listReceivedInNote(s.alice, s.noteId)).toEqual([
          { ...trashed, title: TITLE },
        ]);
      });

      it('書き手の一覧は、その人が頼んだものだけを、取り消していないものから、それぞれ新しい順に返す', async () => {
        const s = await setup();
        const old = await s.askOne(s.alice, { version: 1 });
        const canceledFirst = await s.askOne(s.bob, { version: 1, minute: 2 });
        const canceledLast = await s.askOne(s.bob, { version: 2, minute: 6 });
        await s.cancel(canceledFirst);
        await s.cancel(canceledLast);
        // 一度に頼んだ 2 人は日時が同じなので、ID の大きい順
        const together = await s.ask([s.alice, s.bob], { version: 3, minute: 3 });
        await s.askOne(s.alice, { by: s.bob, minute: 7 });
        await s.askOne(s.alice, { to: await s.newNote() });
        const list = async (limit: number) =>
          ids(await s.repository.listForNote(s.noteId, s.ownerId, limit));
        const expected = ids([...together.toReversed(), old, canceledLast, canceledFirst]);
        expect(await list(10)).toEqual(expected);
        expect(await list(4)).toEqual(expected.slice(0, 4));
        expect(await s.repository.listForNote('x', s.ownerId, 10)).toEqual([]);
      });

      it.each([
        { change: '題', edits: [{ title: '別の題' }], changed: true },
        { change: '本文', edits: [{ body: '別の本文' }], changed: true },
        {
          change: '直して元に戻した本文',
          edits: [{ body: '別の本文' }, { body: BODY }],
          changed: false,
        },
      ])('$changeが変わったかは、いまの下書きと比べて $changed', async ({ edits, changed }) => {
        const s = await setup();
        await s.askOne(s.alice);
        for (const edit of edits) await s.edit(edit);
        const [listed] = await s.repository.listForNote(s.noteId, s.ownerId, 10);
        expect(listed?.changed).toBe(changed);
      });

      it('頼まれた人の一覧は、取り消していないものを、原稿の題と一緒に新しい順に返す', async () => {
        const s = await setup();
        const other = await s.newNote();
        const old = await s.askOne(s.alice);
        const [, latest] = await s.ask([s.bob, s.alice], { to: other, minute: 4, title: '次の題' });
        await s.cancel(await s.askOne(s.alice, { version: 1, minute: 5 }));
        // いまの下書きの題は見せない
        await s.edit({ title: 'まだ見せていない題' });
        const note = { ownerId: s.ownerId, deletedAt: null };
        expect(await s.repository.listReceived(s.alice, 10)).toEqual([
          { review: latest, note, title: '次の題' },
          { review: old, note, title: TITLE },
        ]);
        expect(ids(await s.repository.listReceivedInNote(s.alice, s.noteId))).toEqual([old.id]);
        expect(await s.repository.listReceivedInNote(s.alice, 'x')).toEqual([]);
        expect(await s.repository.listReceived(s.ownerId, 10)).toEqual([]);
      });

      it('頼まれた人の一覧は、確認を待つものをすべて、続けて確認済みのものを決めた件数まで返す。ゴミ箱のノートと、いまの持ち主が頼んだのでないものは、件数に入れない', async () => {
        const s = await setup();
        const confirmedAt = async (minute: number, over: Parameters<typeof s.askOne>[1] = {}) => {
          const review = await s.askOne(s.alice, { version: minute, minute, ...over });
          await s.confirm(review);
          return review;
        };
        const waiting = [await s.askOne(s.alice, { version: 1, minute: 1 })];
        const done = [await confirmedAt(2), await confirmedAt(3), await confirmedAt(4)];
        waiting.push(await s.askOne(s.alice, { version: 5, minute: 5 }));
        // ほかの人の、確認済みのもの
        await s.confirm(await s.askOne(s.bob, { version: 6, minute: 6 }));
        const trashed = await s.newNote();
        await confirmedAt(6, { to: trashed });
        await s.askOne(s.alice, { to: trashed });
        await s.trash(trashed);
        const before = await confirmedAt(7, { by: s.bob });
        const beforeWaiting = await s.askOne(s.alice, { version: 8, minute: 8, by: s.bob });

        const list = async (confirmed: number) =>
          ids(await s.repository.listReceived(s.alice, confirmed));
        const [first, second] = [ids(waiting.toReversed()), ids(done.toReversed())];
        expect(await list(2)).toEqual([...first, ...second.slice(0, 2)]);
        expect(await list(10)).toEqual([...first, ...second]);
        expect(await list(0)).toEqual(first);
        // 1 つのノートのものは、どの状態でもすべて、頼まれた日時の新しい順
        expect(ids(await s.repository.listReceivedInNote(s.alice, s.noteId))).toEqual(
          ids(
            [beforeWaiting, before, waiting[1], ...done.toReversed(), waiting[0]].flatMap(
              (r) => r ?? [],
            ),
          ),
        );
      });
    });

    describe('添付', () => {
      it('原稿と一緒に見せるファイルを、頼まれた人ごとに引く。取り消した依頼からは引かないが、使っているファイルには数える', async () => {
        const s = await setup();
        const [shared, old, unused] = [uuidV7Ids.newId(), uuidV7Ids.newId(), uuidV7Ids.newId()];
        const first = await s.askOne(s.alice, { version: 1, attachmentIds: [old, shared] });
        const second = await s.askOne(s.alice, { version: 2, attachmentIds: [shared] });
        const sharing = async (attachmentId: string, userId: string) =>
          ids(await s.repository.listSharing(attachmentId, userId)).sort();
        expect(await sharing(shared, s.alice)).toEqual(ids([first, second]).sort());
        expect(await sharing(old, s.alice)).toEqual([first.id]);
        expect(await sharing(unused, s.alice)).toEqual([]);
        expect(await sharing(shared, s.bob)).toEqual([]);
        expect(await sharing('x', s.alice)).toEqual([]);
        // 見せてよいかを決めるものが、一緒に返る
        await s.settle(first, { kind: 'confirmed', at: at(5) });
        expect(await s.repository.listSharing(old, s.alice)).toMatchObject([
          {
            note: { ownerId: s.ownerId, deletedAt: null },
            review: {
              ...{ owner: { id: s.ownerId }, reviewer: { id: s.alice } },
              state: { kind: 'confirmed', at: at(5) },
            },
          },
        ]);

        await s.cancel(first);
        expect(await sharing(old, s.alice)).toEqual([]);
        expect(await sharing(shared, s.alice)).toEqual([second.id]);
        expect((await s.repository.usedAttachmentIds([old, unused, shared, 'x'])).sort()).toEqual(
          [old, shared].sort(),
        );
        expect(await s.repository.usedAttachmentIds([])).toEqual([]);
      });
    });

    describe('無効の人のノートの引き継ぎ', () => {
      /** 公開してから引き継ぐまでに change をしたノートを、heir に引き継ぐ */
      const handOver = async (change: { body?: string }, heirEdits = false) => {
        const s = await setup();
        const { notes, noteId, ownerId } = s;
        const heir = await s.insertUser();
        const attachmentId = uuidV7Ids.newId();
        const before = await s.askOne(s.alice, {
          ...{ version: 90, body: '公開前の文', attachmentIds: [attachmentId] },
        });
        await notes.publish(noteId, () => ({
          kind: 'publish',
          publication: {
            revision: {
              ...{ id: uuidV7Ids.newId(), number: 1, authorId: ownerId, authorType: 'human' },
              ...{ tokenId: null, startedAt: at(0), endedAt: at(0), trigger: 'publish' },
              ...{ charsAdded: 1, charsRemoved: 0, agentRevision: null },
            },
            ...{ renderedHtml: '', excerpt: '', links: [], mentions: [], headings: [] },
            ...{ feedWorthy: false, share: { added: 1, removed: 0 }, access: null },
            ...{ clearOutdated: false, at: at(3), lastFeedAt: null, events: [] },
          },
        }));
        await notes.changeAccess(noteId, () => ({
          kind: 'write',
          change: {
            ...{ visibility: 'public', readerIds: [], coEditorIds: heirEdits ? [heir] : [] },
            ...{ at: at(3), trash: null, share: null, events: [] },
          },
        }));
        if (change.body !== undefined) await s.edit(change);
        const sent = await s.send(before);
        await s.disable(ownerId);
        const moved = await notes.transferNotes({
          ...{ fromId: ownerId, toId: heir, detail: String },
          audit: {
            ...{ actorId: null, action: 'user.notes_transferred', targetId: ownerId, at: at(4) },
          },
        });
        expect(moved).toBe(1);
        const [kept] = (await notes.listDrafts({ userId: ownerId, state: 'all', limit: 5 })).drafts;
        return { ...s, heir, before, sent, attachmentId, keptId: kept?.id ?? null };
      };

      it('公開していない変更があれば、依頼と原稿を、返ってきた案と一緒に、前の持ち主の下書きへ移す', async () => {
        const s = await handOver({ body: '公開していない文' });
        const { keptId } = s;
        if (keptId === null) throw new Error('前の持ち主に何も残っていない');
        const found = await s.repository.find(s.before.id);
        expect(found).toMatchObject({
          ...{
            note: { ownerId: s.ownerId },
            review: { noteId: keptId, owner: { disabled: true } },
          },
        });
        expect(ids(await s.repository.listForNote(keptId, s.ownerId, 10))).toEqual([s.before.id]);
        expect(await s.repository.listForNote(s.noteId, s.ownerId, 10)).toEqual([]);
        expect((await s.repository.findManuscript(s.before.manuscriptId))?.noteId).toBe(keptId);
        expect(ids(await s.repository.listSharing(s.attachmentId, s.alice))).toEqual([s.before.id]);
        expect(await s.suggestions.listOpen(s.noteId, null)).toEqual([]);
        expect(await s.suggestions.listOpen(keptId, null)).toEqual([{ ...s.sent, noteId: keptId }]);
      });

      it('公開していない変更がなければ、依頼はノートに残る。持ち主が変わったことが分かるように返し、返ってきた案は渡さない', async () => {
        const s = await handOver({});
        expect(await s.repository.find(s.before.id)).toMatchObject({
          ...{ note: { ownerId: s.heir }, review: { noteId: s.noteId, owner: { id: s.ownerId } } },
        });
        expect(await s.repository.listForNote(s.noteId, s.heir, 10)).toEqual([]);
        expect(await s.suggestions.listOpen(s.noteId, null)).toEqual([]);
      });

      it('引き継ぐ人がもとから共同編集者なら、返ってきた案はノートに残る', async () => {
        const s = await handOver({ body: '公開していない文' }, true);
        expect(await s.repository.find(s.before.id)).toMatchObject({
          ...{ note: { ownerId: s.heir }, review: { noteId: s.noteId } },
        });
        expect(await s.suggestions.listOpen(s.noteId, null)).toEqual([s.sent]);
      });
    });

    it('ノートの依頼と原稿をすべて消し、ほかのノートのものは残す', async () => {
      const s = await setup();
      const attachmentId = uuidV7Ids.newId();
      const gone = await s.askOne(s.alice, { attachmentIds: [attachmentId] });
      await s.cancel(await s.askOne(s.bob));
      const kept = await s.askOne(s.alice, { to: await s.newNote() });
      await s.repository.removeAll(s.noteId);
      await s.repository.removeAll('x');
      expect(await s.repository.find(gone.id)).toBeNull();
      expect(await s.repository.findManuscript(gone.manuscriptId)).toBeNull();
      expect(await s.repository.usedAttachmentIds([attachmentId])).toEqual([]);
      expect(ids(await s.repository.listReceived(s.alice, 10))).toEqual([kept.id]);
      expect(ids(await s.repository.listReceived(s.bob, 10))).toEqual([]);
    });
  });
}
