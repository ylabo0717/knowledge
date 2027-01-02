import {
  type Attachment,
  type AttachmentRepository,
  type CommentRepository,
  type DomainEvent,
  type EventOutbox,
  type ImageEditing,
  type NoteRepository,
  READABLE_CONTENT_TYPES,
  type SettingGroupRepository,
  type StorageCleanupRepository,
  updateNote,
} from '@knowledge/core';
import { describe, expect, it } from 'vitest';

/** 共通テストに渡すもの。ユーザーは認証のモジュールが持つので、用意する側が作る */
export interface AttachmentRepositoryFixture {
  repository: AttachmentRepository;
  notes: NoteRepository;
  comments: CommentRepository;
  settings: SettingGroupRepository;
  /** アップロードした人にするユーザーの ID */
  uploaderId: string;
  /** ほかの人を作り、ID を返す */
  addUser: (user: { handle: string; displayName: string }) => Promise<string>;
  /** repository が書いたイベントを配るアウトボックス。create の時点で配っていないイベントはない */
  outbox: EventOutbox;
  /** repository と同じ予約の表に書くもの */
  cleanups: StorageCleanupRepository;
}

/**
 * 添付ファイルの情報の保存の接続口に共通のテスト。
 * どの実装も、このテストを通ること。create はテストごとに呼ぶ。
 */
