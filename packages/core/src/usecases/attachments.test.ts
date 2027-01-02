import { describe, expect, it } from 'vitest';
import {
  type Attachment,
  type AttachmentContentResult,
  CONTENT_TEXT_MAX,
  isReadableContentType,
  type PreviewState,
} from '../domain/attachment.js';
import { PIECE_BYTES } from '../domain/file-body.js';
import type { SessionViewer, Viewer } from '../domain/note.js';
import {
  type AttachmentRepository,
  type CommentRepository,
  type ContentReader,
  FileServerUnreachableError,
  type NoteRepository,
  type ObjectStorage,
  type OfficeConverter,
} from '../ports/index.js';
import {
  type AttachmentVariant,
  convertPendingOfficeFiles,
  getAttachment,
  readAttachment,
  readAttachmentText,
  readPendingContents,
  shrinkPendingImages,
  uploadAttachment,
} from './attachments.js';
import { memorySettingGroup } from './memory-setting-group.js';

const now = new Date('2026-11-28T10:00:00+09:00');
const ascii = (text: string) => Array.from(text, (c) => c.charCodeAt(0));
/** 中身が長さ length の、type の PNG のチャンク（CRC は 0） */
const pngChunk = (type: string, length = 0) => [
  0,
  0,
  0,
  length,
  ...ascii(type),
  ...Array(length + 4).fill(0),
];
/** 署名・IHDR・IEND だけの PNG */
const png = Uint8Array.from([
  0x89,
  ...ascii('PNG\r\n\x1a\n'),
  // 幅 3・高さ 2
  ...pngChunk('IHDR', 13).with(11, 3).with(15, 2),
  ...pngChunk('IEND'),
]);
/** 印 marker と中身 payload の JPEG のセグメント */
const jpegSegment = (marker: number, payload: string) => [
  0xff,
  marker,
  0,
  payload.length + 2,
  ...ascii(payload),
];
/** JPEG の画像のデータ（量子化表・フレーム・スキャン）と EOI */
const jpegImage = [
  ...jpegSegment(0xdb, `\0${'\x01'.repeat(64)}`),
  ...jpegSegment(0xc0, '\x08\0\x10\0\x10\x01\x01\x11\0'),
  ...jpegSegment(0xda, '\x01\x01\0\0\x3f\0'),
  0x12,
  0x34,
  0xff,
  0xd9,
];
/** 位置情報（GPS の IFD に緯度の向き）を持つ Exif の APP1 */
const gpsExif = jpegSegment(
  0xe1,
  'Exif\0\0MM\0\x2a\0\0\0\x08\0\x01\x88\x25\0\x04\0\0\0\x01\0\0\0\x1a\0\0\0\0' +
    '\0\x01\0\x01\0\x02\0\0\0\x02N\0\0\0\0\0\0\0',
);
/** 種類ごとの大きさの上限。試すために小さくする */
const limits = { image: 1024, file: 2048, total: null };
const pdf = Uint8Array.from('%PDF-1.7\n%%EOF\n', (c) => c.charCodeAt(0));
/** API が渡す SHA-256 の代わり。中身をそのまま 16 進数にするので、どの中身から計算したかが分かる */
const sha256 = (bytes: Uint8Array) =>
  Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');

const alice: SessionViewer = { kind: 'session', userId: 'u-alice', role: 'member' };
const bob: SessionViewer = { kind: 'session', userId: 'u-bob', role: 'member' };
const admin: SessionViewer = { kind: 'session', userId: 'u-admin', role: 'admin' };
const aliceAgent: Viewer = {
  kind: 'token',
  userId: 'u-alice',
  tokenId: 't-1',
  scopes: ['notes:write'],
};

/**
 * 添付ファイルの情報とストレージをメモリーに持つ依存。listedFor にある組（ファイルの ID と読む人）だけ、
 * そのファイルを使うノートが読む人に並ぶとする
 */
