import type { NewPeerReviews, PeerReview, PeerReviewState } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresNoteRepository } from '../notes/postgres.js';
import { PostgresEventOutbox } from '../outbox/postgres.js';
import { PostgresSuggestionRepository } from '../suggestions/postgres.js';
import { describePeerReviewRepository } from './contract.js';
import { PostgresPeerReviewRepository } from './postgres.js';

/** TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;
  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });
  afterAll(async () => {
    await testDb?.drop();
  });

  const at = new Date('2027-01-01T10:00:00.123+09:00');

  const insertUser = async () => {
    const id = uuidV7Ids.newId();
    await testDb.db
      .insert(schema.users)
      .values({ id, email: `${id}@example.com`, handle: id, displayName: 'alice' });
    return id;
  };

  describePeerReviewRepository('postgres', async () => ({
    repository: new PostgresPeerReviewRepository(testDb.db),
    suggestions: new PostgresSuggestionRepository(testDb.db),
    notes: new PostgresNoteRepository(testDb.db),
    outbox: new PostgresEventOutbox(testDb.db),
    insertUser,
    disable: async (id) => {
      await testDb.db
        .update(schema.users)
        .set({ status: 'disabled', disabledAt: at })
        .where(eq(schema.users.id, id));
    },
    insertToken: async (userId) => {
      const id = uuidV7Ids.newId();
      await testDb.db
        .insert(schema.apiTokens)
        .values({ id, userId, name: 'AI', tokenHash: id, scopes: ['notes:suggest'] });
      return id;
    },
  }));

  describe('同時の操作', () => {
    type Repository = PostgresPeerReviewRepository;
    const setup = async () => {
      const [ownerId, reviewerId] = [await insertUser(), await insertUser()];
      const noteId = uuidV7Ids.newId();
      await testDb.db.insert(schema.notes).values({
        id: noteId,
        ownerId,
        createdByType: 'human',
        lastEditedByType: 'human',
        title: '題',
        body: '本文',
        visibility: 'private',
      });
      /** 取り消していない依頼がなければ頼む（中核の requestPeerReviews と同じ決め方） */
      const ask = (repository: Repository) =>
        repository.create<{ kind: string }>(
          noteId,
          (_, active): NewPeerReviews | { kind: string } => {
            if (active.length > 0) return { kind: 'known' };
            return {
              manuscript: {
                ...{ id: uuidV7Ids.newId(), version: 0, title: '題', body: '本文', html: '' },
                ...{ createdAt: at, attachmentIds: [] },
              },
              ...{ ownerId, message: null },
              reviewers: [{ id: uuidV7Ids.newId(), userId: reviewerId }],
            };
          },
        );
      return { ownerId, reviewerId, noteId, ask };
    };

    /** ノートの行を押さえた間に、操作を並びの順に 1 つずつ待たせてから離す。待つ接続は並んだ順に進む */
    const race = async (noteId: string, operations: ((of: Repository) => Promise<unknown>)[]) => {
      const concurrent = createDb(testDb.url);
      try {
        const repository = new PostgresPeerReviewRepository(concurrent.db);
        const running: Promise<unknown>[] = [];
        await concurrent.db.transaction(async (tx) => {
          await tx.select().from(schema.notes).where(eq(schema.notes.id, noteId)).for('update');
          for (const operation of operations) {
            running.push((await testDb.untilQueued(() => operation(repository))).finished);
          }
        });
        await Promise.all(running);
      } finally {
        await concurrent.close();
      }
      const repository = new PostgresPeerReviewRepository(testDb.db);
      const suggestions = new PostgresSuggestionRepository(testDb.db);
      return {
        states: async (ownerId: string) =>
          (await repository.listForNote(noteId, ownerId, 10)).map(
            ({ review }) => review.state.kind,
          ),
        added: await suggestions.countOpenTexts(noteId, null),
      };
    };

    it('同じ人に頼むのが重なっても、依頼は 1 つ', async () => {
      const { noteId, ownerId, ask } = await setup();
      const { states } = await race(noteId, [ask, ask]);
      expect(await states(ownerId)).toEqual(['requested']);
    });

    const CANCELED = { kind: 'canceled', at, confirmedAt: null } as const;
    const asked = async (ask: (of: Repository) => ReturnType<Repository['create']>) => {
      const result = await ask(new PostgresPeerReviewRepository(testDb.db));
      const [review] = 'added' in result ? result.added : [];
      if (review === undefined) throw new Error('確認を頼めない');
      return review;
    };
    /** 取り消していなければ、state に変える */
    const settle =
      ({ noteId, id }: PeerReview, state: PeerReviewState) =>
      (repository: Repository) =>
        repository.settle<{ kind: string }>(noteId, id, (_, review) =>
          review?.state.kind === 'canceled' ? { kind: 'canceled' } : { state },
        );
    const comment =
      ({ noteId, id: reviewId }: PeerReview) =>
      (repository: Repository) =>
        repository.suggest<{ kind: string }>(
          ...([noteId, reviewId, { kind: 'remark', original: null, replacement: null }] as const),
          ({ review, same }) => {
            if (review?.state.kind === 'canceled') return { kind: 'canceled' };
            if (same.length > 0) return { kind: 'known' };
            return {
              ...{ id: uuidV7Ids.newId(), createdAt: at, reason: '理由' },
              ...{ category: null, priority: null, evidence: null },
              sender: { kind: 'peer', reviewId, baseVersion: 0, tokenId: null },
            };
          },
        );

    it.each([
      { order: '取り消しが先', states: ['canceled'], added: 0 },
      { order: '案が先', states: ['canceled'], added: 1 },
    ])('取り消しと案が重なっても、取り消したあとには足さない（$order）', async (expected) => {
      const { noteId, ownerId, ask } = await setup();
      const review = await asked(ask);
      const both = [settle(review, CANCELED), comment(review)];
      const { states, added } = await race(
        noteId,
        expected.order === '取り消しが先' ? both : both.toReversed(),
      );
      expect(await states(ownerId)).toEqual(expected.states);
      expect(added).toBe(expected.added);
    });

    it('取り消しが先なら、重なった確認は残らない', async () => {
      const { noteId, ownerId, ask } = await setup();
      const review = await asked(ask);
      const { states } = await race(noteId, [
        settle(review, CANCELED),
        settle(review, { kind: 'confirmed', at }),
      ]);
      expect(await states(ownerId)).toEqual(['canceled']);
    });

    it('案の送り直しが重なっても、1 回だけ増える', async () => {
      const { noteId, ask } = await setup();
      const review = await asked(ask);
      const { added } = await race(noteId, [comment(review), comment(review)]);
      expect(added).toBe(1);
    });
  });

  it('同じ原稿への、取り消していない同じ人の依頼を 2 つ残す書き込みは、DB が断る', async () => {
    const [ownerId, reviewerId] = [await insertUser(), await insertUser()];
    const manuscript = { id: uuidV7Ids.newId(), noteId: uuidV7Ids.newId(), version: 0 };
    await testDb.db
      .insert(schema.peerReviewManuscripts)
      .values({ ...manuscript, title: '', body: '', html: '' });
    const insert = (canceledAt: Date | null) =>
      testDb.db.insert(schema.peerReviews).values({
        ...{ id: uuidV7Ids.newId(), manuscriptId: manuscript.id, ownerId, reviewerId, canceledAt },
      });
    await insert(null);
    await insert(at);
    await expect(insert(null)).rejects.toMatchObject({
      cause: { constraint_name: 'peer_reviews_active' },
    });
  });
});
