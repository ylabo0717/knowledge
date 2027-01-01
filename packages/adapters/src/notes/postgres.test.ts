import {
  addCoEditor,
  closeIdleSessions,
  type DomainEvent,
  defaultRevisionSettings,
  getDraft,
  getNote,
  type NewRevision,
  type NoteCreation,
  type NoteCreationResult,
  type NoteForUpdate,
  type NoteOwner,
  type NotePublication,
  type NoteUpdate,
  newAttachmentWriters,
  publishNote,
  restoreNote,
  restoreRevision,
  takeOverEditing,
  trashNote,
  trashScope,
  updateNote,
} from '@knowledge/core';
import { createDb, type Db, schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresAttachmentRepository } from '../attachments/postgres.js';
import { PostgresBookRepository } from '../books/postgres.js';
import { PostgresCommentRepository } from '../comments/postgres.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresUsageStatsRepository } from '../usage/stats-postgres.js';
import { PostgresUserRepository } from '../users/postgres.js';
import { describeNoteRepository, purgeWays } from './contract.js';
import { PostgresNoteRepository } from './postgres.js';

/**
 * TEST_DATABASE_URL（作成・削除の権限がある接続先）があるときだけ、使い捨ての DB で確かめる。
 */
const baseUrl = process.env.TEST_DATABASE_URL;

