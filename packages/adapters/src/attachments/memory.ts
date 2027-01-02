import {
  type Attachment,
  type AttachmentContent,
  type AttachmentContentResult,
  type AttachmentRepository,
  type AttachmentUsage,
  type AttachmentWriter,
  attachmentKind,
  type BodyFile,
  type DomainEvent,
  type ImageEditing,
  isPreviewable,
  isReadableContentType,
  type PreviewState,
  type StoredImage,
  smallImageWidth,
  writerLookup,
} from '@knowledge/core';
import { MemoryStorageCleanupRepository } from '../storage-cleanups/memory.js';
import { MemoryUserRepository } from '../users/memory.js';

type PreviewResult = Exclude<PreviewState, { status: 'pending' }>;

/** 変換した PDF とその表紙の、保存先のキー */
const previewKeys = (preview: PreviewResult): string[] =>
  preview.status === 'ready' ? [preview.pdfStorageKey, preview.cover.storageKey] : [];

/** メモリーに持つ添付ファイルの情報。テストや手元の試行で使う */
export class MemoryAttachmentRepository implements AttachmentRepository {
  private readonly rows = new Map<string, Attachment>();
  private readonly contents = new Map<string, AttachmentContentResult>();
  private readonly previews = new Map<string, PreviewResult>();
  /** 小さくした写真。本体のまま送ると決めたものは null */
  private readonly smallImages = new Map<string, StoredImage | null>();
  /** 書く画面で編集した画像の、もとの画像と編集 */
  private readonly edits = new Map<string, ImageEditing>();
  /** 後ろへ回したファイルの ID と、最後に回した日時 */
  private readonly postponedContents = new Map<string, Date>();
  private readonly postponedPreviews = new Map<string, Date>();
  /** 中身を読むことと、変換に失敗した回数 */
  private readonly contentFailures = new Map<string, number>();
  private readonly previewFailures = new Map<string, number>();

  /**
   * events は記録したイベントの列で、MemoryEventOutbox と共有できる（MemoryNoteRepository の events を渡すなど）。
   * storageCleanups は本体の予約で、MemoryUserRepository と共有できる。人の名前と状態は、読むときに users から引く
   */
  constructor(
    readonly events: DomainEvent[] = [],
    readonly storageCleanups = new MemoryStorageCleanupRepository(),
    private readonly users = new MemoryUserRepository(),
  ) {}

  async create(attachment: Attachment, edit: ImageEditing | null = null): Promise<boolean> {
    if (!this.storageCleanups.take(attachment.storageKey)) return false;
    this.rows.set(attachment.id, { ...attachment });
    if (edit !== null && this.rows.get(edit.sourceId)?.uploaderId === attachment.uploaderId) {
      this.edits.set(attachment.id, { ...edit });
      this.storageCleanups.unusedSince.delete(edit.sourceId);
    }
    return true;
  }

  async findEdit(id: string): Promise<ImageEditing | null> {
    return this.edits.get(id) ?? null;
  }

  async editSourcesAmong(ids: string[]): Promise<string[]> {
    const sources = new Set([...this.edits.values()].map(({ sourceId }) => sourceId));
    return ids.filter((id) => sources.has(id));
  }

  async usesStorageKey(storageKey: string): Promise<boolean> {
    return (
      [...this.rows.values()].some((a) => a.storageKey === storageKey) ||
      [...this.previews.values()].flatMap(previewKeys).includes(storageKey) ||
      [...this.smallImages.values()].some((small) => small?.storageKey === storageKey)
    );
  }

  async findById(id: string): Promise<Attachment | null> {
    const row = this.rows.get(id);
    return row ? { ...row } : null;
  }

  async findUploaded(writers: AttachmentWriter[]): Promise<BodyFile[]> {
    const hasWritten = writerLookup(writers);
    return [...this.rows.values()].flatMap((a) =>
      hasWritten({ attachmentId: a.id, writerId: a.uploaderId })
        ? [
            {
              attachmentId: a.id,
              kind: attachmentKind(a.contentType),
              imageSize: a.imageSize,
              smallWidth: smallImageWidth(a),
            },
          ]
        : [],
    );
  }