export function describeAttachmentRepository(
  name: string,
  create: () => Promise<AttachmentRepositoryFixture>,
) {
  describe(`AttachmentRepository: ${name}`, () => {
    const attachment = (f: AttachmentRepositoryFixture): Attachment => {
      const id = crypto.randomUUID();
      return {
        id,
        uploaderId: f.uploaderId,
        storageKey: `attachments/${id}`,
        filename: 'スクリーンショット 1.png',
        contentType: 'image/png',
        size: 20 * 1024 * 1024,
        sha256: 'ab'.repeat(32),
        imageSize: { width: 1280, height: 720 },
        createdAt: new Date('2026-11-28T10:00:00.123+09:00'),
      };
    };

    /** 本体を置く前の予約をしてから登録する */
    const register = async (f: AttachmentRepositoryFixture, a: Attachment, edit?: ImageEditing) => {
      await f.cleanups.reserve(a.storageKey, a.createdAt);
      return f.repository.create(a, edit);
    };

    it('未使用の確認後に保存された原稿・コメント・案内の添付を、古い候補一覧で消さない', async () => {
      const f = await create();
      const { repository: files, notes, comments, settings, cleanups } = f;
      const ownerId = await f.addUser({ handle: 'writer', displayName: '書き手' });
      const start = attachment(f).createdAt;
      const at = new Date(start.getTime() + 86_400_000);
      const updated = crypto.randomUUID();
      const used = crypto.randomUUID();
      const unused = crypto.randomUUID();
      const posted = crypto.randomUUID();
      const edited = crypto.randomUUID();
      const guide = crypto.randomUUID();
      const ids = [used, updated, posted, edited, guide, unused];
      for (const id of ids) {
        expect(
          await register(f, {
            ...attachment(f),
            id,
            uploaderId: ownerId,
            storageKey: `attachments/${id}`,
          }),
        ).toBe(true);
      }
      await files.recordUsage({ used: [], unused: ids }, start);
      expect(await notes.usedAttachmentIds(ids)).toEqual([]);
      const noteId = crypto.randomUUID();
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
        readerIds: [],
        attachmentWriters: [{ attachmentId: used, writerId: ownerId }],
        inheritedWriterIds: [],
      });
      expect(await notes.findDraft(noteId)).toMatchObject({ body });
      expect(
        await updateNote(
          { notes, clock: { now: () => at }, ids: { newId: () => crypto.randomUUID() } },
          { kind: 'session', userId: ownerId, role: 'member' },
          noteId,
          0,
          { body: `/files/${updated}/a.png` },
        ),
      ).toMatchObject({ kind: 'updated' });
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
      expect(await add(crypto.randomUUID(), `/files/${posted}/a.png`)).toMatchObject({
        kind: 'added',
      });
      const commentId = crypto.randomUUID();
      await add(commentId, '元の文');
      expect(
        await comments.edit(commentId, {
          body: `/files/${edited}/a.png`,
          html: '',
          mentionedUserIds: [],
          at,
          baseVersion: 0,
        }),
      ).toMatchObject({ kind: 'edited' });

      const ja = { markdown: `/files/${guide}/a.png`, html: '', updatedAt: at.toISOString() };
      expect(
        await settings.update(
          'siteGuide',
          { texts: { ja }, files: [{ attachmentId: guide, writerId: ownerId }] },
          null,
          {
            action: 'settings.site_guide_changed',
            at,
            actorId: ownerId,
            targetId: null,
            detail: '',
          },
        ),
      ).toBe(true);
      await files.recordUsage({ used: [], unused: ids }, at);
      expect(await files.deleteUnused(ids, start, at)).toBe(1);
      for (const id of [used, updated, posted, edited, guide])
        expect(await files.findById(id)).toMatchObject({ id });
      expect(await files.findById(unused)).toBeNull();
      expect(await cleanups.claimDue(at, at)).toBe(`attachments/${unused}`);
    });

    it('保存したファイルの情報を、ID で同じ内容で読める', async () => {
      const f = await create();
      const [saved, other] = [attachment(f), attachment(f)];
      expect(await register(f, saved)).toBe(true);
      expect(await register(f, other)).toBe(true);

      expect(await f.repository.findById(saved.id)).toEqual(saved);
      expect(await f.repository.findById(other.id)).toEqual(other);
    });

    it('登録すると本体の予約を消す。予約がないか、回収が始まっていれば、登録せず false', async () => {
      const f = await create();
      const [saved, unreserved, collected] = [attachment(f), attachment(f), attachment(f)];
      const [due, retryAt] = [saved.createdAt, new Date(saved.createdAt.getTime() + 1)];
      expect(await register(f, saved)).toBe(true);
      expect(await f.cleanups.claimDue(due, retryAt)).toBeNull();

      expect(await f.repository.create(unreserved)).toBe(false);
      await f.cleanups.reserve(collected.storageKey, due);
      expect(await f.cleanups.claimDue(due, retryAt)).toBe(collected.storageKey);
      expect(await f.repository.create(collected)).toBe(false);
      expect(await f.repository.findById(unreserved.id)).toBeNull();
      expect(await f.repository.findById(collected.id)).toBeNull();
    });

    it('残っているファイルの数と大きさの合計を、全体と、合計の大きい順の人ごとに返す', async () => {
      const f = await create();
      expect(await f.repository.usage(10)).toEqual({ files: 0, bytes: 0, uploaders: [] });
      expect(await f.repository.uploadedBytes(f.uploaderId)).toBe(0);

      const handles = ['big', 'same-b', 'same-a'] as const;
      const ids: string[] = [];
      for (const handle of handles) ids.push(await f.addUser({ handle, displayName: handle }));
      const [big = '', sameB = '', sameA = ''] = ids;
      const GIB = 1024 ** 3;
      // 合計は 32 ビットの整数に収まらない
      for (const [uploaderId, size] of [
        [big, GIB],
        [big, GIB],
        [big, GIB],
        [sameB, 5],
        [sameA, 2],
        [sameA, 3],
      ] as const) {
        await register(f, { ...attachment(f), uploaderId, size });
      }
      const user = (id: string, handle: string) => ({
        user: { id, handle, displayName: handle, disabled: false },
      });
      const usage = {
        files: 6,
        bytes: 3 * GIB + 10,
        uploaders: [
          { ...user(big, 'big'), files: 3, bytes: 3 * GIB },
          { ...user(sameA, 'same-a'), files: 2, bytes: 5 },
          { ...user(sameB, 'same-b'), files: 1, bytes: 5 },
        ],
      };
      expect(await f.repository.usage(10)).toEqual(usage);
      expect(await f.repository.usage(1)).toEqual({
        ...usage,
        uploaders: usage.uploaders.slice(0, 1),
      });
      expect(await f.repository.uploadedBytes(big)).toBe(3 * GIB);
      expect(await f.repository.uploadedBytes(crypto.randomUUID())).toBe(0);
    });

    it('添えた編集の大きさも、合計に数える', async () => {
      const f = await create();
      const [source, edited] = [attachment(f), attachment(f)];
      await register(f, source);
      // 保存するときに縮まっても分かる長さにする
      const points = Array.from({ length: 2000 }, (_, i) => ({ x: (i * 7919) % 1009, y: i }));
      await register(f, edited, {
        sourceId: source.id,
        edit: { edits: [{ tool: 'pen', points }] },
      });
      const files = source.size + edited.size;
      expect(await f.repository.uploadedBytes(f.uploaderId)).toBeGreaterThan(files + 1000);
      expect((await f.repository.usage(10)).bytes).toBe(
        await f.repository.uploadedBytes(f.uploaderId),
      );
    });

    it('ファイルの種類と縦横は、書き入れた人が自分でアップロードしたものだけを返す', async () => {
      const f = await create();
      const image = attachment(f);
      const unknown = { ...attachment(f), imageSize: null };
      const pdf = { ...attachment(f), contentType: 'application/pdf', imageSize: null };
      for (const a of [image, unknown, pdf, attachment(f)]) await register(f, a);

      const ids = [image.id, unknown.id, pdf.id, crypto.randomUUID(), 'x'];
      const writtenBy = (writerId: string) =>
        ids.map((attachmentId) => ({ attachmentId, writerId }));
      const other = crypto.randomUUID();
      expect(await f.repository.findById(unknown.id)).toEqual(unknown);
      const found = await f.repository.findUploaded([
        ...writtenBy(other),
        ...writtenBy(f.uploaderId),
      ]);
      expect(new Map(found.map((file) => [file.attachmentId, file]))).toEqual(
        new Map([
          [
            image.id,
            {
              attachmentId: image.id,
              kind: 'image',
              imageSize: { width: 1280, height: 720 },
              smallWidth: null,
            },
          ],
          [
            unknown.id,
            { attachmentId: unknown.id, kind: 'image', imageSize: null, smallWidth: null },
          ],
          [pdf.id, { attachmentId: pdf.id, kind: 'file', imageSize: null, smallWidth: null }],
        ]),
      );
      expect(await f.repository.findUploaded(writtenBy(other))).toEqual([]);
      expect(await f.repository.findUploaded([])).toEqual([]);
    });

    it('本体の保存先のキーを使うファイルがあるかを答える', async () => {
      const f = await create();
      const saved = attachment(f);
      await register(f, saved);
      expect(await f.repository.usesStorageKey(saved.storageKey)).toBe(true);
      expect(await f.repository.usesStorageKey(attachment(f).storageKey)).toBe(false);
    });

    const readAt = new Date('2026-11-28T10:01:00+09:00');
    const pdf = (f: AttachmentRepositoryFixture, createdAt: string): Attachment => ({
      ...attachment(f),
      filename: '資料.pdf',
      contentType: 'application/pdf',
      imageSize: null,
      createdAt: new Date(createdAt),
    });
    const read = (id: string, pageCount = 3) =>
      ({
        status: 'read',
        text: `1 ページ目\n\n2 ページ目の ${id}`,
        pdf: {
          pageCount,
          cover: {
            storageKey: `attachments/${id}/cover.webp`,
            contentType: 'image/webp',
            width: 480,
            height: 679,
          },
        },
      }) as const;

    /** 記録したあとに findContent が返すもの。文字の代わりに数だけを返す */
    const found = <T extends { text: string }>({ text, ...rest }: T) => ({
      ...rest,
      textLength: text.length,
    });

    it('本人が指定時刻以降に送った読み取り対象だけを状態ごとに数える', async () => {
      const f = await create();
      const recent = () => pdf(f, readAt.toISOString());
      const pending = recent();
      const failed = recent();
      const empty = recent();
      const other = await f.addUser({ handle: 'other', displayName: 'Other' });
      for (const file of [
        pending,
        failed,
        empty,
        { ...recent(), uploaderId: other },
        attachment(f),
        pdf(f, '2026-11-28T10:00:00+09:00'),
      ])
        await register(f, file);
      await f.repository.saveContent(failed.id, { status: 'unreadable' }, readAt);
      await f.repository.saveContent(empty.id, { ...read(empty.id), text: '' }, readAt);
      const counts = () => f.repository.contentCounts(f.uploaderId, readAt);
      expect(await counts()).toEqual({ pending: 1, unreadable: 2, read: 0 });
      await f.repository.saveContent(pending.id, read(pending.id), readAt);
      expect(await counts()).toEqual({ pending: 0, unreadable: 2, read: 1 });
    });

    it('まだ読んでいない PDF を、アップロードの古い順に limit 件まで返す。画像と読んだ PDF は返さない', async () => {
      const f = await create();
      const later = pdf(f, '2026-11-28T10:00:02+09:00');
      const earlier = pdf(f, '2026-11-28T10:00:01+09:00');
      const done = pdf(f, '2026-11-28T10:00:00+09:00');
      const failed = pdf(f, '2026-11-28T10:00:00+09:00');
      for (const a of [later, attachment(f), earlier, done, failed]) await register(f, a);
      await f.repository.saveContent(done.id, read(done.id), readAt);
      await f.repository.saveContent(failed.id, { status: 'unreadable' }, readAt);

      const mine = new Set([later.id, earlier.id, done.id, failed.id]);
      const pending = (await f.repository.listPendingContents(1000)).filter((a) => mine.has(a.id));
      expect(pending).toEqual([earlier, later]);
      expect(await f.repository.listPendingContents(0)).toEqual([]);
    });

    it('読めずに後ろへ回したファイルは、まだ試していないファイルのあとに、回した古い順で返す', async () => {
      const f = await create();
      const files = [1, 2, 3, 4].map((s) => pdf(f, `2026-11-28T10:00:0${s}+09:00`));
      const [a, b, c, d] = files.map((file) => file.id) as [string, string, string, string];
      for (const file of files) await register(f, file);
      await f.repository.postponeContent(b, readAt);
      await f.repository.postponeContent(a, new Date(readAt.getTime() + 1));
      await f.repository.postponeContent(crypto.randomUUID(), readAt);

      const mine = new Set(files.map((file) => file.id));
      const pending = (await f.repository.listPendingContents(1000)).filter((x) => mine.has(x.id));
      expect(pending.map((x) => x.id)).toEqual([c, d, b, a]);
      expect(await f.repository.findContent(a)).toEqual({ status: 'pending' });
    });

    it('中身を読むのに失敗した回数を、ファイルごとに数えて返す。後ろへ回しても、変換に失敗しても増えない', async () => {
      const f = await create();
      const [doc, other] = [
        pdf(f, '2026-11-28T10:00:00+09:00'),
        pdf(f, '2026-11-28T10:00:01+09:00'),
      ];
      for (const file of [doc, other]) await register(f, file);
      expect(await f.repository.countContentFailure(doc.id)).toBe(1);
      await f.repository.postponeContent(doc.id, readAt);
      await f.repository.countPreviewFailure(doc.id);
      expect(await f.repository.countContentFailure(doc.id)).toBe(2);
      expect(await f.repository.countContentFailure(other.id)).toBe(1);
      // 読んでいるあいだに消されたファイル
      expect(await f.repository.countContentFailure(crypto.randomUUID())).toBe(0);
    });

    it('中身を読む種類はどれも、まだ読んでいないものとして返し、読んだ文字を記録できる。PDF でなければ pdf は null', async () => {
      const f = await create();
      const files = READABLE_CONTENT_TYPES.filter((type) => type !== 'application/pdf').map(
        (contentType, i) => ({
          ...pdf(f, `2026-11-28T10:00:0${i}+09:00`),
          contentType,
        }),
      );
      const legacy = { ...pdf(f, '2026-11-28T10:00:09+09:00'), contentType: 'application/msword' };
      for (const a of [...files, legacy]) await register(f, a);

      const mine = new Set([...files, legacy].map((a) => a.id));
      const pending = (await f.repository.listPendingContents(1000)).filter((a) => mine.has(a.id));
      expect(pending).toEqual(files);
      for (const a of files) {
        const content = { status: 'read', text: `# ${a.contentType}`, pdf: null } as const;
        await f.repository.saveContent(a.id, content, readAt);
        expect(await f.repository.findContent(a.id)).toEqual(found(content));
        expect(await f.repository.findText(a.id)).toBe(content.text);
      }
      expect(await f.repository.findContent(legacy.id)).toBeNull();
    });

    it('取り出した文字を、コードポイントで数えた範囲だけ読める。読む前・読めなかったもの・ないファイルは null', async () => {
      const f = await create();
      const doc = pdf(f, '2026-11-28T10:00:00+09:00');
      await register(f, doc);
      expect(await f.repository.findText(doc.id)).toBeNull();

      const text = '𠮷野家の\n手順😀書';
      await f.repository.saveContent(doc.id, { ...read(doc.id), text }, readAt);
      expect(await f.repository.findContent(doc.id)).toMatchObject({ textLength: 9 });
      expect(await f.repository.findText(doc.id)).toBe(text);
      expect(await f.repository.findText(doc.id, { offset: 0, limit: 2 })).toBe('𠮷野');
      expect(await f.repository.findText(doc.id, { offset: 5, limit: 3 })).toBe('手順😀');
      expect(await f.repository.findText(doc.id, { offset: 8, limit: 100 })).toBe('書');
      expect(await f.repository.findText(doc.id, { offset: 9, limit: 1 })).toBe('');

      await f.repository.saveContent(doc.id, { status: 'unreadable' }, readAt);
      expect(await f.repository.findText(doc.id)).toBeNull();
      expect(await f.repository.findText(crypto.randomUUID())).toBeNull();
      expect(await f.repository.findText('not-a-uuid')).toBeNull();
    });

    it('中身を読んだ結果を記録して読める。読む前は pending、中身を読まないファイルは null。記録し直すと最後の結果になる', async () => {
      const f = await create();
      const doc = pdf(f, '2026-11-28T10:00:00+09:00');
      const image = attachment(f);
      await register(f, doc);
      await register(f, image);

      expect(await f.repository.findContent(doc.id)).toEqual({ status: 'pending' });
      expect(await f.repository.findContent(image.id)).toBeNull();
      expect(await f.repository.findContent(crypto.randomUUID())).toBeNull();
      expect(await f.repository.findContent('not-a-uuid')).toBeNull();

      await f.repository.saveContent(doc.id, read(doc.id), readAt);
      expect(await f.repository.findContent(doc.id)).toEqual(found(read(doc.id)));
      await f.repository.saveContent(doc.id, read(doc.id, 5), readAt);
      expect(await f.repository.findContent(doc.id)).toEqual(found(read(doc.id, 5)));
      await f.repository.saveContent(doc.id, { status: 'unreadable' }, readAt);
      expect(await f.repository.findContent(doc.id)).toEqual({ status: 'unreadable' });
      // ファイルの情報は変わらない
      expect(await f.repository.findById(doc.id)).toEqual(doc);

      // 中身を読まないファイルには記録しない
      await f.repository.saveContent(image.id, read(image.id), readAt);
      expect(await f.repository.findContent(image.id)).toBeNull();
    });

    it('中身を読めたと記録したときだけ、中身を読めたイベントを記録する。読めなかったときと、中身を読まないファイルには記録しない', async () => {
      const f = await create();
      const [doc, broken] = [
        pdf(f, '2026-11-28T10:00:00+09:00'),
        pdf(f, '2026-11-28T10:00:01+09:00'),
      ];
      const image = attachment(f);
      for (const a of [doc, broken, image]) await register(f, a);

      await f.repository.saveContent(doc.id, read(doc.id), readAt);
      await f.repository.saveContent(broken.id, { status: 'unreadable' }, readAt);
      await f.repository.saveContent(image.id, read(image.id), readAt);
      // 読み直して記録し直したら、また記録する（受け取る側は何度受け取っても同じになる）
      await f.repository.saveContent(doc.id, read(doc.id), readAt);
      const events: DomainEvent[] = [];
      await f.outbox.deliver(10, readAt, async (e) => {
        events.push(e);
      });
      const contentRead = { type: 'attachment.content_read', attachmentId: doc.id };
      expect(events).toEqual([contentRead, contentRead]);
    });

    describe('Word と PowerPoint を変換した PDF', () => {
      const office = (f: AttachmentRepositoryFixture, contentType: string, seconds = 0) => ({
        ...pdf(f, `2026-11-28T10:00:0${seconds}+09:00`),
        filename: '資料',
        contentType,
      });
      const docx =
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document' as const;
      const ready = (id: string, pageCount = 3) =>
        ({
          status: 'ready',
          pdfStorageKey: `attachment-variants/${id}/preview.pdf`,
          pageCount,
          cover: {
            storageKey: `attachment-variants/${id}/preview-cover.webp`,
            contentType: 'image/webp',
            width: 480,
            height: 270,
          },
        }) as const;
      const keysOf = (id: string) => [ready(id).pdfStorageKey, ready(id).cover.storageKey];
      const reserve = async (f: AttachmentRepositoryFixture, id: string) => {
        for (const key of keysOf(id)) await f.cleanups.reserve(key, readAt);
      };

      it('まだ変換していない Word と PowerPoint だけを、アップロードの古い順に limit 件まで返す', async () => {
        const f = await create();
        const pending = [
          office(f, 'application/msword', 1),
          office(f, 'application/vnd.ms-powerpoint', 2),
          office(f, docx, 3),
          office(f, 'application/vnd.openxmlformats-officedocument.presentationml.presentation', 4),
        ];
        const [done, failed] = [office(f, docx), office(f, docx)];
        const others = [
          attachment(f),
          pdf(f, '2026-11-28T10:00:00+09:00'),
          office(f, 'application/vnd.ms-excel'),
          office(f, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
          office(f, 'application/octet-stream'),
        ];
        for (const a of [...pending.toReversed(), done, failed, ...others]) await register(f, a);
        await reserve(f, done.id);
        await f.repository.savePreview(done.id, ready(done.id), readAt);
        await f.repository.savePreview(failed.id, { status: 'unavailable' }, readAt);

        const mine = new Set([...pending, done, failed, ...others].map((a) => a.id));
        const found = (await f.repository.listPendingPreviews(1000)).filter((a) => mine.has(a.id));
        expect(found).toEqual(pending);
        expect(await f.repository.listPendingPreviews(0)).toEqual([]);
      });

      it('変換できずに後ろへ回したファイルは、まだ試していないファイルのあとに、回した古い順で返す', async () => {
        const f = await create();
        const files = [1, 2, 3, 4].map((s) => office(f, docx, s));
        const [a, b, c, d] = files.map((file) => file.id) as [string, string, string, string];
        for (const file of files) await register(f, file);
        await f.repository.postponePreview(b, readAt);
        await f.repository.postponePreview(a, new Date(readAt.getTime() + 1));
        await f.repository.postponePreview(crypto.randomUUID(), readAt);
        // 中身の読み取りの失敗は、変換の順に関わらない
        await f.repository.postponeContent(c, readAt);

        const mine = new Set(files.map((file) => file.id));
        const pending = (await f.repository.listPendingPreviews(1000)).filter((x) =>
          mine.has(x.id),
        );
        expect(pending.map((x) => x.id)).toEqual([c, d, b, a]);
        expect(await f.repository.findPreview(a)).toEqual({ status: 'pending' });
      });

      it('変換に失敗した回数を、ファイルごとに数えて返す。後ろへ回しても、中身を読むのに失敗しても増えない', async () => {
        const f = await create();
        const [doc, other] = [office(f, docx), office(f, docx)];
        for (const file of [doc, other]) await register(f, file);
        expect(await f.repository.countPreviewFailure(doc.id)).toBe(1);
        await f.repository.postponePreview(doc.id, readAt);
        await f.repository.countContentFailure(doc.id);
        expect(await f.repository.countPreviewFailure(doc.id)).toBe(2);
        expect(await f.repository.countPreviewFailure(other.id)).toBe(1);
        // 変換しているあいだに消されたファイル
        expect(await f.repository.countPreviewFailure(crypto.randomUUID())).toBe(0);
      });

      it('変換した結果を記録して読める。変換する前は pending、変換しない種類は null。もう記録があれば変えずに false', async () => {
        const f = await create();
        const doc = office(f, docx);
        const image = attachment(f);
        for (const a of [doc, image]) await register(f, a);
        expect(await f.repository.findPreview(doc.id)).toEqual({ status: 'pending' });
        expect(await f.repository.findPreview(image.id)).toBeNull();
        expect(await f.repository.findPreview(crypto.randomUUID())).toBeNull();
        expect(await f.repository.findPreview('not-a-uuid')).toBeNull();

        const unavailable = { status: 'unavailable' } as const;
        const broken = office(f, docx);
        await register(f, broken);
        expect(await f.repository.savePreview(broken.id, unavailable, readAt)).toBe(true);
        expect(await f.repository.findPreview(broken.id)).toEqual(unavailable);
        await reserve(f, doc.id);
        expect(await f.repository.savePreview(doc.id, ready(doc.id), readAt)).toBe(true);
        // 変換が重なったときは、先の結果を残す（置き換えると、先に置いた PDF がだれにも使われないまま残る）
        await reserve(f, doc.id);
        expect(await f.repository.savePreview(doc.id, ready(doc.id, 5), readAt)).toBe(false);
        expect(await f.repository.savePreview(doc.id, unavailable, readAt)).toBe(false);
        expect(await f.repository.findPreview(doc.id)).toEqual(ready(doc.id));
        expect(await f.repository.findById(doc.id)).toEqual(doc);

        // 変換しない種類と、消されたファイルには記録しない
        expect(await f.repository.savePreview(image.id, unavailable, readAt)).toBe(false);
        expect(await f.repository.findPreview(image.id)).toBeNull();
        expect(await f.repository.savePreview(crypto.randomUUID(), unavailable, readAt)).toBe(
          false,
        );
      });

      it('変換できたと記録すると PDF と表紙の予約を消し、使っているキーと答える。予約がなければ記録せず false', async () => {
        const f = await create();
        const doc = office(f, docx);
        await register(f, doc);
        expect(await f.repository.savePreview(doc.id, ready(doc.id), readAt)).toBe(false);
        expect(await f.repository.findPreview(doc.id)).toEqual({ status: 'pending' });

        await reserve(f, doc.id);
        expect(await f.repository.savePreview(doc.id, ready(doc.id), readAt)).toBe(true);
        expect(await f.cleanups.claimDue(readAt, readAt)).toBeNull();
        for (const key of keysOf(doc.id)) expect(await f.repository.usesStorageKey(key)).toBe(true);
      });
    });

    describe('小さくした写真', () => {
      const at = new Date('2027-01-01T10:00:00+09:00');
      const photo = (f: AttachmentRepositoryFixture, second = 1): Attachment => ({
        ...attachment(f),
        contentType: 'image/jpeg',
        imageSize: { width: 4000, height: 3000 },
        createdAt: new Date(`2027-01-01T09:00:0${second}+09:00`),
      });
      const small = (id: string) =>
        ({
          storageKey: `attachment-variants/${id}/small.webp`,
          contentType: 'image/webp',
          width: 1600,
          height: 960,
        }) as const;

      it('まだ小さくしていない幅の広い写真だけを、アップロードの古い順に、後ろへ回したものは最後に limit 件まで返す', async () => {
        const f = await create();
        const pending = [
          { ...photo(f, 1), imageSize: { width: 1601, height: 1 } },
          { ...photo(f, 2), contentType: 'image/png' as const },
          { ...photo(f, 3), contentType: 'image/webp' as const },
        ];
        const [postponed, done, kept] = [photo(f), photo(f), photo(f)];
        const others = [
          attachment(f),
          { ...photo(f), imageSize: null },
          { ...photo(f), contentType: 'image/gif' as const },
          { ...photo(f), contentType: 'image/svg+xml' as const },
          { ...photo(f), contentType: 'video/mp4' as const },
        ];
        const all = [...pending.toReversed(), postponed, done, kept, ...others];
        for (const a of all) await register(f, a);
        await f.cleanups.reserve(small(done.id).storageKey, at);
        await f.repository.saveSmallImage(done.id, small(done.id), at);
        await f.repository.saveSmallImage(kept.id, null, at);
        await f.repository.postponePreview(postponed.id, at);

        const mine = new Set(all.map((a) => a.id));
        const found = (await f.repository.listPendingSmallImages(1000)).filter((a) =>
          mine.has(a.id),
        );
        expect(found).toEqual([...pending, postponed]);
        expect(await f.repository.listPendingSmallImages(0)).toEqual([]);
      });

      it('記録して読める。本体のまま送ると決めたものと、まだ作っていないものは null。もう記録があれば変えずに false', async () => {
        const f = await create();
        const [done, kept, gif] = [
          photo(f),
          photo(f),
          { ...photo(f), contentType: 'image/gif' as const },
        ];
        for (const a of [done, kept, gif]) await register(f, a);
        // 予約がなければ、置いたものが回収されているかもしれないので記録しない
        expect(await f.repository.saveSmallImage(done.id, small(done.id), at)).toBe(false);
        expect(await f.repository.findSmallImage(done.id)).toBeNull();

        await f.cleanups.reserve(small(done.id).storageKey, at);
        expect(await f.repository.saveSmallImage(done.id, small(done.id), at)).toBe(true);
        expect(await f.cleanups.claimDue(at, at)).toBeNull();
        expect(await f.repository.usesStorageKey(small(done.id).storageKey)).toBe(true);
        expect(await f.repository.saveSmallImage(done.id, null, at)).toBe(false);
        expect(await f.repository.findSmallImage(done.id)).toEqual(small(done.id));
        // PDF への変換とは混ざらない
        expect(await f.repository.findPreview(done.id)).toBeNull();

        expect(await f.repository.saveSmallImage(kept.id, null, at)).toBe(true);
        expect(await f.repository.findSmallImage(kept.id)).toBeNull();
        expect(await f.repository.saveSmallImage(gif.id, null, at)).toBe(false);
        expect(await f.repository.saveSmallImage(crypto.randomUUID(), null, at)).toBe(false);
        expect(await f.repository.findSmallImage(crypto.randomUUID())).toBeNull();
        expect(await f.repository.findSmallImage('not-a-uuid')).toBeNull();
      });
    });

    describe('編集した画像の、もとの画像と編集', () => {
      const edit = { edits: [{ tool: 'rotate' }], scale: '50' };

      it('登録と一緒に記録して返す。もとの画像として使われていることも分かり、編集した画像を消すとなくなる', async () => {
        const f = await create();
        const [source, edited] = [attachment(f), attachment(f)];
        await register(f, source);
        expect(await register(f, edited, { sourceId: source.id, edit })).toBe(true);
        expect(await f.repository.findById(edited.id)).toEqual(edited);
        expect(await f.repository.findEdit(edited.id)).toEqual({ sourceId: source.id, edit });
        expect(await f.repository.findEdit(source.id)).toBeNull();
        expect(await f.repository.findEdit('not-a-uuid')).toBeNull();
        expect(await f.repository.editSourcesAmong([source.id, edited.id])).toEqual([source.id]);
        expect(await f.repository.editSourcesAmong([])).toEqual([]);

        const at = new Date('2026-12-24T10:00:00+09:00');
        await f.repository.recordUsage({ used: [], unused: [edited.id] }, at);
        expect(await f.repository.deleteUnused([edited.id], at, at)).toBe(1);
        expect(await f.repository.editSourcesAmong([source.id])).toEqual([]);
      });

      it('もとの画像が消える前に保存したら、調べ終えていた整理でも消さない', async () => {
        const f = await create();
        const [source, edited] = [attachment(f), attachment(f)];
        await register(f, source);
        const at = new Date('2026-12-24T10:00:00+09:00');
        await f.repository.recordUsage({ used: [], unused: [source.id] }, at);
        await register(f, edited, { sourceId: source.id, edit });
        expect(await f.repository.deleteUnused([source.id], at, at)).toBe(0);
      });

      it('もとの画像がもうないか、ほかの人の画像なら、編集だけを捨てて登録し、その画像を残す扱いにもしない', async () => {
        const f = await create();
        const others = attachment(f);
        others.uploaderId = await f.addUser({
          handle: 'source-owner',
          displayName: 'もとの画像の人',
        });
        await register(f, others);
        const at = new Date('2026-12-24T10:00:00+09:00');
        await f.repository.recordUsage({ used: [], unused: [others.id] }, at);
        for (const sourceId of [others.id, crypto.randomUUID(), 'not-a-uuid']) {
          const edited = attachment(f);
          expect(await register(f, edited, { sourceId, edit })).toBe(true);
          expect(await f.repository.findEdit(edited.id)).toBeNull();
        }
        expect(await f.repository.editSourcesAmong([others.id])).toEqual([]);
        expect(await f.repository.deleteUnused([others.id], at, at)).toBe(1);
      });
    });

    it('すべてのファイルの ID を、小さい順に limit 件ずつ、after の続きから返す', async () => {
      const f = await create();
      const mine = [attachment(f), attachment(f), attachment(f)];
      for (const a of mine) await register(f, a);

      const found: string[] = [];
      for (let after: string | null = null; ; ) {
        const page: string[] = await f.repository.listIds(after, 2);
        if (page.length === 0) break;
        expect(page.length).toBeLessThanOrEqual(2);
        found.push(...page);
        after = page.at(-1) ?? null;
      }
      expect(found).toEqual(found.toSorted());
      expect(found.filter((id) => mine.some((a) => a.id === id))).toEqual(
        mine.map((a) => a.id).toSorted(),
      );
    });

    describe('deleteUnused', () => {
      const first = new Date('2026-12-24T10:00:00+09:00');
      const minutes = (n: number) => new Date(first.getTime() + n * 60_000);
      const eventsOf = async (f: AttachmentRepositoryFixture) => {
        const events: DomainEvent[] = [];
        await f.outbox.deliver(10, minutes(0), async (e) => {
          events.push(e);
        });
        return events;
      };
      /** 期限の来た予約のキーを、すべて回収を始めて返す */
      const reservedKeys = async (f: AttachmentRepositoryFixture, now: Date) => {
        const keys: string[] = [];
        for (;;) {
          const key = await f.cleanups.claimDue(now, new Date(now.getTime() + 1));
          if (key === null) return keys.toSorted();
          keys.push(key);
        }
      };

      it('使われなくなったのが since 以前のファイルだけを消し、同じ時刻に本体を予約して、消したイベントを記録する', async () => {
        const f = await create();
        const [old, recent, used] = [attachment(f), attachment(f), attachment(f)];
        for (const a of [old, recent, used]) await register(f, a);
        await f.repository.recordUsage({ used: [recent.id, used.id], unused: [old.id] }, first);
        await f.repository.recordUsage({ used: [used.id], unused: [recent.id] }, minutes(1));

        const ids = [old.id, recent.id, used.id];
        expect(await f.repository.deleteUnused(ids, minutes(-1), minutes(2))).toBe(0);
        expect(await f.repository.deleteUnused(ids, first, minutes(2))).toBe(1);
        expect(await f.repository.findById(old.id)).toBeNull();
        expect(await f.repository.findById(recent.id)).toEqual(recent);
        expect(await f.repository.findById(used.id)).toEqual(used);
        expect(await reservedKeys(f, minutes(1))).toEqual([]);
        expect(await reservedKeys(f, minutes(2))).toEqual([old.storageKey]);
        expect(await eventsOf(f)).toEqual([{ type: 'attachment.deleted', attachmentId: old.id }]);
        // もう一度呼んでも、消すものも予約もイベントも増えない
        expect(await f.repository.deleteUnused(ids, first, minutes(3))).toBe(0);
        expect(await eventsOf(f)).toEqual([]);
      });

      it('使われないままなら最初に気づいた時刻から数え、また使われたら数え直す', async () => {
        const f = await create();
        const [kept, back] = [attachment(f), attachment(f)];
        for (const a of [kept, back]) await register(f, a);
        const ids = [kept.id, back.id];
        await f.repository.recordUsage({ used: [], unused: ids }, first);
        await f.repository.recordUsage({ used: [back.id], unused: [kept.id] }, minutes(1));
        await f.repository.recordUsage({ used: [], unused: ids }, minutes(2));

        expect(await f.repository.deleteUnused(ids, first, minutes(3))).toBe(1);
        expect(await f.repository.findById(kept.id)).toBeNull();
        expect(await f.repository.findById(back.id)).toEqual(back);
      });

      it('ids にないファイルは、使われていなくても消さない', async () => {
        const f = await create();
        const a = attachment(f);
        await register(f, a);
        await f.repository.recordUsage({ used: [], unused: [a.id] }, first);
        expect(await f.repository.deleteUnused([], first, first)).toBe(0);
        expect(await f.repository.findById(a.id)).toEqual(a);
      });

      it('読み終えた PDF は表紙の実体も予約する。中身を読む種類でまだ読んでいないファイルは、読む途中かもしれないので消さない', async () => {
        const f = await create();
        const [done, broken] = [
          pdf(f, '2026-11-28T10:00:00+09:00'),
          pdf(f, '2026-11-28T10:00:00+09:00'),
        ];
        const pending = READABLE_CONTENT_TYPES.map((contentType) => ({
          ...pdf(f, '2026-11-28T10:00:00+09:00'),
          contentType,
        }));
        for (const a of [done, broken, ...pending]) await register(f, a);
        await f.repository.saveContent(done.id, read(done.id), readAt);
        await f.repository.saveContent(broken.id, { status: 'unreadable' }, readAt);
        const ids = [done, broken, ...pending].map((a) => a.id);
        await f.repository.recordUsage({ used: [], unused: ids }, first);

        expect(await f.repository.deleteUnused(ids, first, first)).toBe(2);
        expect(await f.repository.findContent(done.id)).toBeNull();
        for (const a of pending) {
          expect(await f.repository.findContent(a.id)).toEqual({ status: 'pending' });
        }
        expect(await reservedKeys(f, first)).toEqual(
          [done.storageKey, read(done.id).pdf.cover.storageKey, broken.storageKey].toSorted(),
        );
      });

      it('Word と PowerPoint は、変換した PDF とその表紙の実体も予約する。まだ変換していなくても消す', async () => {
        const f = await create();
        const doc = () => ({
          ...pdf(f, '2026-11-28T10:00:00+09:00'),
          contentType: 'application/msword',
        });
        const [done, pending] = [doc(), doc()];
        for (const a of [done, pending]) await register(f, a);
        const { cover } = read(done.id).pdf;
        const pdfStorageKey = `attachment-variants/${done.id}/preview.pdf`;
        for (const key of [pdfStorageKey, cover.storageKey]) await f.cleanups.reserve(key, readAt);
        await f.repository.savePreview(
          done.id,
          { status: 'ready', pdfStorageKey, pageCount: 1, cover },
          readAt,
        );
        const ids = [done.id, pending.id];
        await f.repository.recordUsage({ used: [], unused: ids }, first);

        expect(await f.repository.deleteUnused(ids, first, first)).toBe(2);
        expect(await f.repository.findPreview(done.id)).toBeNull();
        expect(await reservedKeys(f, first)).toEqual(
          [done.storageKey, pdfStorageKey, cover.storageKey, pending.storageKey].toSorted(),
        );
      });
    });

    it('使われない写真を消すと、小さくした写真の実体も予約する', async () => {
      const f = await create();
      const at = new Date('2027-01-01T10:00:00+09:00');
      const photo = { ...attachment(f), imageSize: { width: 4000, height: 3000 } };
      await register(f, photo);
      const storageKey = `attachment-variants/${photo.id}/small.webp`;
      await f.cleanups.reserve(storageKey, at);
      const image = { storageKey, contentType: 'image/webp', width: 1600, height: 1200 } as const;
      await f.repository.saveSmallImage(photo.id, image, at);
      await f.repository.recordUsage({ used: [], unused: [photo.id] }, at);
      expect(await f.repository.deleteUnused([photo.id], at, at)).toBe(1);
      expect(await f.repository.findSmallImage(photo.id)).toBeNull();
      const keys: (string | null)[] = [];
      for (let i = 0; i < 2; i++)
        keys.push(await f.cleanups.claimDue(at, new Date(at.getTime() + 1)));
      expect(keys.toSorted()).toEqual([storageKey, photo.storageKey].toSorted());
    });

    it('ないファイルと、ID の形が正しくないものは、例外にせず null を返す', async () => {
      const f = await create();
      expect(await f.repository.findById(crypto.randomUUID())).toBeNull();
      expect(await f.repository.findById('not-a-uuid')).toBeNull();
    });
  });
}
