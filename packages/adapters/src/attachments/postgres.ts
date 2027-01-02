import {
  type Attachment,
  type AttachmentContent,
  type AttachmentContentResult,
  type AttachmentRepository,
  type AttachmentUsage,
  type AttachmentWriter,
  attachmentKind,
  type BodyFile,
  type ImageEditing,
  PREVIEWABLE_CONTENT_TYPES,
  type PreviewState,
  READABLE_CONTENT_TYPES,
  SHRINKABLE_CONTENT_TYPES,
  SMALL_IMAGE_WIDTH,
  type StoredImage,
  smallImageWidth,
  writerLookup,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { isUuid } from '../ids/uuidv7.js';
import { outboxRow } from '../outbox/postgres.js';
import { reserveCleanup, takeReservation } from '../storage-cleanups/postgres.js';
import { ownerColumns, toOwner } from '../users/owner.js';

const { attachments, attachmentPreviews, attachmentVariants, outboxEvents, users } = schema;

/** 保存が先なら、整理が古い候補を使っても deleteUnused の期限に当たらないようにする。 */
export async function keepAttachments(tx: Pick<Db, 'select' | 'update'>, ids: string[]) {
  if (!ids.length) return;
  const used = tx
    .select({ id: attachments.id })
    .from(attachments)
    .where(and(inArray(attachments.id, ids), isNotNull(attachments.unusedSince)))
    .orderBy(asc(attachments.id))
    .for('update');
  await tx.update(attachments).set({ unusedSince: null }).where(inArray(attachments.id, used));
}

/** 編集のもとの画像を、整理が消さないようにする。なくなっていたか、ほかの人の画像なら false */
async function keepEditSource(
  tx: Pick<Db, 'update'>,
  id: string,
  uploaderId: string,
): Promise<boolean> {
  if (!isUuid(id)) return false;
  const kept = await tx
    .update(attachments)
    .set({ unusedSince: null })
    .where(and(eq(attachments.id, id), eq(attachments.uploaderId, uploaderId)))
    .returning({ id: attachments.id });
  return kept.length > 0;
}

/** 中身を読む種類（中核の READABLE_CONTENT_TYPES）か */
const readable = inArray(attachments.contentType, [...READABLE_CONTENT_TYPES]);

/** PDF に変換する種類（中核の isPreviewable）か */
const previewable = inArray(attachments.contentType, [...PREVIEWABLE_CONTENT_TYPES]);

/** 小さくする写真（中核の smallImageWidth）か */
const shrinkable = and(
  inArray(attachments.contentType, [...SHRINKABLE_CONTENT_TYPES]),
  gt(attachments.width, SMALL_IMAGE_WIDTH),
);

/** 本体と、添えた編集の大きさの合計（バイト）。編集は、読み出さずに分かる、保存している大きさで数える。行がなければ 0 */
const totalBytes =
  sql<number>`coalesce(sum(${attachments.size} + coalesce(pg_column_size(${attachments.edit}), 0)), 0)`.mapWith(
    Number,
  );

/** attachments の行から、ファイルの情報の列だけを選ぶ */
const attachmentColumns = {
  id: attachments.id,
  uploaderId: attachments.uploaderId,
  storageKey: attachments.storageKey,
  filename: attachments.filename,
  contentType: attachments.contentType,
  size: attachments.size,
  sha256: attachments.sha256,
  width: attachments.width,
  height: attachments.height,
  createdAt: attachments.createdAt,
};

type Row = Omit<Attachment, 'imageSize'> & { width: number | null; height: number | null };

const toAttachment = ({ width, height, ...row }: Row): Attachment => ({
  ...row,
  imageSize: width === null || height === null ? null : { width, height },
});

/** 表紙か小さくした写真の列から読んだもの。なければ null */
const toStoredImage = (
  storageKey: string | null,
  width: number | null,
  height: number | null,
): StoredImage | null =>
  storageKey === null
    ? null
    : { storageKey, contentType: 'image/webp', width: width ?? 0, height: height ?? 0 };

/** 表紙か、小さくした写真の列 */
const coverColumns = (image: StoredImage | null) => ({
  coverStorageKey: image?.storageKey ?? null,
  coverWidth: image?.width ?? null,
  coverHeight: image?.height ?? null,
});

/**
 * 添付ファイルの情報。添付ファイルのモジュールが持つテーブル（attachments・attachment_variants・attachment_previews）を読み書きし、同じトランザクションで、
 * 中身を読めたか、ファイルを消したら共通のアウトボックス（outbox_events）にイベントを記録し、登録か変換の結果を記録したら実体の予約（storage_cleanups）を消し、
 * ファイルを消したら予約を書く
 */
export class PostgresAttachmentRepository implements AttachmentRepository {
  constructor(private readonly db: Db) {}

  async create(
    { imageSize, ...attachment }: Attachment,
    edit: ImageEditing | null = null,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      if (!(await takeReservation(tx, attachment.storageKey))) return false;
      const kept =
        edit !== null && (await keepEditSource(tx, edit.sourceId, attachment.uploaderId));
      await tx.insert(attachments).values({
        ...attachment,
        ...imageSize,
        ...(kept && { editSourceId: edit.sourceId, edit: edit.edit }),
      });
      return true;
    });
  }

  async findEdit(id: string): Promise<ImageEditing | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select({ sourceId: attachments.editSourceId, edit: attachments.edit })
      .from(attachments)
      .where(eq(attachments.id, id));
    return row?.sourceId ? { sourceId: row.sourceId, edit: row.edit } : null;
  }

  async editSourcesAmong(ids: string[]): Promise<string[]> {
    const rows = await this.db
      .selectDistinct({ id: attachments.editSourceId })
      .from(attachments)
      .where(inArray(attachments.editSourceId, ids));
    return rows.flatMap(({ id }) => id ?? []);
  }

  async usesStorageKey(storageKey: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: attachments.id })
      .from(attachments)
      .leftJoin(attachmentPreviews, eq(attachmentPreviews.attachmentId, attachments.id))
      .where(
        or(
          eq(attachments.storageKey, storageKey),
          eq(attachmentPreviews.pdfStorageKey, storageKey),
          eq(attachmentPreviews.coverStorageKey, storageKey),
        ),
      )
      .limit(1);
    return rows.length > 0;
  }

  async findById(id: string): Promise<Attachment | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select(attachmentColumns)
      .from(attachments)
      .where(eq(attachments.id, id));
    return row ? toAttachment(row) : null;
  }

  async findUploaded(writers: AttachmentWriter[]): Promise<BodyFile[]> {
    const ids = writers.map((w) => w.attachmentId).filter(isUuid);
    const rows = await this.db
      .select(attachmentColumns)
      .from(attachments)
      .where(inArray(attachments.id, ids));
    const hasWritten = writerLookup(writers);
    return rows
      .map(toAttachment)
      .filter((a) => hasWritten({ attachmentId: a.id, writerId: a.uploaderId }))
      .map((a) => ({
        attachmentId: a.id,
        kind: attachmentKind(a.contentType),
        imageSize: a.imageSize,
        smallWidth: smallImageWidth(a),
      }));
  }

  async contentCounts(uploaderId: string, since: Date) {
    const [counts] = await this.db
      .select({
        pending: sql<number>`count(*) filter (where ${attachments.contentReadAt} is null)`.mapWith(
          Number,
        ),
        unreadable:
          sql<number>`count(*) filter (where ${attachments.contentReadAt} is not null and coalesce(${attachments.extractedText}, '') = '')`.mapWith(
            Number,
          ),
        read: sql<number>`count(*) filter (where ${attachments.extractedText} <> '')`.mapWith(
          Number,
        ),
      })
      .from(attachments)
      .where(
        and(eq(attachments.uploaderId, uploaderId), gte(attachments.createdAt, since), readable),
      );
    return counts ?? { pending: 0, unreadable: 0, read: 0 };
  }

  async listPendingContents(limit: number): Promise<Attachment[]> {
    const rows = await this.db
      .select(attachmentColumns)
      .from(attachments)
      .where(and(readable, isNull(attachments.contentReadAt)))
      .orderBy(
        sql`${attachments.contentPostponedAt} asc nulls first`,
        asc(attachments.createdAt),
        asc(attachments.id),
      )
      .limit(limit);
    return rows.map(toAttachment);
  }

  async postponeContent(id: string, at: Date): Promise<void> {
    await this.db.update(attachments).set({ contentPostponedAt: at }).where(eq(attachments.id, id));
  }

  async countContentFailure(id: string): Promise<number> {
    const [row] = await this.db
      .update(attachments)
      .set({ contentFailures: sql`${attachments.contentFailures} + 1` })
      .where(eq(attachments.id, id))
      .returning({ count: attachments.contentFailures });
    return row?.count ?? 0;
  }

  async saveContent(id: string, result: AttachmentContentResult, at: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      const read = result.status === 'read';
      const updated = await tx
        .update(attachments)
        .set({
          contentReadAt: at,
          pageCount: read ? (result.pdf?.pageCount ?? null) : null,
          extractedText: read ? result.text : null,
        })
        .where(and(eq(attachments.id, id), readable))
        .returning({ id: attachments.id });
      if (updated.length === 0) return;
      await tx
        .delete(attachmentVariants)
        .where(
          and(eq(attachmentVariants.attachmentId, id), eq(attachmentVariants.kind, 'pdf_cover')),
        );
      if (read) {
        if (result.pdf !== null) {
          await tx
            .insert(attachmentVariants)
            .values({ attachmentId: id, kind: 'pdf_cover', ...result.pdf.cover });
        }
        // 検索のモジュールが、このイベントを受けて文字を索引に入れる
        await tx
          .insert(outboxEvents)
          .values(outboxRow({ type: 'attachment.content_read', attachmentId: id }));
      }
    });
  }

  async findContent(id: string): Promise<AttachmentContent | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select({
        contentReadAt: attachments.contentReadAt,
        pageCount: attachments.pageCount,
        textLength: sql<number | null>`char_length(${attachments.extractedText})`,
        coverKey: attachmentVariants.storageKey,
        coverWidth: attachmentVariants.width,
        coverHeight: attachmentVariants.height,
      })
      .from(attachments)
      .leftJoin(
        attachmentVariants,
        and(
          eq(attachmentVariants.attachmentId, attachments.id),
          eq(attachmentVariants.kind, 'pdf_cover'),
        ),
      )
      .where(and(eq(attachments.id, id), readable));
    if (row === undefined) return null;
    if (row.contentReadAt === null) return { status: 'pending' };
    if (row.textLength === null) return { status: 'unreadable' };
    const cover = toStoredImage(row.coverKey, row.coverWidth, row.coverHeight);
    return {
      status: 'read',
      textLength: row.textLength,
      pdf: row.pageCount === null || cover === null ? null : { pageCount: row.pageCount, cover },
    };
  }

  async findText(id: string, range?: { offset: number; limit: number }): Promise<string | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select({
        text:
          range === undefined
            ? attachments.extractedText
            : sql<
                string | null
              >`substr(${attachments.extractedText}, ${range.offset + 1}::int, ${range.limit}::int)`,
      })
      .from(attachments)
      .where(and(eq(attachments.id, id), readable));
    return row?.text ?? null;
  }

  listPendingPreviews(limit: number): Promise<Attachment[]> {
    return this.pendingPreviews(previewable, limit);
  }

  listPendingSmallImages(limit: number): Promise<Attachment[]> {
    return this.pendingPreviews(shrinkable, limit);
  }

  /** target のうち、attachment_previews に行がないもの */
  private async pendingPreviews(target: SQL | undefined, limit: number): Promise<Attachment[]> {
    const rows = await this.db
      .select(attachmentColumns)
      .from(attachments)
      .leftJoin(attachmentPreviews, eq(attachmentPreviews.attachmentId, attachments.id))
      .where(and(target, isNull(attachmentPreviews.attachmentId)))
      .orderBy(
        sql`${attachments.previewPostponedAt} asc nulls first`,
        asc(attachments.createdAt),
        asc(attachments.id),
      )
      .limit(limit);
    return rows.map(toAttachment);
  }

  async postponePreview(id: string, at: Date): Promise<void> {
    await this.db.update(attachments).set({ previewPostponedAt: at }).where(eq(attachments.id, id));
  }

  async countPreviewFailure(id: string): Promise<number> {
    const [row] = await this.db
      .update(attachments)
      .set({ previewFailures: sql`${attachments.previewFailures} + 1` })
      .where(eq(attachments.id, id))
      .returning({ count: attachments.previewFailures });
    return row?.count ?? 0;
  }

  savePreview(
    id: string,
    result: Exclude<PreviewState, { status: 'pending' }>,
    at: Date,
  ): Promise<boolean> {
    const ready = result.status === 'ready' ? result : null;
    return this.insertPreview(previewable, {
      attachmentId: id,
      convertedAt: at,
      pdfStorageKey: ready?.pdfStorageKey ?? null,
      pageCount: ready?.pageCount ?? null,
      ...coverColumns(ready?.cover ?? null),
    });
  }

  saveSmallImage(id: string, image: StoredImage | null, at: Date): Promise<boolean> {
    return this.insertPreview(shrinkable, {
      attachmentId: id,
      convertedAt: at,
      ...coverColumns(image),
    });
  }

  private async insertPreview(
    target: SQL | undefined,
    row: typeof attachmentPreviews.$inferInsert,
  ): Promise<boolean> {
    const id = row.attachmentId;
    return this.db.transaction(async (tx) => {
      // deleteUnused と同じ行をロックし、消されたファイルには記録しない
      const [found] = await tx
        .select({ id: attachments.id })
        .from(attachments)
        .where(and(eq(attachments.id, id), target))
        .for('update');
      if (found === undefined) return false;
      const recorded = await tx
        .select({ id: attachmentPreviews.attachmentId })
        .from(attachmentPreviews)
        .where(eq(attachmentPreviews.attachmentId, id));
      if (recorded.length > 0) return false;
      for (const key of [row.pdfStorageKey, row.coverStorageKey]) {
        if (key && !(await takeReservation(tx, key))) return false;
      }
      await tx.insert(attachmentPreviews).values(row);
      return true;
    });
  }

  async findPreview(id: string): Promise<PreviewState | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select({ preview: attachmentPreviews })
      .from(attachments)
      .leftJoin(attachmentPreviews, eq(attachmentPreviews.attachmentId, attachments.id))
      .where(and(eq(attachments.id, id), previewable));
    if (row === undefined) return null;
    if (row.preview === null) return { status: 'pending' };
    const { pdfStorageKey, pageCount, coverStorageKey, coverWidth, coverHeight } = row.preview;
    const cover = toStoredImage(coverStorageKey, coverWidth, coverHeight);
    if (pdfStorageKey === null || pageCount === null || cover === null) {
      return { status: 'unavailable' };
    }
    return { status: 'ready', pdfStorageKey, pageCount, cover };
  }

  async findSmallImage(id: string): Promise<StoredImage | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select({
        storageKey: attachmentPreviews.coverStorageKey,
        width: attachmentPreviews.coverWidth,
        height: attachmentPreviews.coverHeight,
      })
      .from(attachmentPreviews)
      .innerJoin(attachments, eq(attachments.id, attachmentPreviews.attachmentId))
      .where(and(eq(attachments.id, id), shrinkable));
    return row ? toStoredImage(row.storageKey, row.width, row.height) : null;
  }

  async uploadedBytes(uploaderId: string): Promise<number> {
    const [row] = await this.db
      .select({ bytes: totalBytes })
      .from(attachments)
      .where(eq(attachments.uploaderId, uploaderId));
    return row?.bytes ?? 0;
  }

  async usage(limit: number): Promise<AttachmentUsage> {
    const files = sql<number>`count(*)`.mapWith(Number);
    // 全体と人ごとを別に数えると、間に増えたファイルで合わなくなるので、1 つの文で数える
    const rows = await this.db
      .select({
        user: ownerColumns,
        files,
        bytes: totalBytes,
        allFiles: sql<number>`sum(count(*)) over ()`.mapWith(Number),
        allBytes: sql<number>`sum(${totalBytes}) over ()`.mapWith(Number),
      })
      .from(attachments)
      .innerJoin(users, eq(users.id, attachments.uploaderId))
      .groupBy(users.id)
      .orderBy(desc(totalBytes), sql`${users.handle} collate "C"`)
      .limit(limit);
    return {
      files: rows[0]?.allFiles ?? 0,
      bytes: rows[0]?.allBytes ?? 0,
      uploaders: rows.map(({ user, files, bytes }) => ({ user: toOwner(user), files, bytes })),
    };
  }

  async listIds(after: string | null, limit: number): Promise<string[]> {
    const rows = await this.db
      .select({ id: attachments.id })
      .from(attachments)
      .where(after === null ? undefined : gt(attachments.id, after))
      .orderBy(asc(attachments.id))
      .limit(limit);
    return rows.map((r) => r.id);
  }

  async recordUsage(
    { used, unused }: { used: string[]; unused: string[] },
    at: Date,
  ): Promise<void> {
    await keepAttachments(this.db, used);
    await this.db
      .update(attachments)
      .set({ unusedSince: at })
      .where(and(inArray(attachments.id, unused), isNull(attachments.unusedSince)));
  }

  async deleteUnused(ids: string[], since: Date, at: Date): Promise<number> {
    return this.db.transaction(async (tx) => {
      const due = await tx
        .select({ id: attachments.id, storageKey: attachments.storageKey })
        .from(attachments)
        .where(
          and(
            inArray(attachments.id, ids),
            lte(attachments.unusedSince, since),
            or(
              notInArray(attachments.contentType, [...READABLE_CONTENT_TYPES]),
              isNotNull(attachments.contentReadAt),
            ),
          ),
        )
        .orderBy(asc(attachments.id))
        .for('update');
      if (due.length === 0) return 0;
      const dueIds = due.map((r) => r.id);
      const variants = await tx
        .delete(attachmentVariants)
        .where(inArray(attachmentVariants.attachmentId, dueIds))
        .returning({ storageKey: attachmentVariants.storageKey });
      const previews = await tx
        .delete(attachmentPreviews)
        .where(inArray(attachmentPreviews.attachmentId, dueIds))
        .returning({
          pdf: attachmentPreviews.pdfStorageKey,
          cover: attachmentPreviews.coverStorageKey,
        });
      await tx.delete(attachments).where(inArray(attachments.id, dueIds));
      const keys = [
        ...[...due, ...variants].map((r) => r.storageKey),
        ...previews.flatMap(({ pdf, cover }) => [pdf, cover]).filter((key) => key !== null),
      ];
      for (const key of keys) await reserveCleanup(tx, key, at);
      await tx
        .insert(outboxEvents)
        .values(dueIds.map((id) => outboxRow({ type: 'attachment.deleted', attachmentId: id })));
      return due.length;
    });
  }
}