describe.skipIf(!baseUrl)('PostgreSQL', () => {
  let testDb: TestDatabase;

  beforeAll(async () => {
    testDb = await createTestDatabase(baseUrl ?? '');
  });

  afterAll(async () => {
    await testDb?.drop();
  });

  /** ノートの持ち主とそのトークンを作る（notes と note_revisions の外部キーのため） */
  async function insertOwner(
    status: 'active' | 'disabled' = 'active',
    displayName = 'テスト 太郎',
  ) {
    const id = uuidV7Ids.newId();
    const handle = `user-${id}`;
    await testDb.db.insert(schema.users).values({
      id,
      email: `${handle}@example.com`,
      handle,
      displayName,
      status,
    });
    const tokenId = uuidV7Ids.newId();
    await testDb.db.insert(schema.apiTokens).values({
      id: tokenId,
      userId: id,
      name: 'テスト用',
      tokenHash: tokenId,
      scopes: ['notes:write'],
    });
    const owner: NoteOwner = { id, handle, displayName, disabled: status === 'disabled' };
    return { owner, tokenId };
  }

  describeNoteRepository('postgres', async () => ({
    repository: new PostgresNoteRepository(testDb.db),
    books: new PostgresBookRepository(testDb.db),
    comments: new PostgresCommentRepository(testDb.db),
    ...(await insertOwner()),
    other: (await insertOwner()).owner,
    addUser: async ({ displayName, disabled = false }) =>
      (await insertOwner(disabled ? 'disabled' : 'active', displayName)).owner,
  }));

  describe('PostgresNoteRepository', () => {
    const at = new Date('2026-11-26T10:00:00.123+09:00');

    const creation = (ownerId: string, over: Partial<NoteCreation> = {}): NoteCreation => {
      const id = over.id ?? uuidV7Ids.newId();
      return {
        id,
        ownerId,
        authorType: 'human',
        title: 'タイトル',
        tags: [`タグ-${id}`],
        emoji: null,
        aiGenerated: false,
        body: '本文',
        visibility: 'public',
        at,
        history: { kind: 'session' },
        events: [],
        idempotency: null,
        readerIds: [],
        attachmentWriters: newAttachmentWriters('', over.body ?? '', ownerId),
        inheritedWriterIds: [],
        ...over,
      };
    };

    const agentCreation = (owner: NoteOwner, tokenId: string): NoteCreation => {
      const id = uuidV7Ids.newId();
      const revisionId = uuidV7Ids.newId();
      return creation(owner.id, {
        id,
        authorType: 'agent',
        history: {
          kind: 'revision',
          revision: {
            id: revisionId,
            number: 1,
            authorId: owner.id,
            authorType: 'agent',
            tokenId,
            startedAt: at,
            endedAt: at,
            charsAdded: 2,
            charsRemoved: 0,
            trigger: 'agent',
            agentRevision: 1,
          },
        },
        events: [{ type: 'note.revision_created', noteId: id, revisionId }],
      });
    };

    const rowsOf = async (noteId: string) => {
      const { db } = testDb;
      const [note] = await db.select().from(schema.notes).where(eq(schema.notes.id, noteId));
      return {
        note,
        revisions: await db
          .select()
          .from(schema.noteRevisions)
          .where(eq(schema.noteRevisions.noteId, noteId)),
        changes: await db
          .select({ kind: schema.noteChanges.kind, at: schema.noteChanges.at })
          .from(schema.noteChanges)
          .where(eq(schema.noteChanges.noteId, noteId)),
        links: await db
          .select({ targetId: schema.noteLinks.targetNoteId })
          .from(schema.noteLinks)
          .where(eq(schema.noteLinks.sourceNoteId, noteId)),
        relations: (
          await db
            .select({ targetId: schema.noteRelations.targetNoteId })
            .from(schema.noteRelations)
            .where(eq(schema.noteRelations.sourceNoteId, noteId))
        ).map((r) => r.targetId),
        mentions: await db
          .select({ userId: schema.noteMentions.userId, sentence: schema.noteMentions.sentence })
          .from(schema.noteMentions)
          .where(eq(schema.noteMentions.noteId, noteId)),
        events: (await db.select().from(schema.outboxEvents)).filter(
          (e) => (e.payload as { noteId?: string }).noteId === noteId,
        ),
      };
    };
    /** 書いたイベント。同じ文でまとめて書いた行の順番は決まらないので、順番は比べない */
    const eventsIn = ({ events }: Awaited<ReturnType<typeof rowsOf>>) =>
      new Set(events.map((e) => ({ type: e.type, ...(e.payload as object) })));

    it('AI の版を伴う作成では、版の行（下書きの全文と HTML を写す）・最新の版・イベントを書く。公開はせず、変更履歴も書かない', async () => {
      const { owner, tokenId } = await insertOwner();
      const c = agentCreation(owner, tokenId);
      if (c.history.kind !== 'revision') throw new Error('版がない');
      const revision = c.history.revision;
      await new PostgresNoteRepository(testDb.db).create(c);

      const rows = await rowsOf(c.id);
      expect(rows.note).toMatchObject({
        currentRevisionId: revision.id,
        publishedRevisionId: null,
        publishedAt: null,
        sessionStartedAt: null,
        lastEditedAt: null,
        lastFeedAt: null,
      });
      expect(rows.revisions).toEqual([
        {
          ...revision,
          noteId: c.id,
          title: c.title,
          tags: c.tags,
          emoji: c.emoji,
          aiGenerated: c.aiGenerated,
          body: c.body,
          // HTML は公開するときに作る
          renderedHtml: null,
          headings: null,
          excerpt: null,
          relations: [],
          feedWorthy: false,
          sharedCharsAdded: null,
          sharedCharsRemoved: null,
          createdAt: at,
        },
      ]);
      expect(rows.events).toMatchObject([
        {
          type: 'note.revision_created',
          orderKey: `note:${c.id}`,
          payload: { noteId: c.id, revisionId: revision.id },
          dispatchedAt: null,
          attempts: 0,
        },
      ]);
      expect(rows.changes).toEqual([]);
    });

    it('同じ key のノートを別の接続がまだ書いている間は、その終わりを待ってそのノートを返し、版もイベントも書かない', async () => {
      const { owner, tokenId } = await insertOwner();
      const key = uuidV7Ids.newId();
      const firstId = uuidV7Ids.newId();
      const again: NoteCreation = {
        ...agentCreation(owner, tokenId),
        idempotency: { key, fingerprint: 'fp-again' },
      };
      const other = createDb(testDb.url);
      let pending: Promise<NoteCreationResult> | undefined;
      try {
        await other.db.transaction(async (tx) => {
          await tx.insert(schema.notes).values({
            id: firstId,
            ownerId: owner.id,
            createdByType: 'agent',
            lastEditedByType: 'agent',
            idempotencyKey: key,
            idempotencyFingerprint: 'fp-first',
          });
          pending = new PostgresNoteRepository(testDb.db).create(again);
          // create が先の書き込みの終わりを待ち始めるまで待つ（待たない実装なら、2 秒で先へ進む）
          for (let i = 0; i < 100; i++) {
            const [waiting] = await tx.execute<{ n: number }>(
              sql`select count(*)::int as n from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
            );
            if ((waiting?.n ?? 0) > 0) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
        });
        // コミットしたので、待っていた create が進む
        expect(await pending).toMatchObject({
          kind: 'exists',
          fingerprint: 'fp-first',
          draft: { id: firstId },
        });
      } finally {
        await other.close();
      }
      const rows = await rowsOf(again.id);
      expect(rows.note).toBeUndefined();
      expect(rows.revisions).toEqual([]);
      expect(rows.events).toEqual([]);
    });

    it('人が中身を書いた作成では、編集セッションを開いた状態で書き、版は作らない', async () => {
      const { owner } = await insertOwner();
      const c = creation(owner.id);
      await new PostgresNoteRepository(testDb.db).create(c);

      const rows = await rowsOf(c.id);
      expect(rows.note).toMatchObject({
        currentRevisionId: null,
        sessionEditorId: owner.id,
        sessionStartedAt: at,
        lastEditedAt: at,
        lastFeedAt: null,
      });
      expect(rows.revisions).toEqual([]);
      expect(rows.events).toEqual([]);
      expect(rows.changes).toEqual([]);
    });

    it('空のノートは、セッションも版もない状態で書く', async () => {
      const { owner } = await insertOwner();
      const c = creation(owner.id, { title: '', body: '', history: { kind: 'empty' } });
      await new PostgresNoteRepository(testDb.db).create(c);

      const rows = await rowsOf(c.id);
      expect(rows.note).toMatchObject({
        sessionEditorId: null,
        sessionStartedAt: null,
        lastEditedAt: null,
      });
      expect(rows.revisions).toEqual([]);
    });

    it('人の列がない前の版が開いたセッションは、持ち主のものとして読む', async () => {
      const { owner } = await insertOwner();
      const c = creation(owner.id);
      const repository = new PostgresNoteRepository(testDb.db);
      await repository.create(c);
      await testDb.db
        .update(schema.notes)
        .set({ sessionEditorId: null })
        .where(eq(schema.notes.id, c.id));

      const session = { editorId: owner.id, startedAt: at, lastEditedAt: at };
      expect(await repository.listOpenSessions()).toContainEqual({ noteId: c.id, session });
      await repository.closeSession(c.id, (current) => {
        expect(current?.session).toEqual(session);
        return null;
      });
    });

    it('書き入れた人の表がない前の版が書いたファイルは、持ち主が書き入れたものとして見せる', async () => {
      const { owner } = await insertOwner();
      const { owner: other } = await insertOwner();
      const [a, b] = [uuidV7Ids.newId(), uuidV7Ids.newId()];
      const c = creation(owner.id, {
        body: `![図](/files/${a}/zu.png)\n![図](/files/${b}/zu.png)`,
      });
      const repository = new PostgresNoteRepository(testDb.db);
      await repository.create(c);
      const { noteAttachmentWriters } = schema;
      await testDb.db.delete(noteAttachmentWriters).where(eq(noteAttachmentWriters.noteId, c.id));
      // b には、ほかの人の記録だけがある
      await testDb.db
        .insert(noteAttachmentWriters)
        .values({ noteId: c.id, attachmentId: b, writerId: other.id });

      const listed = (id: string, uploaderId: string) =>
        repository.isAttachmentListedFor({ id, uploaderId }, owner.id);
      expect(await listed(a, owner.id)).toBe(true);
      expect(await listed(a, other.id)).toBe(false);
      expect(await listed(b, owner.id)).toBe(false);
      expect(await listed(b, other.id)).toBe(true);
    });

    it('途中で失敗したら、ノートもイベントも残さない', async () => {
      const { owner } = await insertOwner();
      // 存在しないトークンの版は外部キーで失敗する
      const c = agentCreation(owner, uuidV7Ids.newId());
      const repository = new PostgresNoteRepository(testDb.db);
      await expect(repository.create(c)).rejects.toThrow();

      expect(await repository.findDraft(c.id)).toBeNull();
      expect(await rowsOf(c.id)).toEqual({
        note: undefined,
        revisions: [],
        changes: [],
        links: [],
        relations: [],
        mentions: [],
        events: [],
      });
    });

    /**
     * 別の接続で先にノートの行を押さえ、版を作って本文を書き換えている間に read を呼び、
     * コミットしたあとに read の decide が受け取った内容を返す
     */
    const readAfterConcurrentWrite = async (
      read: (
        repository: PostgresNoteRepository,
        id: string,
        see: (current: NoteForUpdate | null) => void,
      ) => Promise<unknown>,
    ) => {
      const { owner } = await insertOwner();
      const c = creation(owner.id);
      const repository = new PostgresNoteRepository(testDb.db);
      await repository.create(c);
      const other = createDb(testDb.url);
      let seen: NoteForUpdate | null = null;
      let pending: Promise<unknown> | undefined;
      try {
        await other.db.transaction(async (tx) => {
          await tx.select().from(schema.notes).where(eq(schema.notes.id, c.id)).for('update');
          pending = read(repository, c.id, (current) => {
            seen = current;
          });
          // read がロックを待ち始めるまで待つ（待たずに読む実装なら、待つ相手がいないまま 2 秒で先へ進む）
          for (let i = 0; i < 100; i++) {
            const [waiting] = await tx.execute<{ n: number }>(
              sql`select count(*)::int as n from pg_stat_activity
                  where datname = current_database() and wait_event_type = 'Lock'`,
            );
            if ((waiting?.n ?? 0) > 0) break;
            await new Promise((resolve) => setTimeout(resolve, 20));
          }
          const r = {
            id: uuidV7Ids.newId(),
            number: 1,
            authorId: owner.id,
            authorType: 'agent' as const,
            tokenId: null,
            startedAt: at,
            endedAt: at,
            charsAdded: 0,
            charsRemoved: 0,
            trigger: 'agent' as const,
          };
          await tx.insert(schema.noteRevisions).values({
            ...r,
            noteId: c.id,
            title: c.title,
            body: '先に書いた本文',
          });
          await tx
            .update(schema.notes)
            .set({ version: 1, body: '先に書いた本文', currentRevisionId: r.id })
            .where(eq(schema.notes.id, c.id));
        });
        // コミットしたので、待っていた read が進む
        await pending;
      } finally {
        await other.close();
      }
      return seen as NoteForUpdate | null;
    };

    describe('update', () => {
      const later = new Date('2026-11-26T10:05:00.456+09:00');

      const revision = (over: Partial<NewRevision> & Pick<NewRevision, 'authorId'>) => ({
        id: uuidV7Ids.newId(),
        number: 1,
        authorType: 'agent' as const,
        tokenId: null,
        startedAt: later,
        endedAt: later,
        charsAdded: 1,
        charsRemoved: 2,
        trigger: 'agent' as const,
        agentRevision: null,
        ...over,
      });

      const update = (over: Partial<NoteUpdate> & Pick<NoteUpdate, 'history'>): NoteUpdate => ({
        version: 1,
        title: '新しい題',
        tags: [],
        emoji: null,
        aiGenerated: false,
        body: '新しい本文',
        relations: [],
        filesWrittenBy: null,
        at: later,
        events: [],
        ...over,
      });

      it('AI の書き込みでは、割り込まれた人の版に書く前の全文を、AI の版に書いた全文を写し（HTML は公開するときに作る）、イベントを書く。変更履歴は公開するまで書かない', async () => {
        const { owner, tokenId } = await insertOwner();
        const c = creation(owner.id, { title: '人の題', body: '人の本文' });
        const repository = new PostgresNoteRepository(testDb.db);
        await repository.create(c);
        const interrupted = revision({
          authorId: owner.id,
          authorType: 'human',
          startedAt: at,
          endedAt: at,
          trigger: 'interrupted',
        });
        const agentRevision = revision({ authorId: owner.id, number: 2, tokenId });
        const events = [interrupted, agentRevision].map((r) => ({
          type: 'note.revision_created' as const,
          noteId: c.id,
          revisionId: r.id,
        }));
        await repository.update(c.id, () => ({
          kind: 'write',
          update: update({
            tags: ['新しいタグ'],
            history: { kind: 'standalone', interrupted, revision: agentRevision },
            events,
          }),
        }));

        const rows = await rowsOf(c.id);
        expect(rows.note).toMatchObject({
          title: '新しい題',
          body: '新しい本文',
          lastEditedByType: 'agent',
          version: 1,
          currentRevisionId: agentRevision.id,
          sessionStartedAt: null,
          lastEditedAt: null,
          publishedRevisionId: null,
          updatedAt: later,
        });
        expect(rows.revisions.toSorted((a, b) => a.number - b.number)).toEqual([
          {
            ...interrupted,
            noteId: c.id,
            title: '人の題',
            tags: c.tags,
            emoji: c.emoji,
            aiGenerated: c.aiGenerated,
            body: '人の本文',
            renderedHtml: null,
            headings: null,
            excerpt: null,
            relations: [],
            feedWorthy: false,
            sharedCharsAdded: null,
            sharedCharsRemoved: null,
            createdAt: later,
          },
          {
            ...agentRevision,
            noteId: c.id,
            title: '新しい題',
            tags: ['新しいタグ'],
            emoji: null,
            aiGenerated: false,
            body: '新しい本文',
            renderedHtml: null,
            headings: null,
            excerpt: null,
            relations: [],
            feedWorthy: false,
            sharedCharsAdded: null,
            sharedCharsRemoved: null,
            createdAt: later,
          },
        ]);
        expect(eventsIn(rows)).toEqual(new Set(events));
        expect(rows.changes).toEqual([]);
      });

      it('自動保存では、下書きと編集セッションの列を書き、版・イベント・変更履歴は書かない', async () => {
        const { owner } = await insertOwner();
        const c = creation(owner.id);
        const repository = new PostgresNoteRepository(testDb.db);
        await repository.create(c);
        const session = { editorId: owner.id, startedAt: at };
        await repository.update(c.id, () => ({
          kind: 'write',
          update: update({ history: { kind: 'autosave', session } }),
        }));

        const rows = await rowsOf(c.id);
        expect(rows.note).toMatchObject({
          title: '新しい題',
          body: '新しい本文',
          lastEditedByType: 'human',
          version: 1,
          currentRevisionId: null,
          sessionEditorId: owner.id,
          sessionStartedAt: at,
          lastEditedAt: later,
        });
        expect(rows.revisions).toEqual([]);
        expect(rows.events).toEqual([]);
        expect(rows.changes).toEqual([]);
      });

      it('ほかのトランザクションがノートの行を押さえている間は待ち、その書き込みが済んでから行と最新の版を読む', async () => {
        const seen = await readAfterConcurrentWrite((repository, id, see) =>
          repository.update(id, (current) => {
            see(current);
            return { kind: 'conflict' };
          }),
        );
        expect(seen).toMatchObject({
          version: 1,
          body: '先に書いた本文',
          latestRevision: { number: 1, body: '先に書いた本文' },
        });
      });

      it('更新の途中で失敗したら、ノートも版もイベントも変えない', async () => {
        const { owner } = await insertOwner();
        const c = creation(owner.id);
        const repository = new PostgresNoteRepository(testDb.db);
        await repository.create(c);
        const before = await rowsOf(c.id);
        // 存在しないトークンの版は外部キーで失敗する
        const broken = revision({ authorId: owner.id, tokenId: uuidV7Ids.newId() });
        const write = update({
          history: { kind: 'standalone', interrupted: null, revision: broken },
          events: [{ type: 'note.revision_created', noteId: c.id, revisionId: broken.id }],
        });
        await expect(
          repository.update(c.id, () => ({ kind: 'write', update: write })),
        ).rejects.toThrow();

        expect(await rowsOf(c.id)).toEqual(before);
      });
    });

    describe('closeSession', () => {
      const closedAt = new Date('2026-11-26T10:20:00.789+09:00');

      it('版の行に、ロックした時点の下書きのタイトル・本文・HTML を写してイベントを書き、セッションを閉じる。変更履歴は書かない', async () => {
        const { owner } = await insertOwner();
        const c = creation(owner.id, { title: '人の題', body: '人の本文' });
        const repository = new PostgresNoteRepository(testDb.db);
        await repository.create(c);
        const revision = {
          id: uuidV7Ids.newId(),
          number: 1,
          authorId: owner.id,
          authorType: 'human' as const,
          tokenId: null,
          startedAt: at,
          endedAt: at,
          charsAdded: 4,
          charsRemoved: 0,
          trigger: 'idle' as const,
          agentRevision: null,
        };
        const events = [
          { type: 'note.revision_created' as const, noteId: c.id, revisionId: revision.id },
        ];
        await repository.closeSession(c.id, () => ({
          revision,
          next: null,
          at: closedAt,
          events,
        }));

        const rows = await rowsOf(c.id);
        expect(rows.note).toMatchObject({
          title: '人の題',
          body: '人の本文',
          lastEditedByType: 'human',
          version: 0,
          currentRevisionId: revision.id,
          sessionStartedAt: null,
          lastEditedAt: null,
          publishedRevisionId: null,
          updatedAt: at,
        });
        expect(rows.revisions).toEqual([
          {
            ...revision,
            noteId: c.id,
            title: '人の題',
            tags: c.tags,
            emoji: c.emoji,
            aiGenerated: c.aiGenerated,
            body: '人の本文',
            renderedHtml: null,
            headings: null,
            excerpt: null,
            relations: [],
            feedWorthy: false,
            sharedCharsAdded: null,
            sharedCharsRemoved: null,
            createdAt: closedAt,
          },
        ]);
        expect(eventsIn(rows)).toEqual(new Set(events));
        // 公開していないので、外部連携向けの変更履歴は書かない
        expect(rows.changes).toEqual([]);
      });

      it('ほかのトランザクションがノートの行を押さえている間は待ち、その書き込みが済んでから行と最新の版を読む', async () => {
        const seen = await readAfterConcurrentWrite((repository, id, see) =>
          repository.closeSession(id, (current) => {
            see(current);
            return null;
          }),
        );
        expect(seen).toMatchObject({
          version: 1,
          body: '先に書いた本文',
          latestRevision: { number: 1, body: '先に書いた本文' },
        });
      });
    });

    describe('publish', () => {
      const publishedAt = new Date('2026-11-26T10:30:00.789+09:00');

      const publication = (ownerId: string, noteId: string, feedWorthy = true) => {
        const revision = {
          id: uuidV7Ids.newId(),
          number: 1,
          authorId: ownerId,
          authorType: 'human' as const,
          tokenId: null,
          startedAt: at,
          endedAt: at,
          charsAdded: 2,
          charsRemoved: 0,
          trigger: 'publish' as const,
          agentRevision: null,
        };
        return {
          revision,
          renderedHtml: '<p>公開した本文</p>',
          excerpt: '公開した本文',
          headings: [{ depth: 1, text: '題', anchor: '題', offset: 0 }],
          // リンク先は外部キーがあるので、公開するノート自身にする
          links: [{ targetId: noteId, context: { heading: null, sentence: '自分を指す。' } }],
          mentions: [{ userId: ownerId, sentence: '自分を呼ぶ。' }],
          feedWorthy,
          share: { added: 4, removed: 0 },
          access: null,
          clearOutdated: false,
          at: publishedAt,
          lastFeedAt: feedWorthy ? publishedAt : null,
          events: [
            { type: 'note.revision_created' as const, noteId, revisionId: revision.id },
            {
              type: 'note.published' as const,
              noteId,
              revisionId: revision.id,
              feed: feedWorthy ? ('new' as const) : null,
              authorType: 'human' as const,
              firstPost: false,
              shared: true,
              at: publishedAt.toISOString(),
            },
          ],
        };
      };

      it('版の行に下書きと公開するときに作った HTML・見出しを写してフィードに流したかを書き、公開中の版・公開した日時・タグ・リンク・イベント・変更履歴を書く', async () => {
        const { owner } = await insertOwner();
        const c = creation(owner.id, { title: '人の題', body: '人の本文' });
        const repository = new PostgresNoteRepository(testDb.db);
        await repository.create(c);
        const p = publication(owner.id, c.id);
        await repository.publish(c.id, () => ({ kind: 'publish', publication: p }));

        const rows = await rowsOf(c.id);
        expect(rows.note).toMatchObject({
          version: 0,
          currentRevisionId: p.revision.id,
          publishedRevisionId: p.revision.id,
          publishedAt,
          sessionStartedAt: null,
          lastEditedAt: null,
          lastFeedAt: publishedAt,
          updatedAt: at,
        });
        expect(rows.revisions).toEqual([
          {
            ...p.revision,
            noteId: c.id,
            title: '人の題',
            tags: c.tags,
            emoji: c.emoji,
            aiGenerated: c.aiGenerated,
            body: '人の本文',
            renderedHtml: '<p>公開した本文</p>',
            headings: [{ depth: 1, text: '題', anchor: '題', offset: 0 }],
            excerpt: '公開した本文',
            relations: [],
            feedWorthy: true,
            // ほかの人に見せた版として、渡された文字数を書く
            sharedCharsAdded: 4,
            sharedCharsRemoved: 0,
            createdAt: publishedAt,
          },
        ]);
        expect(eventsIn(rows)).toEqual(new Set(p.events));
        expect(rows.changes).toEqual([{ kind: 'publish', at: publishedAt }]);
        expect((await repository.findById(c.id))?.tags).toEqual(c.tags);
        expect(rows.links).toEqual([{ targetId: c.id }]);
        expect(rows.mentions).toEqual(p.mentions);
      });

      it('公開の途中で失敗したら、ノートも版もタグもイベントも変えない', async () => {
        const { owner } = await insertOwner();
        const c = creation(owner.id);
        const repository = new PostgresNoteRepository(testDb.db);
        await repository.create(c);
        const before = await rowsOf(c.id);
        // 存在しないユーザーが書いた版は外部キーで失敗する
        const p = publication(uuidV7Ids.newId(), c.id);
        await expect(
          repository.publish(c.id, () => ({ kind: 'publish', publication: p })),
        ).rejects.toThrow();

        expect(await rowsOf(c.id)).toEqual(before);
        const tagRows = await testDb.db
          .select()
          .from(schema.tags)
          .where(eq(schema.tags.key, c.tags[0] ?? ''));
        expect(tagRows).toEqual([]);
      });

      it('ほかのトランザクションがノートの行を押さえている間は待ち、その書き込みが済んでから行と最新の版を読む', async () => {
        const seen = await readAfterConcurrentWrite((repository, id, see) =>
          repository.publish(id, (current) => {
            see(current);
            return { kind: 'conflict' };
          }),
        );
        expect(seen).toMatchObject({
          version: 1,
          body: '先に書いた本文',
          latestRevision: { number: 1, body: '先に書いた本文' },
        });
      });
    });

    /** 人の版 1 を作って公開する */
    const publishFirst = (
      repository: PostgresNoteRepository,
      ownerId: string,
      noteId: string,
      over: Partial<NotePublication> = {},
    ) =>
      repository.publish(noteId, () => ({
        kind: 'publish',
        publication: {
          revision: {
            id: uuidV7Ids.newId(),
            number: 1,
            authorId: ownerId,
            authorType: 'human',
            tokenId: null,
            startedAt: at,
            endedAt: at,
            charsAdded: 2,
            charsRemoved: 0,
            trigger: 'publish',
            agentRevision: null,
          },
          renderedHtml: '<p>本文</p>',
          excerpt: '本文',
          links: [],
          mentions: [],
          headings: [],
          feedWorthy: false,
          share: null,
          access: null,
          clearOutdated: false,
          at,
          lastFeedAt: null,
          events: [],
          ...over,
        },
      }));

    it('互いのノートを章にした本を同時に引き継いでも、両方とも完了する', async () => {
      const notes = new PostgresNoteRepository(testDb.db);
      const books = new PostgresBookRepository(testDb.db);
      const { owner: heir } = await insertOwner();
      async function makeOwner() {
        const { owner } = await insertOwner();
        const note = creation(owner.id);
        await notes.create(note);
        await publishFirst(notes, owner.id, note.id);
        return { owner, note };
      }
      const a = await makeOwner();
      const b = await makeOwner();
      const ids: string[] = [];
      for (const [writer, chapter] of [
        [a, b],
        [b, a],
      ] as const) {
        const id = uuidV7Ids.newId();
        ids.push(id);
        await books.create({
          id,
          ownerId: writer.owner.id,
          title: '手順',
          emoji: null,
          description: '',
          visibility: 'public',
          outline: [{ kind: 'note', id: chapter.note.id }],
          idempotency: null,
          at,
        });
        await testDb.sql`update users set status='disabled' where id=${writer.owner.id}`;
      }
      const concurrent = createDb(testDb.url);
      const transfers = new PostgresNoteRepository(concurrent.db);
      const move = (fromId: string) =>
        transfers.transferNotes({
          fromId,
          toId: heir.id,
          confirmed: { to: heir.handle, expected: { count: 1, changed: 0, books: 1 } },
          audit: { actorId: null, action: 'user.notes_transferred', targetId: fromId, at },
          detail: String,
        });
      let result: Promise<PromiseSettledResult<unknown>[]> | undefined;
      try {
        await concurrent.db.transaction(async (tx) => {
          // 両方の要求が届くまで本の行を押さえ、片方だけ先に終わるのを防ぐ
          await tx
            .select({ id: schema.books.id })
            .from(schema.books)
            .where(inArray(schema.books.id, ids))
            .for('update');
          result = Promise.allSettled([move(a.owner.id), move(b.owner.id)]);
          await testDb.untilWaiting(2);
        });
        expect(await result).toEqual([
          { status: 'fulfilled', value: 1 },
          { status: 'fulfilled', value: 1 },
        ]);
      } finally {
        await concurrent.close();
      }
    });

    it('公開の本を引き継ぎ、確認時の件数と違うときはノートも本も移さない', async () => {
      const { owner } = await insertOwner();
      const { owner: heir } = await insertOwner();
      const repository = new PostgresNoteRepository(testDb.db);
      const note = creation(owner.id);
      await repository.create(note);
      await publishFirst(repository, owner.id, note.id);
      const id = uuidV7Ids.newId();
      await testDb.db.insert(schema.books).values({
        id,
        ownerId: owner.id,
        title: '引き継ぎ',
        visibility: 'public',
        description: '',
        createdAt: at,
        updatedAt: at,
      });
      await testDb.sql`update users set status='disabled' where id=${owner.id}`;
      const expected = await repository.transferPreview(owner.id, heir.id);
      expect(expected).toMatchObject({ count: 1, books: 1 });
      const transfer = (books: number) =>
        repository.transferNotes({
          fromId: owner.id,
          toId: heir.id,
          confirmed: { to: heir.handle, expected: { ...expected, books } },
          audit: { actorId: null, action: 'user.notes_transferred', targetId: owner.id, at },
          detail: String,
        });
      expect(await transfer(0)).toBe('transfer_changed');
      expect(await transfer(1)).toBe(1);
      expect(await repository.findById(note.id)).toMatchObject({ inherited: true });
      expect(await testDb.sql`select owner_id,version from books where id=${id}`).toMatchObject([
        { owner_id: heir.id, version: 2 },
      ]);
    });

    it.each(['ゴミ箱から戻す', '引き継ぐ'])(
      '今日のメモを%s場合も、作った人の利用日が残る',
      async (action) => {
        const { owner } = await insertOwner();
        const { owner: heir } = await insertOwner();
        const repository = new PostgresNoteRepository(testDb.db);
        const stats = new PostgresUsageStatsRepository(testDb.db);
        const day = '2026-11-26';
        const memo = creation(owner.id, { dailyDate: day });
        await repository.create(memo);
        await publishFirst(repository, owner.id, memo.id);
        const usage = async () =>
          (await stats.featureDays({ from: day, to: day }, ['daily_note'])).filter(
            (row) => row.userId === owner.id || row.userId === heir.id,
          );
        const expected = [{ userId: owner.id, feature: 'daily_note', days: 1 }];
        expect(await usage()).toEqual(expected);
        if (action === '引き継ぐ') {
          await testDb.sql`update users set status = 'disabled' where id = ${owner.id}`;
          expect(
            await repository.transferNotes({
              fromId: owner.id,
              toId: heir.id,
              audit: { actorId: null, action: 'user.notes_transferred', targetId: owner.id, at },
              detail: String,
            }),
          ).toBe(1);
        } else {
          for (const trash of [
            { deletedAt: at, purgeAfter: new Date('2026-12-26T00:00:00Z') },
            null,
          ]) {
            await repository.changeAccess(memo.id, () => ({
              kind: 'write',
              change: {
                visibility: 'public',
                readerIds: [],
                coEditorIds: [],
                at,
                trash,
                share: null,
                events: [],
              },
            }));
          }
        }
        expect(await usage()).toEqual(expected);
      },
    );

    describe('同じ時に進む書き込みとの待ち合い', () => {
      const open = (name: string) => {
        const url = new URL(testDb.url);
        url.searchParams.set('application_name', name);
        return createDb(url.toString(), { statementTimeoutMs: 15_000 });
      };
      // テストの書き込みごとに別々の接続。testDb.db は接続が 1 本なので、並べて待たせられない。
      // 接続とその直後の SQL は CPU を多く使う。テストごとにつなぎ直すと、CPU が足りない機械では、行を待つ SQL の上限（15 秒）かテストの上限に届くので、使い回す。
      const openAll = () => [open('gate'), open('first'), open('second'), open('third')] as const;
      let opened: ReturnType<typeof openAll>;

      beforeAll(async () => {
        opened = openAll();
        await Promise.all(opened.map(({ db }) => db.execute(sql`select 1`)));
      });

      afterAll(async () => {
        await Promise.all((opened ?? []).map((o) => o.close()));
      });

      const withConnections = <T>(
        run: (
          gate: Db,
          first: PostgresNoteRepository,
          second: PostgresNoteRepository,
          third: PostgresNoteRepository,
        ) => Promise<T>,
      ) => {
        const [gate, first, second, third] = opened;
        return run(
          gate.db,
          new PostgresNoteRepository(first.db),
          new PostgresNoteRepository(second.db),
          new PostgresNoteRepository(third.db),
        );
      };

      /** まだ公開していないノートを n 件作り、ID の順に返す */
      const drafts = async (n: number, over: (i: number) => Partial<NoteCreation> = () => ({})) => {
        const { owner } = await insertOwner();
        const repository = new PostgresNoteRepository(testDb.db);
        const ids = Array.from({ length: n }, () => uuidV7Ids.newId()).toSorted();
        const created = ids.map((id, i) => creation(owner.id, { id, ...over(i) }));
        // 表の並びが ID の順と逆になるよう、ID の大きいものから書く
        for (const c of created.toReversed()) await repository.create(c);
        return { owner, repository, notes: created as [NoteCreation, ...NoteCreation[]] };
      };
      const linksTo = (...notes: { id: string }[]) =>
        notes.map(({ id }) => ({ targetId: id, context: null }));

      /** noteId の下書きの関係の相手を、notes にする */
      const relateTo = (noteId: string, ...notes: { id: string }[]) =>
        testDb.db
          .update(schema.notes)
          .set({
            relations: notes.map(({ id }) => ({
              id: uuidV7Ids.newId(),
              kind: 'supplements' as const,
              condition: null,
              source: { heading: null, evidence: '本文' },
              target: { noteId: id, revision: 1, heading: null, evidence: '本文' },
            })),
          })
          .where(eq(schema.notes.id, noteId));

      /** 同じ行を待つ順を確認する。1 件目はテストの接続を、以降は直前に並んだ接続を待つ。 */
      async function waitingFor(
        name: 'first' | 'second' | 'third',
        blocker: number,
        pending: Promise<unknown>,
      ) {
        // 予期しない相手を待って止まっても、テストが押さえた行を解放できるようにする。
        const deadline = AbortSignal.timeout(10_000);
        let done = false;
        const finish = () => {
          done = true;
        };
        pending.then(finish, finish);
        while (!done) {
          deadline.throwIfAborted();
          const [waiting] = await testDb.sql<{ pid: number }[]>`
            select pid from pg_stat_activity
            where datname = current_database() and application_name = ${name}
              and ${blocker} = any(pg_blocking_pids(pid))`;
          if (waiting) return waiting.pid;
        }
        await pending;
        throw new Error('行を待たずに処理が終わった');
      }

      async function queued(
        gate: Db,
        table: typeof schema.notes | typeof schema.attachments,
        id: string,
        first: () => Promise<unknown>,
        second: () => Promise<unknown>,
        third?: () => Promise<unknown>,
      ) {
        const pending: Promise<unknown>[] = [];
        try {
          await gate.transaction(async (tx) => {
            const [lock] = await tx
              .select({ pid: sql<number>`pg_backend_pid()` })
              .from(table)
              .where(eq(table.id, id))
              .for('update');
            if (!lock) throw new Error('ロックする行がない');
            const one = first();
            pending.push(one);
            const firstPid = await waitingFor('first', lock.pid, one);
            const two = second();
            pending.push(two);
            const secondPid = await waitingFor('second', firstPid, two);
            if (third) {
              const three = third();
              pending.push(three);
              await waitingFor('third', secondPid, three);
            }
          });
          return await Promise.all(pending);
        } finally {
          await Promise.allSettled(pending);
        }
      }

      async function inOrder(
        id: string,
        first: (notes: PostgresNoteRepository) => Promise<unknown>,
        second: (notes: PostgresNoteRepository) => Promise<unknown>,
        third?: (notes: PostgresNoteRepository) => Promise<unknown>,
      ) {
        return withConnections((gate, a, b, c) =>
          queued(
            gate,
            schema.notes,
            id,
            () => first(a),
            () => second(b),
            third && (() => third(c)),
          ),
        );
      }

      it('離れた2か所を同時につないでも、4件で元に戻る案内はできない', async () => {
        const { owner, repository, notes } = await drafts(4);
        for (const note of notes) await publishFirst(repository, owner.id, note.id);
        const [a, b, c, d] = notes;
        if (!b || !c || !d) throw new Error('4件必要');
        const link = (repo: PostgresNoteRepository, from: NoteCreation, to: NoteCreation) =>
          repo.setStatus(from.id, owner.id, { status: 'outdated', successorId: to.id }, at);
        await link(repository, b, c);
        await link(repository, d, a);
        // a の行を止めておく。c と d は別の行なので、案内のロックがなければ2件目が先に通ってしまう。
        const result = await inOrder(
          a.id,
          (repo) => link(repo, a, b),
          (repo) => link(repo, c, d),
        );
        expect(result).toEqual([{ status: 'outdated', successorId: b.id }, 'successor_cycle']);
        expect((await repository.findById(a.id))?.successorId).toBe(b.id);
        expect((await repository.findById(c.id))?.successorId).toBeNull();
      });

      it.each(['保存', '整理'])(
        '添付の行で%sが先に進むとき、保存が先なら添付が残り、整理が先なら消える',
        async (first) => {
          const { owner } = await insertOwner();
          const file = uuidV7Ids.newId();
          const start = new Date(at.getTime() - 86_400_000);
          await testDb.db.insert(schema.attachments).values({
            id: file,
            uploaderId: owner.id,
            storageKey: `attachments/${file}`,
            filename: 'a.png',
            contentType: 'image/png',
            size: 12,
            sha256: 'ab'.repeat(32),
            createdAt: start,
            unusedSince: start,
          });
          const note = creation(owner.id, { body: `![図](/files/${file}/a.png)` });
          const [gate, a, b] = opened;
          const saveFirst = first === '保存';
          const notes = new PostgresNoteRepository(saveFirst ? a.db : b.db);
          const files = new PostgresAttachmentRepository(saveFirst ? b.db : a.db);
          const save = () => notes.create(note);
          const clean = () => files.deleteUnused([file], start, at);
          const results = await queued(
            gate.db,
            schema.attachments,
            file,
            saveFirst ? save : clean,
            saveFirst ? clean : save,
          );
          expect(results[saveFirst ? 1 : 0]).toBe(saveFirst ? 0 : 1);
          expect(await notes.findDraft(note.id)).toMatchObject({ body: note.body });
          // 整理が先に確定した場合、本文には存在しないファイルの URL も書ける。
          expect((await files.findById(file))?.id).toBe(saveFirst ? file : undefined);
        },
      );

      it.each(['追加', '移動'])(
        '共同編集者の追加と移動で%sが先なら、後の操作は変更を残さない',
        async (first) => {
          const {
            owner,
            repository,
            notes: [{ id }],
          } = await drafts(1);
          const { owner: other } = await insertOwner();
          const viewer = { kind: 'session', userId: owner.id, role: 'member' } as const;
          const reader = { ...viewer, userId: other.id };
          await publishFirst(repository, owner.id, id);
          const seen = await repository.findDraft(id);
          if (!seen) throw new Error('初版の下書きがない');
          const clock = { now: () => at };
          const users = new PostgresUserRepository(testDb.db);
          const add = async (notes: PostgresNoteRepository) =>
            (await addCoEditor({ notes, users, clock }, viewer, id, other.handle)).kind;
          const move = async (notes: PostgresNoteRepository) =>
            (
              await trashNote(
                { notes, clock },
                viewer,
                id,
                seen,
                (scope) => scope === trashScope(seen),
              )
            ).kind;
          const adding = first === '追加';
          expect(await inOrder(id, adding ? add : move, adding ? move : add)).toEqual(
            adding ? ['updated', 'conflict'] : ['trashed', 'not_found'],
          );
          const current = await repository.findDraft(id);
          expect(current?.coEditors.map((person) => person.id)).toEqual(adding ? [other.id] : []);
          expect((await getNote({ notes: repository }, reader, id))?.body).toBe(
            adding ? seen.body : undefined,
          );
          expect((await getDraft({ notes: repository }, reader, id))?.body).toBe(
            adding ? seen.body : undefined,
          );
          expect((await repository.listTrash(owner.id)).map((row) => row.id)).toEqual(
            adding ? [] : [id],
          );
        },
      );

      const operations = ['保存', 'ゴミ箱へ', '戻す'] as const;
      type Operation = (typeof operations)[number];
      const orders = operations.flatMap((first) =>
        operations.flatMap((second) => operations.map((third) => ({ first, second, third }))),
      );

      it.each(orders)(
        '同じ下書きで $first → $second → $third が並ぶと、応答と残る添付が逐次実行と一致する',
        async ({ first, second, third }) => {
          const { owner } = await insertOwner();
          const viewer = { kind: 'session', userId: owner.id, role: 'member' } as const;
          const repository = new PostgresNoteRepository(testDb.db);
          const files = Array.from({ length: 4 }, () => uuidV7Ids.newId());
          const body = (i: number) => `![図](/files/${files[i]}/zu.png)`;
          const note = creation(owner.id, { body: body(0) });
          const { id } = note;
          await repository.create(note);

          // どのタブも同じ版を開いている。最初に受理された保存の添付だけが残る。
          const run = (operation: Operation, index: number) => (notes: PostgresNoteRepository) => {
            const deps = { notes, ids: uuidV7Ids, clock: { now: () => at } };
            switch (operation) {
              case '保存':
                return updateNote(deps, viewer, id, 0, { body: body(index) });
              case 'ゴミ箱へ':
                return trashNote(
                  deps,
                  viewer,
                  id,
                  { version: 0, publishedRevision: null },
                  (scope) =>
                    scope ===
                    trashScope({
                      trashGeneration: 0,
                      visibility: 'public',
                      readers: [],
                      coEditors: [],
                    }),
                );
              case '戻す':
                return restoreNote(deps, viewer, id, 1);
            }
          };
          const projected =
            (operation: Operation, index: number) => async (notes: PostgresNoteRepository) => {
              const result = await run(operation, index)(notes);
              const current =
                'draft' in result ? result.draft : 'current' in result ? result.current : null;
              return current
                ? { kind: result.kind, body: current.body, version: current.version }
                : { kind: result.kind };
            };
          const results = await inOrder(
            id,
            projected(first, 1),
            projected(second, 2),
            projected(third, 3),
          );
          const rows = await rowsOf(id);
          const actual = {
            results,
            note: {
              body: rows.note?.body,
              version: rows.note?.version,
              deletedAt: rows.note?.deletedAt,
            },
            events: rows.events.map((event) => event.type).toSorted(),
            files: await repository.usedAttachmentIds(files),
          };
          function serial(order: number[]) {
            let deletedAt: Date | null = null;
            let kept = 0;
            const draft = () => ({ body: body(kept), version: kept === 0 ? 0 : 1 });
            const events: string[] = [];
            const expected = order.map((index) => {
              const operation = [first, second, third][index];
              if (operation === '戻す') {
                if (!events.includes('note.trashed')) return { kind: 'trash_changed' };
                if (deletedAt) events.push('note.restored');
                deletedAt = null;
                return { kind: 'restored', ...draft() };
              }
              if (deletedAt) return { kind: 'not_found' };
              if (operation === 'ゴミ箱へ') {
                if (kept !== 0 || events.includes('note.restored')) return { kind: 'conflict' };
                deletedAt = at;
                events.push('note.trashed');
                return { kind: 'trashed' };
              }
              if (kept !== 0) return { kind: 'conflict', ...draft() };
              kept = index + 1;
              return { kind: 'updated', ...draft() };
            });

            return {
              results: [0, 1, 2].map((index) => expected[order.indexOf(index)]),
              note: { ...draft(), deletedAt },
              events: events.toSorted(),
              files: [files[kept]],
            };
          }
          // 先頭が行を書き換えると、後続は新しい行でロックを取り直す。応答と残った内容をまとめて一つの順と照合する。
          const allowed = [serial([0, 1, 2])];
          if (first !== '戻す') allowed.push(serial([0, 2, 1]));
          expect(allowed).toContainEqual(actual);
        },
      );

      describe.each(purgeWays)('%s', (_name, purge) => {
        it.each(['復元', '完全削除'])('%s が先なら、その操作だけが成立する', async (first) => {
          const { owner } = await insertOwner();
          const viewer = { kind: 'session', userId: owner.id, role: 'member' } as const;
          const repository = new PostgresNoteRepository(testDb.db);
          const file = uuidV7Ids.newId();
          const start = new Date('2002-12-02T00:00:00Z');
          const due = new Date('2003-01-01T00:00:00Z');
          const note = creation(owner.id, { at: start, body: `![図](/files/${file}/zu.png)` });
          const { id } = note;
          await repository.create(note);
          expect(
            await trashNote(
              { notes: repository, clock: { now: () => start } },
              viewer,
              id,
              {
                version: 0,
                publishedRevision: null,
              },
              (scope) =>
                scope ===
                trashScope({
                  trashGeneration: 0,
                  visibility: 'public',
                  readers: [],
                  coEditors: [],
                }),
            ),
          ).toEqual({ kind: 'trashed' });
          expect(await repository.usedAttachmentIds([file])).toEqual([file]);
          const restore = (notes: PostgresNoteRepository) =>
            restoreNote({ notes, clock: { now: () => due } }, viewer, id, 1);
          const remove = (notes: PostgresNoteRepository) => purge(notes, note, due);
          const restored = first === '復元';
          if (restored) {
            expect(await inOrder(id, restore, remove)).toMatchObject([
              { kind: 'restored', draft: { body: note.body } },
              0,
            ]);
          } else {
            expect(await inOrder(id, remove, restore)).toEqual([1, { kind: 'not_found' }]);
          }
          const rows = await rowsOf(id);
          expect(rows.events.map((event) => event.type).toSorted()).toEqual([
            restored ? 'note.restored' : 'note.purged',
            'note.trashed',
          ]);
          if (restored) expect(rows.note).toMatchObject({ deletedAt: null, purgeAfter: null });
          else expect(rows.note).toBeUndefined();
          expect(await repository.usedAttachmentIds([file])).toEqual(restored ? [file] : []);
        });
      });

      // AI の版 1 に人が追記した状態から始める。両方とも同じ下書き（バージョン 1）を見ている。
      const editing = new Date(at.getTime() + defaultRevisionSettings.idleMs);
      const original = '原文';
      const before = { body: '人の追記', version: 1 };
      const saved = { body: '保存した本文', version: 2 };
      const written = { body: 'AI の本文', version: 2 };
      const restored = { body: original, version: 2 };
      const updated = { kind: 'updated', draft: saved };
      const conflict = { kind: 'conflict', current: saved };
      const continued = { ...saved, session: 'continued', revisions: [] };
      const interrupted = { body: before.body, trigger: 'interrupted' };
      const idle = { body: before.body, trigger: 'idle' };
      const restore = { body: original, trigger: 'restore' };

      it.each([
        { first: '保存', second: '別タブの保存', results: [updated, conflict], ...continued },
        { first: '保存', second: '公開', results: [updated, conflict], ...continued },
        {
          first: '公開',
          second: '保存',
          results: [{ kind: 'published', draft: before }, updated],
          ...saved,
          session: 'new',
          revisions: [{ body: before.body, trigger: 'publish' }],
        },
        { first: '保存', second: '区切り', results: [updated, 0], ...continued },
        {
          first: '区切り',
          second: '保存',
          results: [1, updated],
          ...saved,
          session: 'new',
          revisions: [idle],
        },
        {
          first: '区切り',
          second: '区切り',
          results: [1, 0],
          ...before,
          session: 'closed',
          revisions: [idle],
        },
        {
          first: '保存',
          second: '引き継ぎ',
          results: [updated, { kind: 'taken_over', draft: saved }],
          ...saved,
          session: 'taken',
          revisions: [{ body: saved.body, trigger: 'interrupted' }],
        },
        {
          first: '引き継ぎ',
          second: '別の引き継ぎ',
          results: [
            { kind: 'taken_over', draft: before },
            { kind: 'conflict', current: before },
          ],
          ...before,
          session: 'taken',
          revisions: [interrupted],
        },
        {
          first: '引き継ぎ',
          second: '保存',
          results: [
            { kind: 'taken_over', draft: before },
            { kind: 'being_edited', current: before },
          ],
          ...before,
          session: 'taken',
          revisions: [interrupted],
        },
        { first: '保存', second: 'AI', results: [updated, conflict], ...continued },
        {
          first: 'AI',
          second: '保存',
          results: [
            { kind: 'updated', draft: written },
            { kind: 'conflict', current: written },
          ],
          ...written,
          session: 'closed',
          revisions: [interrupted, { body: written.body, trigger: 'agent' }],
        },
        {
          first: '保存',
          second: '復元',
          results: [updated, conflict],
          ...continued,
        },
        {
          first: '復元',
          second: '保存',
          results: [
            { kind: 'restored', draft: restored },
            { kind: 'conflict', current: restored },
          ],
          ...restored,
          session: 'closed',
          revisions: [interrupted, restore],
        },
      ] as const)(
        '編集中の行を $first、$second の順で待つと、順に実行した結果と一致する',
        async ({ first, second, results, body, version, session, revisions }) => {
          const { owner, tokenId } = await insertOwner();
          const coEditor = (await insertOwner()).owner;
          const another = (await insertOwner()).owner;
          const note = { ...agentCreation(owner, tokenId), body: original };
          const { id } = note;
          const repository = new PostgresNoteRepository(testDb.db);
          await repository.create(note);
          await testDb.db
            .insert(schema.noteCoEditors)
            .values([coEditor, another].map((person) => ({ noteId: id, userId: person.id })));
          const viewer = { kind: 'session', userId: owner.id, role: 'member' } as const;
          const setup = { notes: repository, ids: uuidV7Ids, clock: { now: () => at } };
          expect(await updateNote(setup, viewer, id, 0, { body: before.body })).toMatchObject({
            kind: 'updated',
            draft: before,
          });

          async function run(
            operation: typeof first | typeof second,
            notes: PostgresNoteRepository,
          ) {
            const deps = { notes, ids: uuidV7Ids, clock: { now: () => editing } };
            switch (operation) {
              case '保存':
              case '別タブの保存':
                return updateNote(deps, viewer, id, before.version, {
                  body: operation === '保存' ? saved.body : '別タブの本文',
                });
              case 'AI':
                return updateNote(
                  deps,
                  { kind: 'token', userId: owner.id, tokenId, scopes: ['notes:write'] },
                  id,
                  before.version,
                  { body: written.body },
                );
              case '復元':
                return restoreRevision(deps, viewer, id, 1, before.version);
              case '別の引き継ぎ':
                return takeOverEditing(deps, { ...viewer, userId: another.id }, id, 1);
              case '引き継ぎ':
                return takeOverEditing(deps, { ...viewer, userId: coEditor.id }, id, 1);
              case '区切り': {
                // この接続のジョブはこのテストのノートだけを担当する。候補の取得にも実際の DB を使う。
                const list = notes.listOpenSessions.bind(notes);
                notes.listOpenSessions = async () =>
                  (await list()).filter((entry) => entry.noteId === id);
                return closeIdleSessions(deps);
              }
              case '公開':
                return publishNote(
                  {
                    ...deps,
                    users: { findActiveByHandles: async () => [] },
                    attachments: { findUploaded: async () => [] },
                    secrets: { scan: async () => ({ findings: [], complete: true }) },
                    markdown: {
                      render: async (body) => ({
                        html: body,
                        excerpt: body,
                        links: [],
                        headings: [],
                        linkContexts: new Map(),
                        mentions: [],
                      }),
                    },
                  },
                  viewer,
                  id,
                  before.version,
                  { visibility: 'public', publishedRevision: null, readers: [] },
                );
            }
          }

          expect(
            await inOrder(
              id,
              (notes) => run(first, notes),
              (notes) => run(second, notes),
            ),
          ).toMatchObject(results);

          const rows = await rowsOf(id);
          const history = rows.revisions.toSorted((a, b) => a.number - b.number);
          expect(history).toMatchObject(
            [{ trigger: 'agent', body: original }, ...revisions].map(
              ({ trigger, body }, index) => ({
                number: index + 1,
                trigger,
                body,
                authorId: owner.id,
                authorType: trigger === 'agent' ? 'agent' : 'human',
                tokenId: trigger === 'agent' ? tokenId : null,
              }),
            ),
          );
          expect(rows.note).toMatchObject({
            body,
            version,
            sessionEditorId:
              session === 'closed' ? null : session === 'taken' ? coEditor.id : owner.id,
            sessionStartedAt: session === 'closed' ? null : session === 'continued' ? at : editing,
            lastEditedAt: session === 'closed' || session === 'taken' ? null : editing,
            currentRevisionId: history.at(-1)?.id ?? null,
            publishedRevisionId: history.find((r) => r.trigger === 'publish')?.id ?? null,
          });
        },
      );

      it.each(['コメントの編集', '返信の投稿'])(
        '公開範囲を広げるとき、書きかけの%sを待ち、変更を見つけて止める',
        async (operation) => {
          const {
            owner,
            notes: [note],
            repository,
          } = await drafts(1, () => ({ visibility: 'restricted' }));
          const comments = new PostgresCommentRepository(testDb.db);
          const id = uuidV7Ids.newId();
          const parent = {
            id,
            noteId: note.id,
            parentId: null,
            authorId: owner.id,
            authorType: 'human' as const,
            body: '変更前',
            html: '変更前',
            mentionedUserIds: [],
            quote: null,
            at,
            idempotency: null,
          };
          await comments.add(parent);
          const confirmed = await comments.versionOf(note.id);
          const widen = (repo: PostgresNoteRepository, expectedCommentVersion: string) =>
            repo.changeAccess(note.id, () => ({
              kind: 'write',
              change: {
                visibility: 'public',
                readerIds: [],
                coEditorIds: [],
                at,
                trash: null,
                share: null,
                events: [],
                expectedCommentVersion,
              },
            }));
          await withConnections(async (gate, first) => {
            let changing: ReturnType<typeof widen> | undefined;
            let replying: ReturnType<typeof comments.add> | undefined;
            await gate.transaction(async (tx) => {
              if (operation === 'コメントの編集') {
                await tx
                  .update(schema.comments)
                  .set({ body: '変更後', html: '変更後', editedAt: at })
                  .where(eq(schema.comments.id, id));
              } else {
                // 返信先で投稿を待たせる。投稿がノートを押さえなければ、公開範囲の照合は返信の確定前の一覧で始まってしまう
                await tx
                  .select({ id: schema.comments.id })
                  .from(schema.comments)
                  .where(eq(schema.comments.id, id))
                  .for('update');
                replying = new PostgresCommentRepository(gate).add({
                  ...parent,
                  id: uuidV7Ids.newId(),
                  parentId: id,
                });
                await testDb.untilWaiting(1);
              }
              changing = widen(first, confirmed);
              await testDb.untilWaiting(replying ? 2 : 1);
            });
            if (replying) expect((await replying).kind).toBe('added');
            expect((await changing)?.draft?.visibility).toBe('restricted');
          });
          const latest = await comments.versionOf(note.id);
          expect((await widen(repository, latest)).draft?.visibility).toBe('public');
        },
      );

      it('互いにリンクした 2 件の公開が、どちらも自分のノートを押さえてからリンクを書くところまで進んでも、どちらも終わる', async () => {
        const tag = uuidV7Ids.newId();
        const { owner, notes } = await drafts(2, () => ({ tags: [tag] }));
        const [a, b] = notes as [NoteCreation, NoteCreation];
        await withConnections(async (gate, first, second) => {
          let publishing: Promise<unknown> | undefined;
          await gate.transaction(async (tx) => {
            // どちらの公開も、自分のノートを押さえたあと、リンクを書く前に、このタグを待つ
            await tx.insert(schema.tags).values({ id: uuidV7Ids.newId(), key: tag });
            publishing = Promise.all([
              publishFirst(first, owner.id, a.id, { links: linksTo(b) }),
              publishFirst(second, owner.id, b.id, { links: linksTo(a) }),
            ]);
            await testDb.untilWaiting(2);
          });
          await publishing;
        });
        expect((await rowsOf(a.id)).links).toEqual([{ targetId: b.id }]);
        expect((await rowsOf(b.id)).links).toEqual([{ targetId: a.id }]);
      });

      it('同じ新しいタグを逆の順に付けた 2 件の公開が、途中まで書いて重なっても、どちらも終わる', async () => {
        const [x, gated, y] = [uuidV7Ids.newId(), uuidV7Ids.newId(), uuidV7Ids.newId()];
        const { owner, repository, notes } = await drafts(2, (i) => ({
          tags: i === 0 ? [x, gated, y] : [y, gated, x],
        }));
        const [a, b] = notes as [NoteCreation, NoteCreation];
        await withConnections(async (gate, first, second) => {
          let publishing: Promise<unknown> | undefined;
          await gate.transaction(async (tx) => {
            await tx.insert(schema.tags).values({ id: uuidV7Ids.newId(), key: gated });
            publishing = Promise.all([
              publishFirst(first, owner.id, a.id),
              publishFirst(second, owner.id, b.id),
            ]);
            await testDb.untilWaiting(2);
          });
          await publishing;
        });
        expect((await repository.findById(a.id))?.tags).toEqual([x, gated, y]);
        expect((await repository.findById(b.id))?.tags).toEqual([y, gated, x]);
      });

      it('公開の途中でリンク先のノートが完全に消えたら、そのリンクだけを書かずに公開する', async () => {
        const { owner, notes } = await drafts(3);
        const [source, gone, kept] = notes as [NoteCreation, NoteCreation, NoteCreation];
        await withConnections(async (gate, first) => {
          let publishing: Promise<unknown> | undefined;
          await gate.transaction(async (tx) => {
            await tx.delete(schema.notes).where(eq(schema.notes.id, gone.id));
            publishing = publishFirst(first, owner.id, source.id, {
              // 前から消えているノートへのリンクも、同じように書かない
              links: linksTo(gone, kept, { id: uuidV7Ids.newId() }),
            });
            await testDb.untilWaiting(1);
          });
          await publishing;
        });
        const rows = await rowsOf(source.id);
        expect(rows.note?.publishedRevisionId).not.toBeNull();
        expect(rows.links).toEqual([{ targetId: kept.id }]);
      });

      it('公開は、前のリンク先と新しいリンク先を ID の順に押さえるので、同じノートを消す処理と待ち合わない', async () => {
        const { owner, notes } = await drafts(3);
        const [low, high, source] = notes as [NoteCreation, NoteCreation, NoteCreation];
        await withConnections(async (gate, first) => {
          let publishing: Promise<unknown> | undefined;
          await gate.transaction(async (tx) => {
            const hold = (id: string) =>
              tx.select().from(schema.notes).where(eq(schema.notes.id, id)).for('update');
            await hold(low.id);
            publishing = publishFirst(first, owner.id, source.id, { links: linksTo(high, low) });
            await testDb.untilWaiting(1);
            await hold(high.id);
          });
          await publishing;
        });
        expect((await rowsOf(source.id)).links).toHaveLength(2);
      });

      it('関係の相手も、リンク先と一緒に ID の順に押さえ、途中で完全に消えた相手は索引に書かない', async () => {
        const { owner, notes } = await drafts(4);
        const [low, gone, high, source] = notes as [
          NoteCreation,
          NoteCreation,
          NoteCreation,
          NoteCreation,
        ];
        await relateTo(source.id, high, gone, low, high);
        await withConnections(async (gate, first) => {
          let publishing: Promise<unknown> | undefined;
          await gate.transaction(async (tx) => {
            await tx.select().from(schema.notes).where(eq(schema.notes.id, low.id)).for('update');
            publishing = publishFirst(first, owner.id, source.id, { links: linksTo(high) });
            await testDb.untilWaiting(1);
            await tx.delete(schema.notes).where(inArray(schema.notes.id, [gone.id]));
            await tx.select().from(schema.notes).where(eq(schema.notes.id, high.id)).for('update');
          });
          await publishing;
        });
        const rows = await rowsOf(source.id);
        expect(rows.links).toEqual([{ targetId: high.id }]);
        expect(rows.relations.toSorted()).toEqual([low.id, high.id]);
      });

      it('公開し直して外した関係の相手が、同じ時に完全に消えても、待ち合わない', async () => {
        const { owner, repository, notes } = await drafts(3);
        const [low, high, source] = notes as [NoteCreation, NoteCreation, NoteCreation];
        await relateTo(source.id, low, high);
        await publishFirst(repository, owner.id, source.id);
        await relateTo(source.id);
        await withConnections(async (gate, first) => {
          let publishing: Promise<unknown> | undefined;
          await gate.transaction(async (tx) => {
            for (const { id } of [low, high]) {
              await tx.select().from(schema.notes).where(eq(schema.notes.id, id)).for('update');
            }
            const unrelate = (id: string) =>
              tx.delete(schema.noteRelations).where(eq(schema.noteRelations.targetNoteId, id));
            await unrelate(high.id);
            publishing = publishFirst(first, owner.id, source.id, {
              revision: {
                id: uuidV7Ids.newId(),
                number: 2,
                authorId: owner.id,
                authorType: 'human',
                tokenId: null,
                startedAt: at,
                endedAt: at,
                charsAdded: 0,
                charsRemoved: 0,
                trigger: 'publish',
                agentRevision: null,
              },
            });
            await testDb.untilWaiting(1);
            await unrelate(low.id);
            await tx.delete(schema.notes).where(inArray(schema.notes.id, [low.id, high.id]));
          });
          await publishing;
        });
        expect((await rowsOf(source.id)).relations).toEqual([]);
      });

      it('公開し直して外したリンク先のノートが、同じ時にまとめて完全に消えても、待ち合わない', async () => {
        const { owner, repository, notes } = await drafts(3);
        const [low, high, source] = notes as [NoteCreation, NoteCreation, NoteCreation];
        await publishFirst(repository, owner.id, source.id, { links: linksTo(low, high) });
        await withConnections(async (gate, first) => {
          let publishing: Promise<unknown> | undefined;
          await gate.transaction(async (tx) => {
            for (const { id } of [low, high]) {
              await tx.select().from(schema.notes).where(eq(schema.notes.id, id)).for('update');
            }
            const unlink = (id: string) =>
              tx.delete(schema.noteLinks).where(eq(schema.noteLinks.targetNoteId, id));
            // 消す側がリンクの行をどの順に消すかは、DB の実行計画しだいで決まらない
            await unlink(high.id);
            publishing = publishFirst(first, owner.id, source.id, { revision: null, links: [] });
            await testDb.untilWaiting(1);
            await unlink(low.id);
            await tx.delete(schema.notes).where(inArray(schema.notes.id, [low.id, high.id]));
          });
          await publishing;
        });
        expect((await rowsOf(source.id)).links).toEqual([]);
      });

      it('まとめて完全に消すノートも ID の順に押さえるので、そのノートへのリンクを書いている公開と待ち合わない', async () => {
        const now = new Date('2002-01-01T00:00:00.000Z');
        const { repository, notes } = await drafts(2);
        const [low, high] = notes as [NoteCreation, NoteCreation];
        // 書き換えた行は表の後ろに移るので、ここでも ID の大きいものから書く
        for (const { id } of notes.toReversed()) {
          await repository.changeAccess(id, () => ({
            kind: 'write',
            change: {
              visibility: 'public',
              readerIds: [],
              coEditorIds: [],
              at,
              trash: { deletedAt: at, purgeAfter: now },
              share: null,
              events: [],
            },
          }));
        }
        await withConnections(async (gate, first) => {
          let purging: Promise<number> | undefined;
          await gate.transaction(async (tx) => {
            const refer = (id: string) =>
              tx.select().from(schema.notes).where(eq(schema.notes.id, id)).for('key share');
            await refer(low.id);
            purging = first.purgeTrashed(now, () => []);
            await testDb.untilWaiting(1);
            await refer(high.id);
          });
          expect(await purging).toBe(2);
        });
      });

      // アウトボックスの 1 行は 4 つの値なので、分けずに記録すると、1 つの SQL に渡せる値の数（65,535）を超える数
      it('期限の来たノートがたまっても、分けてすべて完全に消し、ノートごとに記録する', async () => {
        const count = 16_384;
        const { id: ownerId } = (await insertOwner()).owner;
        await testDb.sql`insert into notes (id, owner_id, created_by_type, last_edited_by_type, deleted_at, purge_after)
          select gen_random_uuid(), ${ownerId}, 'human', 'human', '2003-01-01', '2003-01-01' from generate_series(1, ${count})`;
        const ids = await testDb.sql<
          { id: string }[]
        >`select id from notes where owner_id = ${ownerId}`;
        const repository = new PostgresNoteRepository(testDb.db);
        const now = new Date('2003-01-01T00:00:00.000Z');
        const events = (noteId: string): DomainEvent[] => [{ type: 'note.purged', noteId }];
        expect(await repository.purgeTrashed(now, events)).toBe(count);
        const left =
          await testDb.sql`select count(*)::int as n from notes where owner_id = ${ownerId}`;
        expect(left).toEqual([{ n: 0 }]);
        const recorded = await testDb.sql<{ id: string }[]>`
          select payload->>'noteId' as id from outbox_events where type = 'note.purged'`;
        const mine = new Set(ids.map(({ id }) => id));
        const purged = recorded.map(({ id }) => id).filter((id) => mine.has(id));
        expect(purged.toSorted()).toEqual([...mine].toSorted());
      });

      it('引き継ぐノートへのリンクを書いている公開を待たない', async () => {
        const { owner, repository, notes } = await drafts(1);
        const { owner: heir } = await insertOwner();
        await publishFirst(repository, owner.id, notes[0].id);
        await testDb.sql`update notes set visibility = 'public' where id = ${notes[0].id}`;
        await testDb.sql`update users set status = 'disabled' where id = ${owner.id}`;
        await withConnections(async (gate, first) => {
          await gate.transaction(async (tx) => {
            await tx
              .select()
              .from(schema.notes)
              .where(eq(schema.notes.id, notes[0].id))
              .for('key share');
            // 待つ実装なら、ここで止まったまま時間切れになる
            const count = await first.transferNotes({
              fromId: owner.id,
              toId: heir.id,
              audit: { actorId: null, action: 'user.notes_transferred', targetId: owner.id, at },
              detail: String,
            });
            expect(count).toBe(1);
          });
        });
      });
    });

    describe('この機能より前に公開したままの版とリンク（excerpt・context が null の行）', () => {
      it('下見の抜粋とバックリンクのまわりを null で返し、公開し直すと入る', async () => {
        const { owner } = await insertOwner();
        const repository = new PostgresNoteRepository(testDb.db);
        const [target, source] = [creation(owner.id), creation(owner.id)];
        await repository.create(target);
        await repository.create(source);
        await publishFirst(repository, owner.id, target.id);
        await publishFirst(repository, owner.id, source.id, {
          links: [{ targetId: target.id, context: { heading: null, sentence: '読む。' } }],
        });
        // マイグレーション 0034 より前の行と同じにする
        await testDb.sql`update note_revisions set excerpt = null where note_id = ${target.id}`;
        await testDb.sql`update note_links set context = null where source_note_id = ${source.id}`;

        expect(await repository.findLinkPreviews([target.id], owner.id)).toEqual([
          expect.objectContaining({ excerpt: null }),
        ]);
        expect(await repository.listBacklinks(target.id, owner.id)).toEqual([
          expect.objectContaining({ context: null }),
        ]);
      });
    });

    it('初めて公開した日時の空いた公開済みのノートは、最後に公開した日時を返し、公開し直してもそれを残す', async () => {
      const { owner } = await insertOwner();
      const repository = new PostgresNoteRepository(testDb.db);
      const c = creation(owner.id);
      await repository.create(c);
      await publishFirst(repository, owner.id, c.id);
      // DB へ直接移したノートと同じにする
      const old = '2020-11-10T08:34:00.000Z';
      await testDb.sql`update notes set first_published_at = null, published_at = ${old} where id = ${c.id}`;
      expect((await repository.findById(c.id))?.firstPublishedAt).toEqual(new Date(old));

      await publishFirst(repository, owner.id, c.id, { revision: null });
      const republished = await repository.findById(c.id);
      expect(republished?.firstPublishedAt).toEqual(new Date(old));
      expect(republished?.updatedAt).not.toEqual(new Date(old));
    });

    it('setStatus は、印が変わったときだけ、索引を作り直すイベントを 1 件書く', async () => {
      const { owner, tokenId } = await insertOwner();
      const c = agentCreation(owner, tokenId);
      const repository = new PostgresNoteRepository(testDb.db);
      await repository.create(c);
      for (const status of ['normal', 'outdated', 'outdated'] as const) {
        await repository.setStatus(c.id, owner.id, { status }, at);
      }
      const { events } = await rowsOf(c.id);
      expect(events.filter(({ type }) => type === 'note.status_changed')).toHaveLength(1);
    });

    describe('changeAccess', () => {
      const purgeAfter = new Date('2026-12-26T10:00:00.123+09:00');

      it('notes の公開範囲・ゴミ箱の世代・削除日時・完全に消す予定の日時とイベント、変更履歴の 1 行だけを書く。版・タグ・リンク・バージョン番号・更新日時は変えない', async () => {
        const { owner } = await insertOwner();
        const repository = new PostgresNoteRepository(testDb.db);
        const c = creation(owner.id);
        await repository.create(c);
        await publishFirst(repository, owner.id, c.id, {
          links: [{ targetId: c.id, context: null }],
        });
        const before = await rowsOf(c.id);
        const events = [{ type: 'note.trashed' as const, noteId: c.id }];
        await repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'private',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: { deletedAt: at, purgeAfter },
            share: null,
            events,
          },
        }));

        const after = await rowsOf(c.id);
        expect(after.note).toEqual({
          ...before.note,
          visibility: 'private',
          trashGeneration: 1,
          deletedAt: at,
          purgeAfter,
        });
        expect({ ...after, note: undefined, events: undefined, changes: undefined }).toEqual({
          ...before,
          note: undefined,
          events: undefined,
          changes: undefined,
        });
        expect(after.changes).toEqual([...before.changes, { kind: 'delete', at }]);
        expect(eventsIn(after)).toEqual(new Set([...eventsIn(before), ...events]));
        expect((await repository.findById(c.id))?.tags).toEqual([`タグ-${c.id}`]);
      });

      it('ゴミ箱から戻すと、削除日時と完全に消す予定の日時を空にする', async () => {
        const { owner } = await insertOwner();
        const repository = new PostgresNoteRepository(testDb.db);
        const c = creation(owner.id);
        await repository.create(c);
        for (const trash of [{ deletedAt: at, purgeAfter }, null]) {
          await repository.changeAccess(c.id, () => ({
            kind: 'write',
            change: {
              visibility: 'public',
              readerIds: [],
              coEditorIds: [],
              at,
              trash,
              share: null,
              events: [],
            },
          }));
        }
        expect((await rowsOf(c.id)).note).toMatchObject({ deletedAt: null, purgeAfter: null });
      });

      it('変更履歴を書いた別のトランザクションがコミットするまで、後の変更履歴をコミットしない（小さい seq が後から見える取りこぼしを作らない）', async () => {
        const { owner } = await insertOwner();
        const repository = new PostgresNoteRepository(testDb.db);
        const c = creation(owner.id);
        await repository.create(c);
        const earlierNoteId = uuidV7Ids.newId();
        const other = createDb(testDb.url);
        try {
          let settled = false;
          let pending: Promise<unknown> | undefined;
          let seenWhileOpen: string[] = [];
          await other.db.transaction(async (tx) => {
            // 先に seq を取ったがまだコミットしていない書き込み
            await tx.execute(sql`select pg_advisory_xact_lock(hashtext('note_changes'), 0)`);
            await tx
              .insert(schema.noteChanges)
              .values({ noteId: earlierNoteId, kind: 'visibility', at });
            pending = repository
              .changeAccess(c.id, () => ({
                kind: 'write',
                change: {
                  visibility: 'private',
                  readerIds: [],
                  coEditorIds: [],
                  at,
                  trash: null,
                  share: null,
                  events: [],
                },
              }))
              .finally(() => {
                settled = true;
              });
            // 後の書き込みがロックを待ち始めるか、待たずに終わるまで見る
            for (;;) {
              const [waiting] = await tx.execute<{ n: number }>(
                sql`select count(*)::int as n from pg_locks
                    where locktype = 'advisory' and not granted`,
              );
              if (settled || (waiting?.n ?? 0) > 0) break;
              await new Promise((resolve) => setTimeout(resolve, 20));
            }
            // READ COMMITTED なので、後の書き込みがコミットしていればここから見える
            seenWhileOpen = (
              await tx.select({ noteId: schema.noteChanges.noteId }).from(schema.noteChanges)
            ).map((row) => row.noteId);
          });
          await pending;
          expect(seenWhileOpen).not.toContain(c.id);
          const changes = await testDb.db
            .select({ noteId: schema.noteChanges.noteId })
            .from(schema.noteChanges)
            .where(inArray(schema.noteChanges.noteId, [earlierNoteId, c.id]))
            .orderBy(asc(schema.noteChanges.seq));
          expect(changes.map((row) => row.noteId)).toEqual([earlierNoteId, c.id]);
        } finally {
          await other.close();
        }
      });

      it('ほかのトランザクションがノートの行を押さえている間は待ち、その書き込みが済んでから行を読む', async () => {
        const seen = await readAfterConcurrentWrite((repository, id, see) =>
          repository.changeAccess(id, (current) => {
            see(current);
            return { kind: 'unchanged' };
          }),
        );
        expect(seen).toMatchObject({ version: 1, body: '先に書いた本文' });
      });
    });

    describe.each(purgeWays)('%s', (_name, purge) => {
      /** ほかのテストのゴミ箱のノートを消さないよう、ほかのテストより前の時刻を使う */
      const now = new Date('2003-01-01T00:00:00.000Z');

      /** owner の公開したノートをゴミ箱に移し、完全に消す予定の日時を now にする */
      const trashedNote = async (
        repository: PostgresNoteRepository,
        ownerId: string,
        over: Partial<NotePublication> = {},
      ) => {
        const c = creation(ownerId);
        await repository.create(c);
        await publishFirst(repository, ownerId, c.id, over);
        await repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: { deletedAt: at, purgeAfter: now },
            share: null,
            events: [],
          },
        }));
        return c;
      };

      it('ノートの行と、その版・タグ・出ているリンクと入ってくるリンクの行を消し、変更履歴は残す', async () => {
        const { owner } = await insertOwner();
        const repository = new PostgresNoteRepository(testDb.db);
        const target = creation(owner.id);
        await repository.create(target);
        await publishFirst(repository, owner.id, target.id);
        const purged = await trashedNote(repository, owner.id, {
          links: [{ targetId: target.id, context: null }],
        });
        const source = creation(owner.id);
        await repository.create(source);
        await publishFirst(repository, owner.id, source.id, {
          links: [{ targetId: purged.id, context: null }],
        });
        const changes = (await rowsOf(purged.id)).changes;

        expect(await purge(repository, purged, now)).toBe(1);
        const rows = await rowsOf(purged.id);
        expect({ ...rows, events: undefined }).toEqual({
          note: undefined,
          revisions: [],
          changes,
          links: [],
          relations: [],
          mentions: [],
          events: undefined,
        });
        // 消したノートごとに、渡したイベントを同じトランザクションでアウトボックスに記録する
        expect(rows.events.map((e) => [e.type, e.payload])).toContainEqual([
          'note.purged',
          { noteId: purged.id },
        ]);
        const tagRows = await testDb.db
          .select()
          .from(schema.noteTags)
          .where(eq(schema.noteTags.noteId, purged.id));
        expect(tagRows).toEqual([]);
        // 入ってくるリンクの行も消す。リンク元のノートは残る
        expect((await rowsOf(source.id)).links).toEqual([]);
        expect((await rowsOf(source.id)).note).toBeDefined();
        // リンク先のノートは残る
        expect((await rowsOf(target.id)).note).toBeDefined();
      });

      it('消したノートが使っていたファイルの行（note_attachments・note_attachment_writers）も消す', async () => {
        const { owner } = await insertOwner();
        const repository = new PostgresNoteRepository(testDb.db);
        const c = creation(owner.id, { body: `![図](/files/${uuidV7Ids.newId()}/zu.png)` });
        await repository.create(c);
        await repository.changeAccess(c.id, () => ({
          kind: 'write',
          change: {
            visibility: 'public',
            readerIds: [],
            coEditorIds: [],
            at,
            trash: { deletedAt: at, purgeAfter: now },
            share: null,
            events: [],
          },
        }));
        const attachmentRows = () =>
          testDb.db
            .select()
            .from(schema.noteAttachments)
            .where(eq(schema.noteAttachments.noteId, c.id));
        expect(await attachmentRows()).toHaveLength(1);
        expect(await repository.listAttachmentWriters(c.id)).toHaveLength(1);

        expect(await purge(repository, c, now)).toBe(1);
        expect(await attachmentRows()).toEqual([]);
        expect(await repository.listAttachmentWriters(c.id)).toEqual([]);
      });
    });

    it('アカウントが無効になった持ち主は、無効として返す', async () => {
      const { owner } = await insertOwner('disabled');
      const c = creation(owner.id);
      const repository = new PostgresNoteRepository(testDb.db);
      await repository.create(c);
      const page = await repository.list({
        readableBy: owner.id,
        ownerHandle: owner.handle,
        limit: 100,
      });
      expect(page.notes.map((n) => n.owner)).toEqual([{ ...owner, disabled: true }]);
    });
  });
});
