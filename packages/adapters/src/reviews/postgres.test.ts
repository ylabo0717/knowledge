import type { ReviewFinish, ReviewState } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresNoteRepository } from '../notes/postgres.js';
import { PostgresEventOutbox } from '../outbox/postgres.js';
import { PostgresSuggestionRepository } from '../suggestions/postgres.js';
import { describeReviewRepository } from './contract.js';
import { PostgresReviewRepository } from './postgres.js';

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
  const later = new Date('2027-01-01T10:15:00.123+09:00');

  const insertUser = async () => {
    const id = uuidV7Ids.newId();
    await testDb.db
      .insert(schema.users)
      .values({ id, email: `${id}@example.com`, handle: id, displayName: 'alice' });
    return id;
  };

  describeReviewRepository('postgres', async () => ({
    repository: new PostgresReviewRepository(testDb.db),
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
  }));

  /** 頼んであるノート */
  const setup = async () => {
    const requesterId = await insertUser();
    const noteId = uuidV7Ids.newId();
    await testDb.db.insert(schema.notes).values({
      id: noteId,
      ownerId: requesterId,
      createdByType: 'human',
      lastEditedByType: 'human',
      title: '',
      body: '本文',
      visibility: 'public',
    });
    const ask = (repository = new PostgresReviewRepository(testDb.db)) =>
      repository.start<{ kind: string }>(noteId, () => ({
        ...{ id: uuidV7Ids.newId(), requesterId, agent: 'codex', focus: [], instruction: null },
        ...{ baseVersion: 0, scope: null, createdAt: at, expiresAt: later, body: '本文' },
      }));
    const asked = await ask();
    if ('kind' in asked) throw new Error('レビューを頼めない');
    return { requesterId, noteId, review: asked.review, ask };
  };

  describe('同時の操作', () => {
    /** 依頼がまだ動いていれば案を 1 件足して終え、もう動いていなければ何も書かない */
    const finish = (
      repository: PostgresReviewRepository,
      { id, noteId, requesterId }: { id: string; noteId: string; requesterId: string },
    ) =>
      repository.finish<{ kind: string }>(
        { id, noteId },
        [],
        ({ review }): ReviewFinish | { kind: string } => {
          if (review?.state.kind !== 'running') return { kind: review?.state.kind ?? 'none' };
          return {
            state: { kind: 'done', at, suggested: 1, refused: 0 },
            suggestions: [
              {
                ...{ id: uuidV7Ids.newId(), createdAt: at, reason: '理由' },
                ...{ category: null, priority: null, evidence: null },
                content: { kind: 'remark', original: null, replacement: null },
                sender: { kind: 'review', userId: requesterId, agent: 'codex', baseVersion: 0 },
              },
            ],
          };
        },
      );

    /** ノートか依頼の行を押さえた間に、操作を並びの順に 1 つずつ待たせてから離す。待つ接続は並んだ順に進む */
    const race = async (
      hold: 'ノート' | '依頼',
      run: (
        repository: PostgresReviewRepository,
        world: Awaited<ReturnType<typeof setup>>,
      ) => (() => Promise<unknown>)[],
    ) => {
      const world = await setup();
      const { noteId, requesterId, review } = world;
      const concurrent = createDb(testDb.url);
      try {
        const operations = run(new PostgresReviewRepository(concurrent.db), world);
        const running: Promise<unknown>[] = [];
        await concurrent.db.transaction(async (tx) => {
          if (hold === 'ノート') {
            await tx.select().from(schema.notes).where(eq(schema.notes.id, noteId)).for('update');
          } else {
            const { noteReviews } = schema;
            await tx.select().from(noteReviews).where(eq(noteReviews.id, review.id)).for('update');
          }
          for (const operation of operations) {
            running.push((await testDb.untilQueued(operation)).finished);
          }
        });
        await Promise.all(running);
        const reviews = await testDb.db
          .select({ state: schema.noteReviews.state, body: schema.noteReviews.body })
          .from(schema.noteReviews)
          .where(eq(schema.noteReviews.noteId, noteId))
          .orderBy(schema.noteReviews.id);
        const suggestions = new PostgresSuggestionRepository(testDb.db);
        return {
          reviews,
          added: await suggestions.countOpenTexts(noteId, {
            ...{ kind: 'review', userId: requesterId, agent: 'codex' },
          }),
        };
      } finally {
        await concurrent.close();
      }
    };
    const only = (state: ReviewState['kind']) => [{ state, body: null }];

    it.each([
      { order: '結果が先', reviews: only('done'), added: 1 },
      { order: '取り消しが先', reviews: only('canceled'), added: 0 },
    ])('結果と取り消しが重なっても、片方だけが決まる（$order）', async ({ order, ...saved }) => {
      const result = await race('依頼', (repository, { noteId, requesterId, review }) => {
        const deliver = () => finish(repository, { id: review.id, noteId, requesterId });
        const cancel = () => repository.cancel(noteId, requesterId, review.id, at);
        return order === '結果が先' ? [deliver, cancel] : [cancel, deliver];
      });
      expect(result).toEqual(saved);
    });

    it('結果の送り直しが重なっても、案は 1 回だけ増える', async () => {
      const result = await race('ノート', (repository, { noteId, requesterId, review }) => {
        const deliver = () => finish(repository, { id: review.id, noteId, requesterId });
        return [deliver, deliver];
      });
      expect(result).toEqual({ reviews: only('done'), added: 1 });
    });

    it.each([
      { order: '結果が先', first: 'done', added: 1 },
      { order: '頼み直しが先', first: 'canceled', added: 0 },
    ])(
      '結果と頼み直しが重なっても、前の依頼の終わり方は 1 つで、動くのは新しいほうだけ（$order）',
      async ({ order, first, added }) => {
        const result = await race('ノート', (repository, { noteId, requesterId, review, ask }) => {
          const deliver = () => finish(repository, { id: review.id, noteId, requesterId });
          const again = () => ask(repository);
          return order === '結果が先' ? [deliver, again] : [again, deliver];
        });
        expect(result).toEqual({
          reviews: [
            { state: first, body: null },
            { state: 'running', body: '本文' },
          ],
          added,
        });
      },
    );

    it('頼むのが重なっても、動くのは 1 つだけ', async () => {
      const result = await race('ノート', (repository, { ask }) => {
        const again = () => ask(repository);
        return [again, again];
      });
      expect(result.reviews.map(({ state }) => state)).toEqual(['canceled', 'canceled', 'running']);
    });
  });

  it('終わった依頼に本文の写しを残す更新は、DB が断る', async () => {
    const { review } = await setup();
    const update = testDb.db
      .update(schema.noteReviews)
      .set({ state: 'canceled', endedAt: at })
      .where(eq(schema.noteReviews.id, review.id));
    await expect(update).rejects.toMatchObject({
      cause: { constraint_name: 'note_reviews_body' },
    });
  });
});
