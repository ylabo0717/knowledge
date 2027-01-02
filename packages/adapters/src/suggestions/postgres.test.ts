import { type SessionViewer, type SuggestionContent, writeDraft } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresNoteRepository } from '../notes/postgres.js';
import { PostgresEventOutbox } from '../outbox/postgres.js';
import { describeSuggestionRepository } from './contract.js';
import { PostgresSuggestionRepository } from './postgres.js';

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

  const insertToken = async (name: string) => {
    const userId = uuidV7Ids.newId();
    const tokenId = uuidV7Ids.newId();
    await testDb.db.insert(schema.users).values({
      id: userId,
      email: `${userId}@example.com`,
      handle: userId,
      displayName: 'alice',
    });
    await testDb.db
      .insert(schema.apiTokens)
      .values({ id: tokenId, userId, name, tokenHash: tokenId, scopes: ['notes:suggest'] });
    return { userId, tokenId };
  };

  describeSuggestionRepository('postgres', async () => ({
    repository: new PostgresSuggestionRepository(testDb.db),
    notes: new PostgresNoteRepository(testDb.db),
    outbox: new PostgresEventOutbox(testDb.db),
    insertToken,
    disable: async (id) => {
      await testDb.db
        .update(schema.users)
        .set({ status: 'disabled', disabledAt: new Date('2027-01-01') })
        .where(eq(schema.users.id, id));
    },
  }));

  describe('同時の操作', () => {
    const at = new Date('2026-12-31T10:00:00.123+09:00');
    const content: SuggestionContent = {
      kind: 'text',
      target: { heading: null, paragraph: '誤字', start: 0 },
      original: '誤字',
      replacement: '正しい字',
    };

    /**
     * 開いている案のあるノートを作り、そのノートの行を押さえた間に、run の返した操作を並びの順に 1 つずつ待たせてから離す。
     * 行を待つ接続は並んだ順に進むので、操作も並びの順に済む
     */
    const race = async <T>(
      run: (as: {
        noteId: string;
        id: string;
        viewer: SessionViewer;
        tokenId: string;
        db: ReturnType<typeof createDb>['db'];
      }) => (() => Promise<T>)[],
    ) => {
      const { userId, tokenId } = await insertToken('レビュー');
      const noteId = uuidV7Ids.newId();
      const id = uuidV7Ids.newId();
      await testDb.db.insert(schema.notes).values({
        id: noteId,
        ownerId: userId,
        createdByType: 'human',
        lastEditedByType: 'human',
        title: '',
        body: '誤字',
        visibility: 'public',
      });
      const values = { noteId, tokenId, content, reason: '誤字', baseVersion: 0 };
      await testDb.db.insert(schema.noteSuggestions).values({ ...values, id });
      const concurrent = createDb(testDb.url);
      const viewer: SessionViewer = { kind: 'session', userId, role: 'member' };
      try {
        const operations = run({ noteId, id, viewer, tokenId, db: concurrent.db });
        const running: Promise<T>[] = [];
        await concurrent.db.transaction(async (tx) => {
          await tx
            .select({ id: schema.notes.id })
            .from(schema.notes)
            .where(eq(schema.notes.id, noteId))
            .for('update');
          for (const operation of operations) {
            running.push((await testDb.untilQueued(operation)).finished);
          }
        });
        const results = await Promise.all(running);
        const repository = new PostgresSuggestionRepository(testDb.db);
        return {
          results,
          suggestion: await repository.find(noteId, id),
          open: await repository.listOpen(noteId, null),
          draft: await new PostgresNoteRepository(testDb.db).findDraft(noteId),
        };
      } finally {
        await concurrent.close();
      }
    };

    it.each([
      {
        order: '反映が先',
        status: 'applied',
        saved: { version: 1, body: '正しい字' },
        answers: [{ kind: 'updated' }, { kind: 'already_closed' }],
      },
      {
        order: '取り下げが先',
        status: 'withdrawn',
        saved: { version: 0, body: '誤字' },
        answers: [{ status: 'withdrawn' }, { kind: 'conflict' }],
      },
    ])(
      '反映と取り下げが重なっても、閉じ方は 1 つで、入れたときだけ下書きが変わる（$order）',
      async ({ order, status, saved, answers }) => {
        const { results, suggestion, draft } = await race<unknown>(({ noteId, id, viewer, db }) => {
          const apply = () =>
            writeDraft(
              { notes: new PostgresNoteRepository(db), ids: uuidV7Ids, clock: { now: () => at } },
              viewer,
              noteId,
              0,
              () => ({ body: '正しい字', applies: id }),
            );
          const withdraw = () =>
            new PostgresSuggestionRepository(db).close<{ kind: string }>(noteId, id, (_note, s) =>
              s?.status === 'open'
                ? { outcome: 'withdrawn', reply: null, by: viewer.userId, at }
                : { kind: 'already_closed' },
            );
          return order === '反映が先' ? [apply, withdraw] : [withdraw, apply];
        });
        expect(results).toEqual(answers.map((answer) => expect.objectContaining(answer)));
        expect(suggestion?.status).toBe(status);
        expect(draft).toMatchObject(saved);
      },
    );

    it('同じ案の登録が重なったら、あとのほうは先に足した案を見て決める', async () => {
      const other: SuggestionContent = { ...content, replacement: '別の字' };
      const { results, open } = await race(({ noteId, tokenId, db }) =>
        [1, 2].map(
          () => () =>
            new PostgresSuggestionRepository(db).create<{ kind: string }>(
              noteId,
              other,
              (_, { same }) =>
                same.length > 0
                  ? { kind: 'exists' }
                  : {
                      id: uuidV7Ids.newId(),
                      sender: { kind: 'token', tokenId, baseVersion: 0 },
                      reason: '',
                      category: null,
                      priority: null,
                      evidence: null,
                      createdAt: at,
                    },
            ),
        ),
      );
      expect(results).toEqual([expect.objectContaining({ status: 'open' }), { kind: 'exists' }]);
      expect(open).toHaveLength(2);
    });
  });
});
