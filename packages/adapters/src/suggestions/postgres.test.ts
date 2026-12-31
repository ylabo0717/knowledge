import { type SessionViewer, type SuggestionContent, writeDraft } from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresNoteRepository } from '../notes/postgres.js';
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
    insertToken,
  }));

  describe('同時の操作', () => {
    const at = new Date('2026-12-31T10:00:00.123+09:00');
    const content: SuggestionContent = {
      kind: 'text',
      target: { heading: null, paragraph: '誤字', start: 0 },
      original: '誤字',
      replacement: '正しい字',
    };

    /** 開いている案のあるノートを作り、そのノートの行を押さえた間に run の 2 つを始め、どちらも待ってから離す */
    const race = async <T>(
      run: (as: {
        noteId: string;
        id: string;
        viewer: SessionViewer;
        tokenId: string;
        db: ReturnType<typeof createDb>['db'];
      }) => Promise<T>[],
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
        let running: Promise<T[]> | undefined;
        await concurrent.db.transaction(async (tx) => {
          await tx
            .select({ id: schema.notes.id })
            .from(schema.notes)
            .where(eq(schema.notes.id, noteId))
            .for('update');
          running = Promise.all(run({ noteId, id, viewer, tokenId, db: concurrent.db }));
          await testDb.untilWaiting(2);
        });
        const results = (await running) ?? [];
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
      ['反映が先', 0],
      ['取り下げが先', 1],
    ])(
      '反映と取り下げが重なっても、閉じ方は 1 つで、入れたときだけ下書きが変わる（%s）',
      async (_, first) => {
        const { suggestion, draft } = await race(({ noteId, id, viewer, db }) => {
          const operations = [
            () =>
              writeDraft(
                { notes: new PostgresNoteRepository(db), ids: uuidV7Ids, clock: { now: () => at } },
                viewer,
                noteId,
                0,
                () => ({ body: '正しい字', applies: id }),
              ),
            () =>
              new PostgresSuggestionRepository(db).close<{ kind: string }>(
                noteId,
                id,
                (_note, s) =>
                  s?.status === 'open'
                    ? { outcome: 'withdrawn', by: viewer.userId, at }
                    : { kind: 'already_closed' },
              ),
          ];
          return (first === 0 ? operations : operations.toReversed()).map(
            (run): Promise<unknown> => run(),
          );
        });
        const applied = suggestion?.status === 'applied';
        expect(suggestion?.status).toBe(applied ? 'applied' : 'withdrawn');
        expect(draft).toMatchObject(
          applied ? { version: 1, body: '正しい字' } : { version: 0, body: '誤字' },
        );
      },
    );

    it('同じ案の登録が重なったら、あとのほうは先に足した案を見て決める', async () => {
      const other: SuggestionContent = { ...content, replacement: '別の字' };
      const { results, open } = await race(({ noteId, tokenId, db }) =>
        [1, 2].map(() =>
          new PostgresSuggestionRepository(db).create<{ kind: string }>(
            noteId,
            other,
            (_, others) =>
              others.some((s) => s.content.replacement === '別の字')
                ? { kind: 'exists' }
                : {
                    id: uuidV7Ids.newId(),
                    tokenId,
                    reason: '',
                    category: null,
                    priority: null,
                    evidence: null,
                    baseVersion: 0,
                    createdAt: at,
                  },
          ),
        ),
      );
      expect(results.filter((result) => 'kind' in result)).toHaveLength(1);
      expect(open).toHaveLength(2);
    });
  });
});