function setup(listedFor: [attachmentId: string, readableBy: string][] = []) {
  const rows = new Map<string, Attachment>();
  const objects = new Map<string, { body: Uint8Array; contentType: string }>();
  const asked: [attachmentId: string, uploaderId: string, readableBy: string][] = [];
  const unused = async (): Promise<never> => {
    throw new Error('添付ファイルの操作では使わない');
  };
  const contents = new Map<string, AttachmentContentResult>();
  const previews = new Map<string, Exclude<PreviewState, { status: 'pending' }>>();
  const reserved = new Map<string, Date>();
  const postponed = { content: new Map<string, Date>(), preview: new Map<string, Date>() };
  const failures = { content: new Map<string, number>(), preview: new Map<string, number>() };
  const countFailure = (counts: Map<string, number>) => async (id: string) => {
    const count = (counts.get(id) ?? 0) + 1;
    counts.set(id, count);
    return count;
  };
  /** 後ろへ回したものを、そうでないもののあとに並べる */
  const inOrder = (pending: Attachment[], after: Map<string, Date>) =>
    pending.toSorted(
      (a, b) => (after.get(a.id)?.getTime() ?? 0) - (after.get(b.id)?.getTime() ?? 0),
    );
  const isOffice = (a: Attachment) => a.contentType === 'application/msword';
  const attachments: AttachmentRepository = {
    create: async (a) => {
      rows.set(a.id, a);
      return true;
    },
    findEdit: unused,
    editSourcesAmong: unused,
    usesStorageKey: unused,
    findById: async (id) => rows.get(id) ?? null,
    findUploaded: unused,
    contentCounts: unused,
    listPendingContents: async (limit) =>
      inOrder(
        [...rows.values()].filter(
          (a) => isReadableContentType(a.contentType) && !contents.has(a.id),
        ),
        postponed.content,
      ).slice(0, limit),
    postponeContent: async (id, at) => {
      postponed.content.set(id, at);
    },
    countContentFailure: countFailure(failures.content),
    uploadedBytes: async (uploaderId) =>
      [...rows.values()]
        .filter((a) => a.uploaderId === uploaderId)
        .reduce((sum, a) => sum + a.size, 0),
    usage: unused,
    listIds: unused,
    recordUsage: unused,
    deleteUnused: unused,
    saveContent: async (id, result) => {
      contents.set(id, result);
    },
    findContent: async (id) => {
      const a = rows.get(id);
      if (a === undefined || !isReadableContentType(a.contentType)) return null;
      const result = contents.get(id);
      if (result?.status !== 'read') return result ?? { status: 'pending' };
      const { text, ...rest } = result;
      return { ...rest, textLength: text.length };
    },
    findText: async (id, range) => {
      const result = contents.get(id);
      if (result?.status !== 'read') return null;
      return range ? result.text.slice(range.offset, range.offset + range.limit) : result.text;
    },
    listPendingPreviews: async (limit) =>
      inOrder(
        [...rows.values()].filter((a) => isOffice(a) && !previews.has(a.id)),
        postponed.preview,
      ).slice(0, limit),
    postponePreview: async (id, at) => {
      postponed.preview.set(id, at);
    },
    countPreviewFailure: countFailure(failures.preview),
    savePreview: async (id, result) => {
      previews.set(id, result);
      return true;
    },
    findPreview: async (id) => {
      const a = rows.get(id);
      if (a === undefined || !isOffice(a)) return null;
      return previews.get(id) ?? { status: 'pending' };
    },
    // 小さくした写真は small-images.oracle.test.ts で確かめる
    listPendingSmallImages: unused,
    saveSmallImage: unused,
    findSmallImage: unused,
  };
  /** ストレージから一部だけ読んだところ */
  const spans: [number, number][] = [];
  const storage: ObjectStorage = {
    put: async (key, body, contentType) => {
      objects.set(key, { body, contentType });
      return { key, size: body.byteLength, contentType };
    },
    get: async (key, span) => {
      const stored = objects.get(key);
      if (stored === undefined) return null;
      if (span === undefined) return stored;
      spans.push([span.start, span.end]);
      return { ...stored, body: stored.body.slice(span.start, span.end + 1) };
    },
    head: async (key) => {
      const stored = objects.get(key);
      return stored ? { key, size: stored.body.length, contentType: stored.contentType } : null;
    },
    delete: unused,
  };
  const notes = {
    isAttachmentListedFor: async (
      { id, uploaderId }: Pick<Attachment, 'id' | 'uploaderId'>,
      readableBy: string,
    ) => {
      asked.push([id, uploaderId, readableBy]);
      return listedFor.some(([a, r]) => a === id && r === readableBy);
    },
  } as Pick<NoteRepository, 'isAttachmentListedFor'> as NoteRepository;
  // コメントからファイルを読める場合は API のテストで確かめる。ここではどのコメントも使っていない
  const comments = { noteIdsUsingAttachment: async () => [] } as Pick<
    CommentRepository,
    'noteIdsUsingAttachment'
  > as CommentRepository;
  const { settingGroups, state: siteGuide } = memorySettingGroup<'siteGuide'>('siteGuide', null);
  let seq = 0;
  const deps = {
    attachments,
    storage,
    notes,
    comments,
    settingGroups,
    peerReviews: { listSharing: async () => [], usedAttachmentIds: async () => [] },
    storageCleanups: {
      reserve: async (key: string, dueAt: Date) => {
        reserved.set(key, dueAt);
      },
      claimDue: unused,
      release: unused,
    },
    ids: { newId: () => `a-${++seq}` },
    clock: { now: () => now },
  };
  return { deps, siteGuide, rows, objects, asked, contents, previews, reserved, spans };
}

/** viewer が読んだファイルと、その中身のすべて */
async function contentFor(
  s: ReturnType<typeof setup>,
  viewer: Viewer,
  id: string,
  variant?: AttachmentVariant,
) {
  const file = await readAttachment(s.deps, viewer, id, variant);
  if (file === null) return null;
  const body: number[] = [];
  for await (const piece of file.body.pieces()) body.push(...piece);
  expect(file.body.size).toBe(body.length);
  return { ...file, body: Uint8Array.from(body) };
}

