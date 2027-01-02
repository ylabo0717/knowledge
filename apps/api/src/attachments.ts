import { createHash } from 'node:crypto';
import {
  type attachmentDetail,
  type attachment as attachmentSchema,
  IMAGE_MAX_BYTES,
  type ImageEditing,
  MIB,
} from '@knowledge/contract';
import {
  type Attachment,
  type AttachmentContent,
  attachmentPath,
  authenticateUploadSecret,
  contentIsTruncated,
  findImageEditing,
  getAttachment,
  issueUploadSecret,
  type PreviewState,
  readAttachmentText,
  siteSettings,
  uploadAttachment,
  type Viewer,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireScope, requireSession, requireToken, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { UPLOAD_URL_PREFIX } from './fair-queue.js';

const GIB = 1024 * MIB;

/** 保存する中身の SHA-256（16 進数の小文字）。中核は暗号の実装を持たないので、ここで計算して渡す */
const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

function toAttachmentOutput(attachment: Attachment): z.input<typeof attachmentSchema> {
  return {
    id: attachment.id,
    filename: attachment.filename,
    contentType: attachment.contentType,
    size: attachment.size,
    url: attachmentPath(attachment),
  };
}

type ReadContent = Extract<AttachmentContent, { status: 'read' }>;

function toReadOutput(attachment: Attachment, content: ReadContent) {
  return {
    status: 'read' as const,
    hasText: content.textLength > 0,
    truncated: contentIsTruncated(content.textLength),
    pdf: content.pdf && {
      pageCount: content.pdf.pageCount,
      coverUrl: `${attachmentPath(attachment)}?variant=cover`,
      coverWidth: content.pdf.cover.width,
      coverHeight: content.pdf.cover.height,
    },
  };
}

function toPreviewOutput(
  attachment: Attachment,
  preview: PreviewState | null,
): z.input<typeof attachmentDetail>['preview'] {
  if (preview?.status !== 'ready') return preview;
  return {
    status: 'ready',
    pdfUrl: `${attachmentPath(attachment)}?variant=pdf`,
    pageCount: preview.pageCount,
    coverUrl: `${attachmentPath(attachment)}?variant=cover`,
    coverWidth: preview.cover.width,
    coverHeight: preview.cover.height,
  };
}

/**
 * 添付ファイルの手続き。ファイル本体を返す GET /files/{id}/{ファイル名} は
 * JSON の API ではないので、ここではなく files.ts に置く
 */
export function attachmentsRouter(deps: AppDeps) {
  const upload = async (
    viewer: Viewer,
    file: File,
    editing: (ImageEditing & { sourceId: string }) | undefined,
    errors: {
      UNSUPPORTED_MEDIA_TYPE: () => Error;
      HEIC_NOT_SUPPORTED: () => Error;
      PAYLOAD_TOO_LARGE: (options: { data: { fileMaxMib: number } }) => Error;
      UPLOAD_QUOTA_EXCEEDED: (options: {
        data: { uploadQuotaGib: number; usedBytes: number };
      }) => Error;
    },
  ) => {
    const { sourceId, ...edit } = editing ?? {};
    const { fileMaxMib, uploadQuotaGib } = await siteSettings(deps);
    const result = await uploadAttachment(
      deps,
      viewer,
      {
        filename: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
        ...(sourceId !== undefined && { editing: { sourceId, edit } }),
      },
      sha256,
      // 1 件の上限は種類で変わるので、中身で種類を見分けたあとに中核が確かめる。超えたことは 400 ではなく 413 で知らせる。
      // 1 人の合計の上限（total）は種類によらず、超えたことは 409 で知らせる
      {
        image: IMAGE_MAX_BYTES,
        file: fileMaxMib * MIB,
        total: uploadQuotaGib === null ? null : uploadQuotaGib * GIB,
      },
    );
    if (result.kind === 'unsupported_type') throw errors.UNSUPPORTED_MEDIA_TYPE();
    if (result.kind === 'heic_photo') throw errors.HEIC_NOT_SUPPORTED();
    if (result.kind === 'too_large') throw errors.PAYLOAD_TOO_LARGE({ data: { fileMaxMib } });
    if (result.kind === 'over_quota') {
      throw errors.UPLOAD_QUOTA_EXCEEDED({
        data: { uploadQuotaGib: result.limit / GIB, usedBytes: result.usedBytes },
      });
    }
    return toAttachmentOutput(result.attachment);
  };

  return {
    upload: os.attachments.upload
      .use(signedIn(deps))
      .use(requireScope)
      .handler(({ input: { file, editing }, context, errors }) =>
        upload(context.viewer, file, editing, errors),
      ),
    editing: os.attachments.editing
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ input: { id }, context }) => {
        const found = await findImageEditing(deps, context.viewer, id);
        // 保存したのは、アップロードのときに契約で確かめた形。応答でも確かめる
        return {
          editing: found && {
            ...(found.edit as ImageEditing),
            sourceUrl: attachmentPath(found.source),
          },
        };
      }),
    createUploadUrl: os.attachments.createUploadUrl
      .use(signedIn(deps))
      .use(requireToken)
      .use(requireScope)
      .handler(async ({ context }) => {
        const [{ secret, expiresAt }, { fileMaxMib }] = await Promise.all([
          issueUploadSecret(deps, context.viewer),
          siteSettings(deps),
        ]);
        return {
          url: `${deps.webOrigin}${UPLOAD_URL_PREFIX}${secret}`,
          expiresAt: expiresAt.toISOString(),
          fileMaxMib,
        };
      }),
    uploadToUrl: os.attachments.uploadToUrl.handler(async ({ input: { secret, file }, errors }) => {
      const viewer = await authenticateUploadSecret(deps, secret);
      if (viewer === null) throw errors.UPLOAD_URL_NOT_FOUND();
      return upload(viewer, file, undefined, errors);
    }),
    get: os.attachments.get
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ input: { id }, context, errors }) => {
        const found = await getAttachment(deps, context.viewer, id);
        if (found === null) throw errors.ATTACHMENT_NOT_FOUND();
        return {
          ...toAttachmentOutput(found.attachment),
          dimensions: found.attachment.imageSize,
          content:
            found.content?.status === 'read'
              ? toReadOutput(found.attachment, found.content)
              : found.content,
          preview: toPreviewOutput(found.attachment, found.preview),
        };
      }),
    text: os.attachments.text
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ input: { id, offset, limit }, context, errors }) => {
        const found = await readAttachmentText(deps, context.viewer, id, { offset, limit });
        if (found === null) throw errors.ATTACHMENT_NOT_FOUND();
        const { attachment, content, text } = found;
        const end = offset + limit;
        return {
          ...toAttachmentOutput(attachment),
          content:
            content?.status === 'read'
              ? {
                  ...toReadOutput(attachment, content),
                  text: text ?? '',
                  nextOffset: end < content.textLength ? end : null,
                }
              : content,
        };
      }),
  };
}
