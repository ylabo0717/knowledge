import { schema } from '@knowledge/db';
import { createTestDatabase, type TestDatabase } from '@knowledge/db/testing';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PostgresCommentRepository } from '../comments/postgres.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import { PostgresNoteRepository } from '../notes/postgres.js';
import { PostgresEventOutbox } from '../outbox/postgres.js';
import { PostgresSettingGroupRepository } from '../setting-groups/postgres.js';
import { PostgresStorageCleanupRepository } from '../storage-cleanups/postgres.js';
import { describeAttachmentRepository } from './contract.js';
import { PostgresAttachmentRepository } from './postgres.js';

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

  describeAttachmentRepository('postgres', async () => {
    // アップロードした人は users を外部キーにするので、先に作る
    const addUser = async (user: { handle: string; displayName: string }) => {
      const id = uuidV7Ids.newId();
      await testDb.db.insert(schema.users).values({ id, email: `${id}@example.com`, ...user });
      return id;
    };
    const uploaderId = await addUser({
      handle: `user-${uuidV7Ids.newId()}`,
      displayName: 'テスト 太郎',
    });
    // 使用量は全体を数えるので、前のテストのファイルを残さない
    await testDb.db.delete(schema.attachmentVariants);
    await testDb.db.delete(schema.attachmentPreviews);
    await testDb.db.delete(schema.attachments);
    await testDb.db.delete(schema.outboxEvents);
    await testDb.db.delete(schema.storageCleanups);
    return {
      repository: new PostgresAttachmentRepository(testDb.db),
      uploaderId,
      addUser,
      outbox: new PostgresEventOutbox(testDb.db),
      cleanups: new PostgresStorageCleanupRepository(testDb.db),
    };
  });
  it('未使用の確認後に保存された原稿・コメント・案内の添付を、古い候補一覧で消さない', async () => {
    const ownerId = uuidV7Ids.newId();
    await testDb.db.insert(schema.users).values({
      id: ownerId,
      email: `${ownerId}@example.com`,
      handle: `u-${ownerId}`,
      displayName: '書き手',
    });
    const files = new PostgresAttachmentRepository(testDb.db);
    const cleanups = new PostgresStorageCleanupRepository(testDb.db);
    const notes = new PostgresNoteRepository(testDb.db);
    const start = new Date('2026-12-01T00:00:00Z');
    const at = new Date('2026-12-02T00:00:00Z');
    const used = uuidV7Ids.newId();
    const unused = uuidV7Ids.newId();
    const posted = uuidV7Ids.newId();
    const edited = uuidV7Ids.newId();
    const guide = uuidV7Ids.newId();
    const ids = [used, posted, edited, guide, unused];
    for (const id of ids) {
      const storageKey = `attachments/${id}`;
      await cleanups.reserve(storageKey, start);
      expect(
        await files.create({
          id,
          storageKey,
          uploaderId: ownerId,
          filename: 'a.png',
          contentType: 'image/png',
          size: 123,
          sha256: 'ab'.repeat(32),
          imageSize: { width: 1, height: 1 },
          createdAt: start,
        }),
      ).toBe(true);
    }
    await files.recordUsage({ used: [], unused: ids }, start);
    expect(await notes.usedAttachmentIds(ids)).toEqual([]);
    const noteId = uuidV7Ids.newId();
    const body = `![図](/files/${used}/a.png)`;
    await notes.create({
      id: noteId,
      ownerId,
      authorType: 'human',
      title: '手順',
      tags: [],
      emoji: null,
      aiGenerated: false,
      body,
      visibility: 'public',
      at,
      history: { kind: 'session' },
      events: [],
      idempotency: null,
    });
    expect(await notes.findDraft(noteId)).toMatchObject({ body });
    const comments = new PostgresCommentRepository(testDb.db);
    const add = (id: string, text: string) =>
      comments.add({
        id,
        noteId,
        parentId: null,
        authorId: ownerId,
        authorType: 'human',
        body: text,
        html: '',
        mentionedUserIds: [],
        quote: null,
        at,
        idempotency: null,
      });
    expect(await add(uuidV7Ids.newId(), `/files/${posted}/a.png`)).toMatchObject({ kind: 'added' });
    const commentId = uuidV7Ids.newId();
    await add(commentId, '元の文');
    expect(
      await comments.edit(commentId, {
        body: `/files/${edited}/a.png`,
        html: '',
        mentionedUserIds: [],
        at,
        baseEditedAt: null,
      }),
    ).toMatchObject({ kind: 'edited' });
    const settings = new PostgresSettingGroupRepository(testDb.db);
    const ja = { markdown: `/files/${guide}/a.png`, html: '', updatedAt: at.toISOString() };
    expect(
      await settings.update(
        'siteGuide',
        { texts: { ja }, files: [{ attachmentId: guide, writerId: ownerId }] },
        null,
        { action: 'settings.site_guide_changed', at, actorId: ownerId, targetId: null, detail: '' },
      ),
    ).toBe(true);
    await files.recordUsage({ used: [], unused: ids }, at);
    expect(await files.deleteUnused(ids, start, at)).toBe(1);
    expect(await files.findById(used)).toMatchObject({ id: used });
    expect(await files.findById(unused)).toBeNull();
    expect(await cleanups.claimDue(at, at)).toBe(`attachments/${unused}`);
  });
});