describe('uploadAttachment', () => {
  it('中身で種類を見分けて本体をストレージに置き、アップロードした人・元のファイル名・置いた中身の大きさ・SHA-256・縦横を記録する', async () => {
    const s = setup();
    const result = await uploadAttachment(
      s.deps,
      alice,
      { filename: '図.txt', bytes: png },
      sha256,
      limits,
    );

    const expected: Attachment = {
      id: 'a-1',
      uploaderId: 'u-alice',
      storageKey: 'attachments/a-1',
      filename: '図.txt',
      contentType: 'image/png',
      size: png.byteLength,
      sha256: sha256(png),
      imageSize: { width: 3, height: 2 },
      createdAt: now,
    };
    expect(result).toEqual({ kind: 'uploaded', attachment: expected });
    expect(s.rows.get('a-1')).toEqual(expected);
    expect(s.objects.get('attachments/a-1')).toEqual({ body: png, contentType: 'image/png' });
  });

  it('トークン（AI）からのアップロードは、トークンの持ち主がアップロードした人になる', async () => {
    const s = setup();
    const result = await uploadAttachment(
      s.deps,
      aliceAgent,
      { filename: 'a.png', bytes: png },
      sha256,
      limits,
    );
    expect(result).toMatchObject({ kind: 'uploaded', attachment: { uploaderId: 'u-alice' } });
  });

  it('置くと 1 人の合計の上限を超えるファイルは、何も置かずに断る。ほかの人の分は数えない', async () => {
    const s = setup();
    const total = pdf.byteLength * 2 + png.byteLength;
    const send = (viewer: Viewer, bytes: Uint8Array) =>
      uploadAttachment(s.deps, viewer, { filename: 'a', bytes }, sha256, { ...limits, total });
    for (const bytes of [pdf, pdf]) expect((await send(alice, bytes)).kind).toBe('uploaded');
    for (const bytes of [pdf, pdf]) expect((await send(bob, bytes)).kind).toBe('uploaded');
    // ちょうど上限までは置ける
    expect((await send(alice, png)).kind).toBe('uploaded');
    const stored = s.objects.size;
    expect(await send(alice, png)).toEqual({ kind: 'over_quota', usedBytes: total, limit: total });
    expect(s.objects.size).toBe(stored);
  });

  it('添えた編集の大きさも足して、1 人の合計の上限を超えるかを決める', async () => {
    const s = setup();
    const editing = { sourceId: 'a-0', edit: { text: '要確認' } };
    const size = png.byteLength + JSON.stringify(editing.edit).length;
    const send = (total: number) =>
      uploadAttachment(s.deps, alice, { filename: 'a.png', bytes: png, editing }, sha256, {
        ...limits,
        total,
      });
    expect(await send(size - 1)).toEqual({ kind: 'over_quota', usedBytes: 0, limit: size - 1 });
    expect(s.objects.size).toBe(0);
    // ちょうど上限までは置ける
    expect((await send(size)).kind).toBe('uploaded');
  });

  it('画像の位置情報（Exif）を除いてから置き、大きさと SHA-256 は置いた中身のものを記録する', async () => {
    const s = setup();
    const result = await uploadAttachment(
      s.deps,
      alice,
      {
        filename: 'photo.jpg',
        bytes: Uint8Array.from([0xff, 0xd8, ...gpsExif, ...jpegImage]),
      },
      sha256,
      limits,
    );

    const stored = Uint8Array.from([0xff, 0xd8, ...jpegImage]);
    expect(s.objects.get('attachments/a-1')).toEqual({ body: stored, contentType: 'image/jpeg' });
    expect(result).toMatchObject({
      kind: 'uploaded',
      attachment: { contentType: 'image/jpeg', size: stored.byteLength, sha256: sha256(stored) },
    });
    expect(s.rows.get('a-1')).toMatchObject({ size: stored.byteLength, sha256: sha256(stored) });
  });

  it('画像でないファイル（PDF・Office・テキスト）は中身をそのまま置き、見分けた種類を記録する', async () => {
    const s = setup();
    const text = Uint8Array.from([0x82, 0xa0, 0x2c, 0x0d, 0x0a]);
    expect(
      await uploadAttachment(s.deps, alice, { filename: '資料.pdf', bytes: pdf }, sha256, limits),
    ).toMatchObject({ kind: 'uploaded', attachment: { contentType: 'application/pdf' } });
    expect(
      await uploadAttachment(s.deps, alice, { filename: '表.csv', bytes: text }, sha256, limits),
    ).toMatchObject({
      kind: 'uploaded',
      attachment: { contentType: 'text/plain', size: text.byteLength, sha256: sha256(text) },
    });
    expect(s.objects.get('attachments/a-1')).toEqual({ body: pdf, contentType: 'application/pdf' });
    expect(s.objects.get('attachments/a-2')).toEqual({ body: text, contentType: 'text/plain' });
  });

  it('見分けた種類の上限を超えれば too_large を返し、何も置かず記録もしない。画像の上限はそれ以外より小さい', async () => {
    const s = setup();
    const padded = (head: Uint8Array, size: number) => {
      const out = new Uint8Array(size).fill(0x20);
      out.set(head);
      return out;
    };
    const bigPng = Uint8Array.from([...png, ...Array(limits.image + 1 - png.byteLength).fill(0)]);
    expect(
      await uploadAttachment(s.deps, alice, { filename: 'a.png', bytes: bigPng }, sha256, limits),
    ).toEqual({ kind: 'too_large' });
    expect(
      await uploadAttachment(
        s.deps,
        alice,
        { filename: 'b.pdf', bytes: padded(pdf, limits.file + 1) },
        sha256,
        limits,
      ),
    ).toEqual({ kind: 'too_large' });
    expect(s.rows.size).toBe(0);
    expect(s.objects.size).toBe(0);

    expect(
      await uploadAttachment(
        s.deps,
        alice,
        { filename: 'c.pdf', bytes: padded(pdf, limits.file) },
        sha256,
        limits,
      ),
    ).toMatchObject({ kind: 'uploaded', attachment: { size: limits.file } });
  });

  it('受け付ける種類でなければ unsupported_type を返し、何も置かず記録もしない', async () => {
    const s = setup();
    const exe = Uint8Array.from([0x4d, 0x5a, 0x90, 0, 3, 0]);
    expect(
      await uploadAttachment(s.deps, alice, { filename: 'a.exe', bytes: exe }, sha256, limits),
    ).toEqual({
      kind: 'unsupported_type',
    });
    expect(s.rows.size).toBe(0);
    expect(s.objects.size).toBe(0);
  });

  it('HEIC の写真は heic_photo を返し、何も置かず記録もしない', async () => {
    const heic = Uint8Array.from([0, 0, 0, 24, ...ascii('ftypheic\0\0\0\0mif1heic')]);
    const s = setup();
    expect(
      await uploadAttachment(s.deps, alice, { filename: 'a.heic', bytes: heic }, sha256, limits),
    ).toEqual({ kind: 'heic_photo' });
    expect(s.rows.size).toBe(0);
    expect(s.objects.size).toBe(0);
  });

  it('途中で切れていてメタデータを除ききれない画像も unsupported_type を返し、何も置かず記録もしない', async () => {
    const s = setup();
    const truncated = Uint8Array.from([0xff, 0xd8, ...gpsExif, ...jpegImage.slice(0, -2)]);
    expect(
      await uploadAttachment(
        s.deps,
        alice,
        { filename: 'a.jpg', bytes: truncated },
        sha256,
        limits,
      ),
    ).toEqual({
      kind: 'unsupported_type',
    });
    expect(s.rows.size).toBe(0);
    expect(s.objects.size).toBe(0);
  });
});

