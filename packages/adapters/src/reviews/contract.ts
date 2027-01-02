import {
  createNote,
  type EventOutbox,
  type LockedReview,
  type NewReview,
  type NewSuggestion,
  type NoteForSuggestion,
  type NoteRepository,
  type Review,
  type ReviewFinish,
  type ReviewRepository,
  type SessionViewer,
  type SuggestionContent,
  type SuggestionRepository,
  updateNote,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';

/** 共通テストに渡すもの */
export interface ReviewRepositoryFixture {
  repository: ReviewRepository;
  suggestions: SuggestionRepository;
  notes: NoteRepository;
  /** suggestions が記録したイベントを配る */
  outbox: Pick<EventOutbox, 'deliver'>;
  /** 有効な人を書き、その ID を返す */
  insertUser(): Promise<string>;
  disable(userId: string): Promise<void>;
}

const at = (minute: number) => new Date(Date.UTC(2027, 0, 1, 1, minute, 0, 123));
const BODY = 'これをを使う🍣';

/** 編集画面から頼んだレビューの保存の接続口に共通のテスト。create はテストごとに呼ぶ */
export function describeReviewRepository(
  name: string,
  create: () => Promise<ReviewRepositoryFixture>,
) {
  describe(`ReviewRepository: ${name}`, () => {
    const setup = async () => {
      const fixture = await create();
      const { repository, notes, insertUser } = fixture;
      const requesterId = await insertUser();
      const viewer: SessionViewer = { kind: 'session', userId: requesterId, role: 'member' };
      const newNote = async () => {
        const created = await createNote(
          { notes, ids: uuidV7Ids, clock: { now: () => at(0) } },
          viewer,
          { title: '題', tags: [], emoji: null, body: BODY, visibility: 'public' },
          null,
        );
        if (created.kind !== 'created') throw new Error('ノートを作れない');
        return created.draft.id;
      };
      const noteId = await newNote();
      const review = (over: Partial<NewReview> = {}): NewReview => ({
        id: uuidV7Ids.newId(),
        requesterId,
        agent: 'claude_code',
        focus: ['typo', 'accuracy'],
        instruction: '敬体に\nそろえる🍣',
        baseVersion: 0,
        scope: { start: 2, end: 4 },
        createdAt: at(1),
        expiresAt: at(16),
        body: BODY,
        ...over,
      });
      const start = async (over: Partial<NewReview> & { noteId?: string } = {}) => {
        const { noteId: to = noteId, ...rest } = over;
        const started = await repository.start<{ kind: string }>(to, () => review(rest));
        if ('kind' in started) throw new Error('レビューを頼めない');
        return started;
      };
      const done = (
        suggested = 0,
        suggestions: ReviewFinish['suggestions'] = [],
      ): ReviewFinish => ({
        state: { kind: 'done', at: at(5), suggested, refused: 1 },
        suggestions,
      });
      return { ...fixture, requesterId, noteId, newNote, review, start, done };
    };
    const stop = () => ({ kind: 'stop' as const });

    it('ノートを渡して決めさせ、頼んだ中身と秘密の値を返す。値で探すと、本文の写しも返す', async () => {
      const { repository, requesterId, noteId, review } = await setup();
      const asked = review();
      let seen: NoteForSuggestion | null = null;
      const started = await repository.start<{ kind: string }>(noteId, (note) => {
        seen = note;
        return asked;
      });
      expect(seen).toMatchObject({ ownerId: requesterId, coEditors: [], version: 0 });
      if ('kind' in started) throw new Error('レビューを頼めない');
      const { body, ...rest } = asked;
      const saved: Review = { ...rest, noteId, state: { kind: 'running' } };
      expect(started).toEqual({ review: saved, secret: expect.stringMatching(/^\S{40,}$/) });
      expect(await repository.findLatest(noteId, requesterId)).toEqual(saved);
      expect(await repository.findBySecret(started.secret)).toEqual({
        review: saved,
        body,
        requesterDisabled: false,
      });
      expect(await repository.findBySecret('知らない値')).toBeNull();
    });

    describe('無効の人のノートの引き継ぎ', () => {
      const handOver = async () => {
        const fixture = await setup();
        const { suggestions, notes, requesterId: ownerId, noteId, insertUser, disable } = fixture;
        const [heir, coEditor, reader] = [
          await insertUser(),
          await insertUser(),
          await insertUser(),
        ];
        const suggest = async (original: string, sender: NewSuggestion['sender']) => {
          const id = uuidV7Ids.newId();
          const about = { reason: '理由', category: null, priority: null, evidence: null };
          const content = { kind: 'remark', original, replacement: null } as const;
          await suggestions.create(noteId, content, () => ({
            ...{ ...about, id, sender, createdAt: at(2) },
          }));
          return id;
        };
        const byReviewOf = (userId: string) =>
          ({ kind: 'review', userId, agent: 'claude_code', baseVersion: 0 }) as const;
        const read = await suggest('公開中の文', { kind: 'reader', userId: reader, revision: 1 });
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
            ...{ visibility: 'public', readerIds: [], coEditorIds: [coEditor], at: at(3) },
            ...{ trash: null, share: null, events: [] },
          },
        }));
        const transfer = async () => {
          await disable(ownerId);
          const moved = await notes.transferNotes({
            ...{ fromId: ownerId, toId: heir, detail: String },
            audit: {
              ...{ actorId: null, action: 'user.notes_transferred', targetId: ownerId, at: at(4) },
            },
          });
          expect(moved).toBe(1);
          return (await notes.listDrafts({ userId: ownerId, state: 'all', limit: 5 })).drafts;
        };
        const openIn = async (id: string) =>
          (await suggestions.listOpen(id, null)).map((suggestion) => suggestion.id).sort();
        return { ...fixture, ownerId, coEditor, suggest, byReviewOf, read, transfer, openIn };
      };

      it('公開していない変更があれば、下書きへの指摘とレビューを、下書きと一緒に移す。移る前に届いた結果は、引き継いだ人のノートに足さない', async () => {
        const s = await handOver();
        const { review, secret } = await s.start({ requesterId: s.coEditor });
        const remark = await s.suggest('下書きの文', s.byReviewOf(s.ownerId));
        const viewer: SessionViewer = { kind: 'session', userId: s.ownerId, role: 'member' };
        const deps = { notes: s.notes, ids: uuidV7Ids, clock: { now: () => at(3) } };
        const version = (await s.notes.findDraft(s.noteId))?.version ?? -1;
        const edited = await updateNote(deps, viewer, s.noteId, version, { body: '下書きの文' });
        expect(edited.kind).toBe('updated');

        const [kept] = await s.transfer();
        if (!kept) throw new Error('前の持ち主に何も残っていない');
        expect(await s.openIn(s.noteId)).toEqual([s.read]);
        expect(await s.openIn(kept.id)).toEqual([remark]);
        const moved = { ...review, noteId: kept.id };
        expect((await s.repository.findBySecret(secret))?.review).toEqual(moved);
        const seen: unknown[] = [];
        for (const noteId of [s.noteId, kept.id]) {
          await s.repository.finish({ id: review.id, noteId }, [], (locked) => {
            seen.push(locked.review);
            return stop();
          });
        }
        expect(seen).toEqual([null, moved]);
      });

      it('下書きが公開中の版と同じなら、いまの本文に向けた共同編集者の指摘とレビューだけを残し、ほかは渡さない', async () => {
        const s = await handOver();
        const current = await s.start({ requesterId: s.coEditor });
        const old = await s.start({ body: '前に書いていた文' });
        const remark = await s.suggest('これをを', s.byReviewOf(s.coEditor));
        await s.suggest('前に書いていた文', s.byReviewOf(s.coEditor));
        await s.suggest('使う', s.byReviewOf(s.ownerId));

        expect(await s.transfer()).toEqual([]);
        expect(await s.openIn(s.noteId)).toEqual([s.read, remark].sort());
        expect((await s.repository.findBySecret(current.secret))?.review).toEqual(current.review);
        expect(await s.repository.findBySecret(old.secret)).toBeNull();
      });
    });

    it('全文を頼むときと、指示と観点がないときも、そのまま返す', async () => {
      const { start } = await setup();
      const { review } = await start({ scope: null, instruction: null, focus: [] });
      expect(review).toMatchObject({ scope: null, instruction: null, focus: [] });
    });

    it('断れば何も書かない。ないノートか、ID の形が正しくないノートなら、null を渡して決めさせる', async () => {
      const { repository, noteId, requesterId } = await setup();
      const seen: unknown[] = [];
      for (const id of [noteId, uuidV7Ids.newId(), 'x']) {
        const answer = await repository.start(id, (note) => {
          seen.push(note === null);
          return stop();
        });
        expect(answer).toEqual({ kind: 'stop' });
        expect(await repository.findLatest(id, requesterId)).toBeNull();
      }
      expect(seen).toEqual([false, true, true]);
    });

    it('頼み直すと、同じ人がこのノートで頼んで動いているものだけを取り消し、本文の写しを消す', async () => {
      const { repository, requesterId, noteId, newNote, insertUser, start, done } = await setup();
      const finished = await start();
      await repository.finish(finished.review, [], () => done());
      const first = await start({ createdAt: at(2) });
      const elsewhere = await start({ noteId: await newNote() });
      const others = await start({ requesterId: await insertUser() });
      const second = await start({ createdAt: at(3) });
      const now = async ({ secret }: { secret: string }) => {
        const found = await repository.findBySecret(secret);
        return { state: found?.review.state, copied: found?.body !== null };
      };
      expect(await now(finished)).toEqual({ state: done().state, copied: false });
      expect(await now(first)).toEqual({ state: { kind: 'canceled', at: at(3) }, copied: false });
      for (const review of [elsewhere, others, second]) {
        expect(await now(review)).toEqual({ state: { kind: 'running' }, copied: true });
      }
      expect((await repository.findLatest(noteId, requesterId))?.id).toBe(second.review.id);
    });

    it('取り消すのは、本人の、動いていて期限の切れていない依頼だけ。取り消せなければ、いまの依頼を返す', async () => {
      const { repository, requesterId, noteId, newNote, insertUser, start, done } = await setup();
      const { review, secret } = await start();
      const cancel = (by: string, id: string, minute: number, note = noteId) =>
        repository.cancel(note, by, id, at(minute));
      expect(await cancel(await insertUser(), review.id, 2)).toBeNull();
      expect(await cancel(requesterId, review.id, 2, await newNote())).toBeNull();
      for (const id of [uuidV7Ids.newId(), 'x']) {
        expect(await cancel(requesterId, id, 2)).toBeNull();
      }
      expect(await cancel(requesterId, review.id, 2, 'x')).toBeNull();
      // 期限ちょうどから、取り消せない
      expect(await cancel(requesterId, review.id, 16)).toEqual(review);

      const canceled = { ...review, state: { kind: 'canceled', at: at(15) } };
      expect(await cancel(requesterId, review.id.toUpperCase(), 15)).toEqual(canceled);
      expect(await repository.findBySecret(secret)).toMatchObject({ review: canceled, body: null });
      // もう一度取り消しても、先の時刻のまま
      expect(await cancel(requesterId, review.id, 15)).toEqual(canceled);

      const other = await start({ createdAt: at(2) });
      const finished = await repository.finish(other.review, [], () => done());
      expect(await cancel(requesterId, other.review.id, 6)).toEqual(finished);
    });

    it('頼んだ人が無効になったら、それが分かるように返す', async () => {
      const { repository, requesterId, disable, start } = await setup();
      const { secret } = await start();
      await disable(requesterId);
      expect(await repository.findBySecret(secret)).toMatchObject({ requesterDisabled: true });
    });

    it('終えるときは、いまのノート・依頼・中身が同じ案・開いている案を渡し、案を足して依頼を終え、イベントを記録する', async () => {
      const { repository, suggestions, outbox, requesterId, noteId, start, done } = await setup();
      const { review, secret } = await start();
      const text: SuggestionContent = {
        kind: 'text',
        target: { heading: null, paragraph: BODY, start: 2 },
        original: 'をを',
        replacement: 'を',
      };
      const remark: SuggestionContent = { kind: 'remark', original: null, replacement: null };
      const sender = {
        kind: 'review',
        userId: requesterId,
        agent: 'claude_code',
        baseVersion: 0,
      } as const;
      const about = { reason: '理由', category: null, priority: null, evidence: null, sender };
      const suggestion = (content: SuggestionContent) => ({
        ...{ ...about, content },
        ...{ id: uuidV7Ids.newId(), createdAt: at(5) },
      });
      const existing = suggestion(remark);
      await suggestions.create<{ kind: string }>(noteId, remark, () => existing);

      const refused: LockedReview[] = [];
      const refuse = (locked: LockedReview) => {
        refused.push(locked);
        return stop();
      };
      expect(await repository.finish(review, [text, remark], refuse)).toEqual({ kind: 'stop' });
      const open = await suggestions.listOpen(noteId, null);
      expect(open.map(({ id }) => id)).toEqual([existing.id]);
      expect(refused).toEqual([
        {
          note: expect.objectContaining({ ownerId: requesterId, version: 0 }),
          review,
          same: [[], open],
          open,
        },
      ]);
      // 断れば、依頼も変えない
      expect(await repository.findBySecret(secret)).toMatchObject({ review, body: BODY });

      const added = [suggestion(text), suggestion({ ...remark, original: 'これ' })];
      const result = done(2, added);
      const finished = await repository.finish(review, [text], () => result);
      expect(finished).toEqual({ ...review, state: result.state });
      expect(await repository.findBySecret(secret)).toEqual({
        review: finished,
        body: null,
        requesterDisabled: false,
      });
      for (const { sender, ...row } of added) {
        expect(await suggestions.find(noteId, row.id)).toMatchObject({
          ...row,
          origin: sender,
          status: 'open',
        });
      }
      const changed: string[] = [];
      await outbox.deliver(1000, new Date(), async (event) => {
        if (event.type === 'suggestion.changed' && event.noteId === noteId) {
          changed.push(event.suggestionId);
        }
      });
      expect(changed).toEqual([existing, ...added].map(({ id }) => id));
    });

    it('失敗で終えると、種類と時刻を残す', async () => {
      const { repository, requesterId, noteId, start } = await setup();
      const { review } = await start();
      const state = { kind: 'failed', at: at(5), failure: 'usage_limit' } as const;
      const finished = await repository.finish(review, [], () => ({ state, suggestions: [] }));
      expect(finished).toEqual({ ...review, state });
      expect(await repository.findLatest(noteId, requesterId)).toEqual(finished);
    });

    it('消えた依頼を終えようとすると、null を渡して決めさせる', async () => {
      const { repository, noteId, start } = await setup();
      const { review } = await start();
      await repository.removeAll(noteId);
      let seen: Review | null | undefined;
      await repository.finish(review, [], (locked) => {
        seen = locked.review;
        return stop();
      });
      expect(seen).toBeNull();
    });

    it('期限の前に届いた結果を登録している間に、期限が切れて掃除が来ても、結果を残す', async () => {
      const { repository, requesterId, noteId, start, done } = await setup();
      const { review } = await start();
      await repository.deleteExpired(at(16));
      const finished = await repository.finish(review, [], () => done());
      expect(finished).toMatchObject({ id: review.id, state: { kind: 'done' } });
      await repository.deleteExpired(at(1000));
      expect(await repository.findLatest(noteId, requesterId)).toEqual(finished);
    });

    it('動いたまま期限の切れた依頼を、本文の写しごと消し、数を返す。同じ人がそのノートで前に頼んだものも消し、いちばん新しい依頼に見せない', async () => {
      const { repository, requesterId, noteId, newNote, insertUser, start, done } = await setup();
      // ほかのテストの残りを数えない
      await repository.deleteExpired(at(1000));
      const finished = await start();
      await repository.finish(finished.review, [], () => done());
      const other = await newNote();
      const before = await start({ noteId: other });
      await repository.finish(before.review, [], () => done());
      const expired = await start({ noteId: other });
      const running = await start({ requesterId: await insertUser(), expiresAt: at(17) });
      // 期限は 16 分。そこから 1 時間は残す
      expect(await repository.deleteExpired(at(75))).toBe(0);
      expect(await repository.deleteExpired(at(76))).toBe(1);
      expect(await repository.findBySecret(expired.secret)).toBeNull();
      expect(await repository.findBySecret(running.secret)).not.toBeNull();
      expect(await repository.findLatest(other, requesterId)).toBeNull();
      expect(await repository.findLatest(noteId, requesterId)).toMatchObject({
        id: finished.review.id,
      });
    });

    it('ノートの依頼をすべて消す。ほかのノートの依頼は残す', async () => {
      const { repository, noteId, newNote, insertUser, start } = await setup();
      const own = await start();
      const others = await start({ requesterId: await insertUser() });
      const elsewhere = await start({ noteId: await newNote() });
      await repository.removeAll(noteId);
      await repository.removeAll('x');
      for (const { secret } of [own, others]) {
        expect(await repository.findBySecret(secret)).toBeNull();
      }
      expect(await repository.findBySecret(elsewhere.secret)).not.toBeNull();
    });
  });
}