  async contentCounts(uploaderId: string, since: Date) {
    const counts = { pending: 0, unreadable: 0, read: 0 };
    for (const file of this.rows.values()) {
      if (
        file.uploaderId !== uploaderId ||
        file.createdAt < since ||
        !isReadableContentType(file.contentType)
      )
        continue;
      const content = this.contents.get(file.id);
      if (!content) counts.pending++;
      else if (content.status === 'unreadable' || !content.text) counts.unreadable++;
      else counts.read++;
    }
    return counts;
  }

  async listPendingContents(limit: number): Promise<Attachment[]> {
    return this.pending(
      limit,
      this.postponedContents,
      (a) => isReadableContentType(a.contentType) && !this.contents.has(a.id),
    );
  }

  async postponeContent(id: string, at: Date): Promise<void> {
    if (this.rows.has(id)) this.postponedContents.set(id, at);
  }

  async countContentFailure(id: string): Promise<number> {
    return this.countFailure(this.contentFailures, id);
  }

  async listPendingPreviews(limit: number): Promise<Attachment[]> {
    return this.pending(
      limit,
      this.postponedPreviews,
      (a) => isPreviewable(a.contentType) && !this.previews.has(a.id),
    );
  }

  async postponePreview(id: string, at: Date): Promise<void> {
    if (this.rows.has(id)) this.postponedPreviews.set(id, at);
  }

  async countPreviewFailure(id: string): Promise<number> {
    return this.countFailure(this.previewFailures, id);
  }

  private countFailure(failures: Map<string, number>, id: string): number {
    if (!this.rows.has(id)) return 0;
    const count = (failures.get(id) ?? 0) + 1;
    failures.set(id, count);
    return count;
  }

  private pending(
    limit: number,
    postponed: Map<string, Date>,
    matches: (attachment: Attachment) => boolean,
  ): Attachment[] {
    const postponedAt = (a: Attachment) => postponed.get(a.id)?.getTime() ?? -1;
    return [...this.rows.values()]
      .filter(matches)
      .sort(
        (a, b) =>
          postponedAt(a) - postponedAt(b) ||
          a.createdAt.getTime() - b.createdAt.getTime() ||
          (a.id < b.id ? -1 : 1),
      )
      .slice(0, limit)
      .map((a) => ({ ...a }));
  }

  async saveContent(id: string, result: AttachmentContentResult, _at: Date): Promise<void> {
    if (!this.isReadable(id)) return;
    this.contents.set(id, structuredClone(result));
    if (result.status === 'read')
      this.events.push({ type: 'attachment.content_read', attachmentId: id });
  }

  async findContent(id: string): Promise<AttachmentContent | null> {
    if (!this.isReadable(id)) return null;
    const result = this.contents.get(id);
    if (result === undefined) return { status: 'pending' };
    if (result.status === 'unreadable') return { status: 'unreadable' };
    return {
      status: 'read',
      textLength: Array.from(result.text).length,
      pdf: structuredClone(result.pdf),
    };
  }

  async findText(id: string, range?: { offset: number; limit: number }): Promise<string | null> {
    const result = this.contents.get(id);
    if (result?.status !== 'read') return null;
    if (range === undefined) return result.text;
    return Array.from(result.text)
      .slice(range.offset, range.offset + range.limit)
      .join('');
  }

  private isReadable(id: string): boolean {
    const row = this.rows.get(id);
    return row !== undefined && isReadableContentType(row.contentType);
  }

  async savePreview(id: string, result: PreviewResult, _at: Date): Promise<boolean> {
    if (!isPreviewable(this.rows.get(id)?.contentType ?? '')) return false;
    if (this.previews.has(id)) return false;
    if (!previewKeys(result).every((key) => this.storageCleanups.take(key))) return false;
    this.previews.set(id, structuredClone(result));
    return true;
  }