describe('readAttachment', () => {
  /** alice がアップロードしたファイル */
  async function uploaded(listedFor: [string, string][] = []) {
    const s = setup(listedFor);
    const result = await uploadAttachment(
      s.deps,
      alice,
      { filename: '図.png', bytes: png },
      sha256,
      limits,
    );
    if (result.kind !== 'uploaded') throw new Error('アップロードできなかった');
    return { s, attachment: result.attachment };
  }

  it('空のファイルは、空の中身を返す。ストレージに一部は求めない', async () => {
    const s = setup();
    const file = { filename: '空.txt', bytes: new Uint8Array() };
    const result = await uploadAttachment(s.deps, alice, file, sha256, limits);
    if (result.kind !== 'uploaded') throw new Error('アップロードできなかった');
    expect((await contentFor(s, alice, result.attachment.id))?.body).toEqual(new Uint8Array());
    expect(s.spans).toEqual([]);
  });

  it('大きなファイルは、初めに 64 KiB だけ読み、求められるまで次の 1 MiB を読まない', async () => {
    const { s, attachment } = await uploaded();
    const first = 64 * 1024;
    const size = first + PIECE_BYTES + 1;
    s.rows.set(attachment.id, { ...attachment, size });
    s.objects.set(attachment.storageKey, { body: new Uint8Array(size), contentType: 'image/png' });
    const pieces = (await readAttachment(s.deps, alice, attachment.id))?.body.pieces();
    const last = first + PIECE_BYTES;
    const read = [];
    for (let i = 0; i < 4; i++) {
      const next = await pieces?.next();
      read.push([next?.value?.length, s.spans.length]);
    }
    expect(read).toEqual([
      [first, 1],
      [PIECE_BYTES, 2],
      [1, 3],
      [undefined, 3],
    ]);
    expect(s.spans).toEqual([
      [0, first - 1],
      [first, last - 1],
      [last, last],
    ]);
  });

  it('アップロードした人は、どのノートも使っていなくても読める', async () => {
    const { s, attachment } = await uploaded();
    expect(await contentFor(s, alice, attachment.id)).toEqual({
      attachment,
      contentType: 'image/png',
      body: png,
    });
    expect(await contentFor(s, aliceAgent, attachment.id)).toEqual({
      attachment,
      contentType: 'image/png',
      body: png,
    });
  });

  it('ほかの人は、アップロードした人のノートでそのファイルを使うものが自分に並ぶときだけ読める', async () => {
    const { s, attachment } = await uploaded([['a-1', 'u-bob']]);
    expect(await contentFor(s, bob, attachment.id)).toEqual({
      attachment,
      contentType: 'image/png',
      body: png,
    });
    expect(s.asked).toEqual([['a-1', 'u-alice', 'u-bob']]);
  });

  it('使うノートが自分に並ばなければ、管理者でも見つからないときと同じく null', async () => {
    const { s, attachment } = await uploaded();
    expect(await readAttachment(s.deps, bob, attachment.id)).toBeNull();
    expect(await readAttachment(s.deps, admin, attachment.id)).toBeNull();
  });

  it('上げた管理者が自分で「このサイトについて」に書き入れたファイルは、本文にある間だけ、だれでも読める。ほかの人が書き入れても読めない', async () => {
    const s = setup();
    const file = { filename: '図.png', bytes: png };
    const id = '018f0000-0000-7000-8000-000000000001';
    await uploadAttachment({ ...s.deps, ids: { newId: () => id } }, admin, file, sha256, limits);
    const readWhen = async (markdown: string, writerId: string) => {
      const ja = { markdown, html: '', updatedAt: '2026-12-27T00:00:00Z' };
      s.siteGuide.stored = { texts: { ja }, files: [{ attachmentId: id, writerId }] };
      return (await readAttachment(s.deps, bob, id)) !== null;
    };
    const image = `![図](/files/${id}/a.png)`;
    expect(await readWhen(image, 'u-other')).toBe(false);
    expect(await readWhen(image, 'u-admin')).toBe(true);
    expect(await readWhen('本文から外した', 'u-admin')).toBe(false);
  });

  it('ないファイルは null', async () => {
    const s = setup();
    expect(await readAttachment(s.deps, alice, 'a-404')).toBeNull();
  });
});

describe('添付ファイルの中身', () => {
  const cover = Uint8Array.from([0x52, 0x49, 0x46, 0x46]);
  /** 読めれば 2 ページの PDF として読む。broken を含む中身は読めない */
  const reader = (calls: Uint8Array[] = []): ContentReader => ({
    read: async (bytes) => {
      calls.push(bytes);
      if (String.fromCharCode(...bytes).includes('broken')) return null;
      if (String.fromCharCode(...bytes).includes('throws')) throw new Error('読めなかった');
      return {
        text: '1 ページ目\n\n2 ページ目',
        pdf: { pageCount: 2, cover: { bytes: cover, width: 480, height: 679 } },
      };
    },
  });
  const upload = async (s: ReturnType<typeof setup>, filename: string, body: string) => {
    const result = await uploadAttachment(
      s.deps,
      alice,
      { filename, bytes: Uint8Array.from(body, (c) => c.charCodeAt(0)) },
      sha256,
      limits,
    );
    if (result.kind !== 'uploaded') throw new Error('アップロードできなかった');
    return result.attachment;
  };

  it('まだ読んでいない PDF だけを読み、表紙を本体のキーの下に置いて、ページ数・テキスト・表紙を記録する', async () => {
    const s = setup();
    const doc = await upload(s, '資料.pdf', '%PDF-1.7\n');
    await upload(s, '図.png', String.fromCharCode(...png));
    const calls: Uint8Array[] = [];

    expect(await readPendingContents({ ...s.deps, contents: reader(calls) })).toBe(1);
    expect(calls).toHaveLength(1);
    expect(s.objects.get('attachment-variants/a-1/pdf-cover.webp')).toEqual({
      body: cover,
      contentType: 'image/webp',
    });
    const read = {
      status: 'read',
      textLength: 14,
      pdf: {
        pageCount: 2,
        cover: {
          storageKey: 'attachment-variants/a-1/pdf-cover.webp',
          contentType: 'image/webp',
          width: 480,
          height: 679,
        },
      },
    };
    expect(await getAttachment(s.deps, alice, doc.id)).toEqual({
      attachment: doc,
      content: read,
      preview: null,
    });
    expect(await readAttachmentText(s.deps, alice, doc.id, { offset: 2, limit: 3 })).toEqual({
      attachment: doc,
      content: read,
      text: 'ページ',
    });

    // 読んだものは読み直さない
    expect(await readPendingContents({ ...s.deps, contents: reader(calls) })).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('PDF でないファイルは、種類を渡して読み、文字だけを記録する。表紙はない', async () => {
    const s = setup();
    const doc = await upload(s, '手順.csv', 'id,name');
    const asked: string[] = [];
    const contents: ContentReader = {
      read: async (_, contentType) => {
        asked.push(contentType);
        return { text: 'id,name', pdf: null };
      },
    };
    expect(await readPendingContents({ ...s.deps, contents })).toBe(1);
    expect(asked).toEqual(['text/plain']);
    expect((await getAttachment(s.deps, alice, doc.id))?.content).toEqual({
      status: 'read',
      textLength: 7,
      pdf: null,
    });
    expect([...s.objects.keys()]).toEqual([doc.storageKey]);
    expect(await contentFor(s, alice, doc.id, 'cover')).toBeNull();
  });

  it('長すぎる文字は、上限までを記録する', async () => {
    const s = setup();
    const doc = await upload(s, 'ログ.txt', 'log');
    const contents: ContentReader = {
      read: async () => ({ text: 'a'.repeat(CONTENT_TEXT_MAX + 1), pdf: null }),
    };
    await readPendingContents({ ...s.deps, contents });
    const content = (await getAttachment(s.deps, alice, doc.id))?.content;
    expect(content).toMatchObject({ textLength: CONTENT_TEXT_MAX });
  });

  it('読めない PDF は unreadable にして、表紙を置かず、読み直さない', async () => {
    const s = setup();
    const doc = await upload(s, '壊れた.pdf', '%PDF-1.7 broken');
    expect(await readPendingContents({ ...s.deps, contents: reader() })).toBe(1);
    expect(await getAttachment(s.deps, alice, doc.id)).toEqual({
      attachment: doc,
      content: { status: 'unreadable' },
      preview: null,
    });
    expect(s.objects.has('attachment-variants/a-1/pdf-cover.webp')).toBe(false);
    expect(await readPendingContents({ ...s.deps, contents: reader() })).toBe(0);
  });

  it('読む仕組みが失敗した PDF は unreadable にせず次の回に読み直し、後ろの PDF は続けて読む', async () => {
    const s = setup();
    const failing = await upload(s, '落ちる.pdf', '%PDF-1.7 throws');
    const doc = await upload(s, '資料.pdf', '%PDF-1.7\n');
    await expect(readPendingContents({ ...s.deps, contents: reader() })).rejects.toThrow(
      '1 件読めませんでした',
    );
    expect((await getAttachment(s.deps, alice, failing.id))?.content).toEqual({
      status: 'pending',
    });
    expect((await getAttachment(s.deps, alice, doc.id))?.content).toMatchObject({ status: 'read' });
    // 次の回は失敗したものだけをもう一度読む
    const calls: Uint8Array[] = [];
    await expect(readPendingContents({ ...s.deps, contents: reader(calls) })).rejects.toThrow();
    expect(calls).toHaveLength(1);
  });

  it('本体がストレージにないファイルは、3 回目で unreadable にして、読み直さない', async () => {
    const s = setup();
    const doc = await upload(s, '資料.pdf', '%PDF-1.7\n');
    s.objects.delete(doc.storageKey);
    const read = () => readPendingContents({ ...s.deps, contents: reader() });
    await expect(read()).rejects.toMatchObject({
      errors: [new Error('添付ファイル a-1 の本体がストレージにない（1 回目）')],
    });
    await expect(read()).rejects.toThrow('1 件読めませんでした');
    expect((await getAttachment(s.deps, alice, doc.id))?.content).toEqual({ status: 'pending' });
    await expect(read()).rejects.toMatchObject({
      errors: [
        new Error(
          '添付ファイル a-1 の本体がストレージにない（3 回目なので、読めないファイルにした）',
        ),
      ],
    });
    expect((await getAttachment(s.deps, alice, doc.id))?.content).toEqual({ status: 'unreadable' });
    expect(await read()).toBe(0);
  });

  it('読んでいる途中で切れるファイルは、後ろのファイルを待たせず、3 回目で unreadable にして、読み直さない', async () => {
    const s = setup();
    const crashing = await upload(s, '落とす.pdf', '%PDF-1.7 crash');
    const doc = await upload(s, '資料.pdf', '%PDF-1.7\n');
    const contents: ContentReader = {
      read: async (bytes, contentType) =>
        String.fromCharCode(...bytes).includes('crash')
          ? 'interrupted'
          : reader().read(bytes, contentType),
    };
    const read = () => readPendingContents({ ...s.deps, contents });
    await expect(read()).rejects.toMatchObject({
      errors: [new Error('添付ファイル a-1 を読んでいる途中で切れた（1 回目）')],
    });
    expect((await getAttachment(s.deps, alice, doc.id))?.content).toMatchObject({ status: 'read' });
    await expect(read()).rejects.toThrow('1 件読めませんでした');
    expect((await getAttachment(s.deps, alice, crashing.id))?.content).toEqual({
      status: 'pending',
    });
    await expect(read()).rejects.toThrow('1 件読めませんでした');
    expect((await getAttachment(s.deps, alice, crashing.id))?.content).toEqual({
      status: 'unreadable',
    });
    expect(await read()).toBe(0);
  });

  it('読む側につながらなければ、残りのファイルを試さず、つながった回に、もとの順で読む', async () => {
    const s = setup();
    for (const name of ['a', 'b']) await upload(s, `${name}.pdf`, `%PDF-1.7 ${name}`);
    const tried: string[] = [];
    const contents = (up: boolean): ContentReader => ({
      read: async (bytes, contentType) => {
        tried.push(String.fromCharCode(...bytes).slice(-1));
        if (!up) throw new FileServerUnreachableError(new Error('ECONNREFUSED'));
        return reader().read(bytes, contentType);
      },
    });
    for (let i = 0; i < 4; i++) {
      await expect(readPendingContents({ ...s.deps, contents: contents(false) })).rejects.toThrow();
    }
    expect(tried).toEqual(['a', 'a', 'a', 'a']);
    expect(await readPendingContents({ ...s.deps, contents: contents(true) })).toBe(2);
    expect(tried.slice(4)).toEqual(['a', 'b']);
  });

  it('ストレージにつながらない間は、何回失敗しても unreadable にせず、つながれば読む', async () => {
    const s = setup();
    const doc = await upload(s, '資料.pdf', '%PDF-1.7\n');
    const down = {
      ...s.deps.storage,
      get: async () => {
        throw new Error('つながらない');
      },
    };
    for (let i = 0; i < 4; i++) {
      await expect(
        readPendingContents({ ...s.deps, storage: down, contents: reader() }),
      ).rejects.toThrow('1 件読めませんでした');
    }
    await readPendingContents({ ...s.deps, contents: reader() });
    expect((await getAttachment(s.deps, alice, doc.id))?.content).toMatchObject({ status: 'read' });
  });

  it('読む仕組みの失敗が 1 回分の件数より多くたまっても、次の回に後ろのファイルを読む', async () => {
    const s = setup();
    for (let i = 0; i < 10; i++) await upload(s, `落ちる${i}.pdf`, '%PDF-1.7 throws');
    const doc = await upload(s, '資料.pdf', '%PDF-1.7\n');
    await expect(readPendingContents({ ...s.deps, contents: reader() })).rejects.toThrow('10 件');
    await expect(readPendingContents({ ...s.deps, contents: reader() })).rejects.toThrow('9 件');
    expect((await getAttachment(s.deps, alice, doc.id))?.content).toMatchObject({ status: 'read' });
  });

  it('止めるよう頼まれたら、読んでいるファイルを記録し終えて、残りを次の回に読む', async () => {
    const s = setup();
    await upload(s, 'a.pdf', '%PDF-1.7 a');
    await upload(s, 'b.pdf', '%PDF-1.7 b');
    const stopping = { aborted: false };
    const contents: ContentReader = {
      read: async (bytes, contentType) => {
        stopping.aborted = true;
        return reader().read(bytes, contentType);
      },
    };
    expect(await readPendingContents({ ...s.deps, contents, stopping })).toBe(1);
    expect(await readPendingContents({ ...s.deps, contents })).toBe(1);
    expect(await readPendingContents({ ...s.deps, contents })).toBe(0);
  });

  it('getAttachment は readAttachment と同じ人だけに返し、PDF でなければ content は null、読む前は pending', async () => {
    const s = setup([['a-1', 'u-bob']]);
    const doc = await upload(s, '資料.pdf', '%PDF-1.7\n');
    const image = await upload(s, '図.png', String.fromCharCode(...png));
    expect(await getAttachment(s.deps, bob, doc.id)).toEqual({
      attachment: doc,
      content: { status: 'pending' },
      preview: null,
    });
    expect(await getAttachment(s.deps, alice, image.id)).toEqual({
      attachment: image,
      content: null,
      preview: null,
    });
    expect(await getAttachment(s.deps, bob, image.id)).toBeNull();
    expect(await readAttachmentText(s.deps, bob, image.id, { offset: 0, limit: 10 })).toBeNull();
    expect(await getAttachment(s.deps, admin, doc.id)).toBeNull();
    expect(await getAttachment(s.deps, alice, 'a-404')).toBeNull();
  });

  it('readAttachment の cover は、読み終えた PDF の表紙を WebP で返す。読む前と PDF でないものは null', async () => {
    const s = setup();
    const doc = await upload(s, '資料.pdf', '%PDF-1.7\n');
    const image = await upload(s, '図.png', String.fromCharCode(...png));
    expect(await contentFor(s, alice, doc.id, 'cover')).toBeNull();
    await readPendingContents({ ...s.deps, contents: reader() });
    expect(await contentFor(s, alice, doc.id, 'cover')).toEqual({
      attachment: doc,
      contentType: 'image/webp',
      body: cover,
    });
    expect(await readAttachment(s.deps, alice, image.id, 'cover')).toBeNull();
    expect(await readAttachment(s.deps, bob, doc.id, 'cover')).toBeNull();
  });
});

describe('Word と PowerPoint の表示', () => {
  const cover = Uint8Array.from([0x52, 0x49, 0x46, 0x46]);
  const bytesOf = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));
  const textOf = (bytes: Uint8Array) => String.fromCharCode(...bytes);
  /** 中身の前に %PDF を付けたものを変換の結果にする。broken を含む中身は変換できず、hangs を含むと途中で切れ、throws を含むと仕組みが失敗する */
  const converter = (calls: string[] = []): OfficeConverter => ({
    toPdf: async (bytes, contentType) => {
      const text = textOf(bytes);
      calls.push(`${contentType} ${text}`);
      if (text.includes('broken')) return { kind: 'unconvertible' };
      if (text.includes('hangs')) return { kind: 'interrupted' };
      if (text.includes('throws')) throw new Error('つながらない');
      return { kind: 'converted', pdf: bytesOf(`%PDF ${text}`) };
    },
  });
  /** unreadable を含む PDF は読めない */
  const pdfReader: ContentReader = {
    read: async (bytes) =>
      textOf(bytes).includes('unreadable')
        ? null
        : {
            text: '本文',
            pdf: { pageCount: 3, cover: { bytes: cover, width: 480, height: 270 } },
          },
  };
  /** 中身が body の Word のファイルを、登録済みにする */
  const word = (s: ReturnType<typeof setup>, id: string, body: string): Attachment => {
    const attachment: Attachment = {
      id,
      uploaderId: 'u-alice',
      storageKey: `attachments/${id}`,
      filename: `${id}.doc`,
      contentType: 'application/msword',
      size: body.length,
      sha256: '',
      imageSize: null,
      createdAt: now,
    };
    s.rows.set(id, attachment);
    s.objects.set(attachment.storageKey, {
      body: bytesOf(body),
      contentType: attachment.contentType,
    });
    return attachment;
  };
  const convert = (s: ReturnType<typeof setup>, calls?: string[]) =>
    convertPendingOfficeFiles({ ...s.deps, converter: converter(calls), contents: pdfReader });

  it('変換した PDF を読んでいる途中で切れたら変換し直し、3 回目で変換できないファイルにする', async () => {
    const s = setup();
    const doc = word(s, 'w-1', '3');
    const contents: ContentReader = { read: async () => 'interrupted' };
    const run = () => convertPendingOfficeFiles({ ...s.deps, converter: converter(), contents });
    const preview = async () => (await getAttachment(s.deps, alice, doc.id))?.preview;
    await expect(run()).rejects.toThrow('1 件変換できませんでした');
    await expect(run()).rejects.toThrow('1 件変換できませんでした');
    expect(await preview()).toEqual({ status: 'pending' });
    await expect(run()).rejects.toThrow('1 件変換できませんでした');
    expect(await preview()).toEqual({ status: 'unavailable' });
    expect(await run()).toBe(0);
  });

  it('まだ変換していないファイルを PDF にして表紙と一緒に置き、本人はどちらも読める。変換したものは変換し直さない', async () => {
    const s = setup();
    const doc = word(s, 'w-1', '3');
    expect(await getAttachment(s.deps, alice, doc.id)).toEqual({
      attachment: doc,
      content: null,
      preview: { status: 'pending' },
    });
    expect(await contentFor(s, alice, doc.id, 'pdf')).toBeNull();
    expect(await contentFor(s, alice, doc.id, 'cover')).toBeNull();

    const calls: string[] = [];
    expect(await convert(s, calls)).toBe(1);
    expect(calls).toEqual(['application/msword 3']);
    expect((await getAttachment(s.deps, alice, doc.id))?.preview).toMatchObject({
      status: 'ready',
      pageCount: 3,
      cover: { contentType: 'image/webp', width: 480, height: 270 },
    });
    expect(await contentFor(s, alice, doc.id, 'pdf')).toEqual({
      attachment: doc,
      contentType: 'application/pdf',
      body: bytesOf('%PDF 3'),
    });
    expect(await contentFor(s, alice, doc.id, 'cover')).toEqual({
      attachment: doc,
      contentType: 'image/webp',
      body: cover,
    });
    // 元のファイルは変わらない
    expect((await contentFor(s, alice, doc.id))?.body).toEqual(bytesOf('3'));
    // 読めない人には、変換したものも読ませない
    expect(await readAttachment(s.deps, bob, doc.id, 'pdf')).toBeNull();
    expect(await readAttachment(s.deps, bob, doc.id, 'cover')).toBeNull();

    expect(await convert(s, calls)).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it('変換できないファイルと、変換した PDF を読めないファイルは unavailable にして、何も置かず、変換し直さない', async () => {
    const s = setup();
    word(s, 'w-1', 'broken');
    word(s, 'w-2', 'unreadable');
    expect(await convert(s)).toBe(2);
    for (const id of ['w-1', 'w-2']) {
      expect((await getAttachment(s.deps, alice, id))?.preview).toEqual({ status: 'unavailable' });
      expect(await readAttachment(s.deps, alice, id, 'pdf')).toBeNull();
    }
    expect([...s.objects.keys()]).toEqual(['attachments/w-1', 'attachments/w-2']);
    expect(await convert(s)).toBe(0);
  });

  it('途中で切れたファイルは決めつけずに次の回から後ろで変換し直し、変換できれば読める', async () => {
    const s = setup();
    const doc = word(s, 'w-1', 'hangs');
    word(s, 'w-2', 'ok');
    await expect(convert(s)).rejects.toMatchObject({
      errors: [new Error('添付ファイル w-1 の変換が途中で切れた（1 回目）')],
    });
    expect((await getAttachment(s.deps, alice, 'w-1'))?.preview).toEqual({ status: 'pending' });
    expect((await getAttachment(s.deps, alice, 'w-2'))?.preview).toMatchObject({ status: 'ready' });

    // 前のファイルで詰まっていたサーバーが直れば、同じファイルでも変換できる
    s.objects.set(doc.storageKey, { body: bytesOf('ok'), contentType: doc.contentType });
    expect(await convert(s)).toBe(1);
    expect((await getAttachment(s.deps, alice, 'w-1'))?.preview).toMatchObject({ status: 'ready' });
  });

  it('3 回途中で切れたファイルは、サーバーを塞ぎ続けないように unavailable にして、変換し直さない', async () => {
    const s = setup();
    word(s, 'w-1', 'hangs');
    await expect(convert(s)).rejects.toThrow('1 件変換できませんでした');
    await expect(convert(s)).rejects.toThrow('1 件変換できませんでした');
    expect((await getAttachment(s.deps, alice, 'w-1'))?.preview).toEqual({ status: 'pending' });
    await expect(convert(s)).rejects.toMatchObject({
      errors: [
        new Error(
          '添付ファイル w-1 の変換が途中で切れた（3 回目なので、変換できないファイルにした）',
        ),
      ],
    });
    expect((await getAttachment(s.deps, alice, 'w-1'))?.preview).toEqual({ status: 'unavailable' });
    expect(await convert(s)).toBe(0);
  });

  it('本体がストレージにないファイルは、3 回目で unavailable にして、変換し直さない', async () => {
    const s = setup();
    const doc = word(s, 'w-1', 'ok');
    s.objects.delete(doc.storageKey);
    await expect(convert(s)).rejects.toMatchObject({
      errors: [new Error('添付ファイル w-1 の本体がストレージにない（1 回目）')],
    });
    await expect(convert(s)).rejects.toThrow('1 件変換できませんでした');
    expect((await getAttachment(s.deps, alice, 'w-1'))?.preview).toEqual({ status: 'pending' });
    await expect(convert(s)).rejects.toMatchObject({
      errors: [
        new Error(
          '添付ファイル w-1 の本体がストレージにない（3 回目なので、変換できないファイルにした）',
        ),
      ],
    });
    expect((await getAttachment(s.deps, alice, 'w-1'))?.preview).toEqual({ status: 'unavailable' });
    expect(await convert(s)).toBe(0);
  });

  it('変換の仕組みが失敗したファイルは次の回に変換し直し、後ろのファイルは続けて変換する', async () => {
    const s = setup();
    word(s, 'w-1', 'throws');
    word(s, 'w-2', 'ok');
    await expect(convert(s)).rejects.toThrow('1 件変換できませんでした');
    expect((await getAttachment(s.deps, alice, 'w-1'))?.preview).toEqual({ status: 'pending' });
    expect((await getAttachment(s.deps, alice, 'w-2'))?.preview).toMatchObject({ status: 'ready' });
  });

  it('変換の仕組みの失敗が 1 回分の件数より多くたまっても、次の回に後ろのファイルを変換する', async () => {
    const s = setup();
    for (let i = 0; i < 10; i++) word(s, `w-${i}`, 'throws');
    word(s, 'w-10', 'ok');
    await expect(convert(s)).rejects.toThrow('10 件');
    await expect(convert(s)).rejects.toThrow('9 件');
    expect((await getAttachment(s.deps, alice, 'w-10'))?.preview).toMatchObject({
      status: 'ready',
    });
  });

  it('後ろへ回すことも失敗したら、両方の失敗を残し、後ろのファイルは続けて変換する', async () => {
    const s = setup();
    word(s, 'w-1', 'throws');
    word(s, 'w-2', 'ok');
    s.deps.attachments.postponePreview = async () => {
      throw new Error('DB につながらない');
    };
    await expect(convert(s)).rejects.toMatchObject({
      message: expect.stringContaining('1 件変換できませんでした'),
      errors: [new Error('つながらない'), new Error('DB につながらない')],
    });
    expect((await getAttachment(s.deps, alice, 'w-2'))?.preview).toMatchObject({ status: 'ready' });
  });

  it('止めるよう頼まれたら、変換しているファイルを記録し終えて、残りを次の回に変換する', async () => {
    const s = setup();
    word(s, 'w-1', 'ok');
    word(s, 'w-2', 'ok');
    const stopping = { aborted: false };
    const stoppingConverter: OfficeConverter = {
      toPdf: async (bytes, contentType) => {
        stopping.aborted = true;
        return converter().toPdf(bytes, contentType);
      },
    };
    expect(
      await convertPendingOfficeFiles({
        ...s.deps,
        converter: stoppingConverter,
        contents: pdfReader,
        stopping,
      }),
    ).toBe(1);
    expect(await convert(s)).toBe(1);
    expect(await convert(s)).toBe(0);
  });

  it('変換しているあいだに消されたファイルの PDF と表紙は、すぐに回収されるよう予約する', async () => {
    const s = setup();
    word(s, 'w-1', 'ok');
    s.deps.attachments.savePreview = async () => false;
    await convert(s);
    const left = [...s.objects.keys()].filter((key) => key !== 'attachments/w-1');
    expect(left).toHaveLength(2);
    for (const key of left) expect(s.reserved.get(key)).toEqual(now);
  });

  it('変換し直すときは前の回と別のキーに置く（前の回の予約の回収が、置いたばかりのものを消さない）', async () => {
    const s = setup();
    word(s, 'w-1', 'ok');
    const { savePreview } = s.deps.attachments;
    s.deps.attachments.savePreview = async () => {
      throw new Error('記録する前に止まった');
    };
    await expect(convert(s)).rejects.toThrow('1 件変換できませんでした');
    const first = [...s.reserved.keys()];
    expect(first).toHaveLength(2);

    s.deps.attachments.savePreview = savePreview;
    await convert(s);
    for (const key of first) s.objects.delete(key);
    expect((await contentFor(s, alice, 'w-1', 'pdf'))?.body).toEqual(bytesOf('%PDF ok'));
    expect((await contentFor(s, alice, 'w-1', 'cover'))?.body).toEqual(cover);
  });

  it('写真を小さくし直すときも前の回と別のキーに置く', async () => {
    const s = setup();
    const { storageCleanups, storage } = s.deps;
    const photo: Attachment = {
      id: 'p-1',
      uploaderId: alice.userId,
      storageKey: 'attachments/p-1',
      contentType: 'image/jpeg',
      size: 100,
      filename: 'a.jpg',
      sha256: 'p-1',
      imageSize: { width: 4000, height: 3000 },
      createdAt: now,
    };
    s.objects.set(photo.storageKey, { body: new Uint8Array(100), contentType: 'image/jpeg' });
    let recorded = false;
    const shrink = () =>
      shrinkPendingImages({
        storageCleanups,
        storage,
        ids: s.deps.ids,
        clock: s.deps.clock,
        images: { shrink: async () => ({ bytes: new Uint8Array(1), width: 1600, height: 1200 }) },
        attachments: {
          ...s.deps.attachments,
          listPendingSmallImages: async () => [photo],
          saveSmallImage: async () => {
            if (!recorded) throw new Error('記録する前に止まった');
            return true;
          },
        },
      });
    await expect(shrink()).rejects.toThrow('1 枚小さくできませんでした');
    recorded = true;
    await shrink();
    const placed = [...s.objects.keys()].filter((key) => key.endsWith('/small.webp'));
    expect(placed).toHaveLength(2);
  });
});