  async findPreview(id: string): Promise<PreviewState | null> {
    if (!isPreviewable(this.rows.get(id)?.contentType ?? '')) return null;
    const result = this.previews.get(id);
    return result ? structuredClone(result) : { status: 'pending' };
  }

  async listPendingSmallImages(limit: number): Promise<Attachment[]> {
    return this.pending(
      limit,
      this.postponedPreviews,
      (a) => smallImageWidth(a) !== null && !this.smallImages.has(a.id),
    );
  }

  async saveSmallImage(id: string, image: StoredImage | null, _at: Date): Promise<boolean> {
    const row = this.rows.get(id);
    if (row === undefined || smallImageWidth(row) === null) return false;
    if (this.smallImages.has(id)) return false;
    if (image !== null && !this.storageCleanups.take(image.storageKey)) return false;
    this.smallImages.set(id, structuredClone(image));
    return true;
  }

  async findSmallImage(id: string): Promise<StoredImage | null> {
    return structuredClone(this.smallImages.get(id) ?? null);
  }

  async uploadedBytes(uploaderId: string): Promise<number> {
    return this.totals((a) => a.uploaderId === uploaderId).bytes;
  }

  async usage(limit: number): Promise<AttachmentUsage> {
    const ids = new Set([...this.rows.values()].map((a) => a.uploaderId));
    const uploaders: AttachmentUsage['uploaders'] = [];
    for (const uploaderId of ids) {
      const user = this.users.owner(uploaderId);
      if (user === null) continue;
      uploaders.push({ user, ...this.totals((a) => a.uploaderId === uploaderId) });
    }
    uploaders.sort((a, b) => b.bytes - a.bytes || (a.user.handle < b.user.handle ? -1 : 1));
    return { ...this.totals(() => true), uploaders: uploaders.slice(0, limit) };
  }

  private totals(counts: (attachment: Attachment) => boolean) {
    const sizes = [...this.rows.values()].filter(counts).map((a) => {
      const edit = this.edits.get(a.id);
      return a.size + (edit ? JSON.stringify(edit.edit).length : 0);
    });
    return { files: sizes.length, bytes: sizes.reduce((sum, size) => sum + size, 0) };
  }

  async listIds(after: string | null, limit: number): Promise<string[]> {
    return [...this.rows.keys()]
      .filter((id) => after === null || id > after)
      .sort()
      .slice(0, limit);
  }

  async recordUsage(
    { used, unused }: { used: string[]; unused: string[] },
    at: Date,
  ): Promise<void> {
    for (const id of used) this.storageCleanups.unusedSince.delete(id);
    for (const id of unused)
      if (!this.storageCleanups.unusedSince.has(id)) this.storageCleanups.unusedSince.set(id, at);
  }

  async deleteUnused(ids: string[], since: Date, at: Date): Promise<number> {
    let deleted = 0;
    for (const id of ids) {
      const row = this.rows.get(id);
      const unusedSince = this.storageCleanups.unusedSince.get(id);
      if (row === undefined || unusedSince === undefined || unusedSince > since) continue;
      const content = this.contents.get(id);
      if (isReadableContentType(row.contentType) && content === undefined) continue;
      const preview = this.previews.get(id);
      const small = this.smallImages.get(id);
      this.rows.delete(id);
      this.contents.delete(id);
      this.previews.delete(id);
      this.smallImages.delete(id);
      this.edits.delete(id);
      this.postponedContents.delete(id);
      this.postponedPreviews.delete(id);
      this.contentFailures.delete(id);
      this.previewFailures.delete(id);
      this.storageCleanups.unusedSince.delete(id);
      await this.storageCleanups.reserve(row.storageKey, at);
      if (content?.status === 'read' && content.pdf !== null) {
        await this.storageCleanups.reserve(content.pdf.cover.storageKey, at);
      }
      for (const key of preview ? previewKeys(preview) : []) {
        await this.storageCleanups.reserve(key, at);
      }
      if (small) await this.storageCleanups.reserve(small.storageKey, at);
      this.events.push({ type: 'attachment.deleted', attachmentId: id });
      deleted++;
    }
    return deleted;
  }
}
