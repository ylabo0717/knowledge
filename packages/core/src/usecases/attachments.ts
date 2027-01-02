import {
  type Attachment,
  type AttachmentContent,
  type AttachmentKind,
  attachmentKind,
  detectAttachmentType,
  detectImageType,
  type ImageEditing,
  isHeicPhoto,
  isImageType,
  isPreviewable,
  normalizeContentText,
  type PreviewState,
  type StoredImage,
} from '../domain/attachment.js';
import { type ByteSpan, type FileBody, openFileBody } from '../domain/file-body.js';
import { stripImageMetadata } from '../domain/image-metadata.js';
import { imageSize } from '../domain/image-size.js';
import type { Viewer } from '../domain/note.js';
import { canReadPeerReview } from '../domain/peer-review.js';
import { isAnimated, isShrinkableContentType, SMALL_IMAGE_WIDTH } from '../domain/small-image.js';
import { isVideoType, stripVideoMetadata, videoSize } from '../domain/video.js';
import {
  type AttachmentRepository,
  type Clock,
  type CommentRepository,
  type ContentReader,
  type DrawnImage,
  FileServerUnreachableError,
  type IdGenerator,
  type ImageShrinker,
  type NoteRepository,
  type ObjectStorage,
  type OfficeConverter,
  type PeerReviewRepository,
  type SettingGroupRepository,
  type StorageCleanupRepository,
} from '../ports/index.js';
import { getNote } from './notes.js';
import { siteGuideFiles } from './site-guide.js';
import type { Stoppable } from './stoppable.js';
import { putAndRegister, REGISTRATION_LIMIT_MS } from './storage-cleanups.js';

/**
 * 添付ファイルの操作が使う接続口。ファイルを読めるかは、ノートのモジュールの公開している口（NoteRepository）と、
 * 反応のモジュールの公開している口（CommentRepository）と、管理者が書いた案内（SettingGroupRepository）と、
 * 原稿の確認の依頼（PeerReviewRepository）で確かめる
 */
export interface AttachmentDeps {
  attachments: AttachmentRepository;
  storage: ObjectStorage;
  storageCleanups: StorageCleanupRepository;
  notes: NoteRepository;
  comments: CommentRepository;
  settingGroups: SettingGroupRepository;
  peerReviews: Pick<PeerReviewRepository, 'listSharing' | 'usedAttachmentIds'>;
  ids: IdGenerator;
  clock: Clock;
}

export type UploadAttachmentResult =
  | { kind: 'uploaded'; attachment: Attachment }
  /** 中身が受け付ける種類でないか、途中で切れているか壊れていて画像と動画の位置情報などを除ききれない */
  | { kind: 'unsupported_type' }
  /** HEIC の写真。JPEG で書き出せば受け付けられるので、ほかの種類と分けて知らせる */
  | { kind: 'heic_photo' }
  /** 見分けた種類の大きさの上限を超えた */
  | { kind: 'too_large' }
  /** 1 人の合計の上限を超える。usedBytes は、いま残っているファイルと添えた編集の合計、limit はその上限 */
  | { kind: 'over_quota'; usedBytes: number; limit: number };

/** 大きさの上限（バイト数）。種類ごとの 1 件の上限は API の契約が、1 人の合計の上限（total。null なら上限なし）は全体設定が決める */
export type AttachmentLimits = Record<AttachmentKind, number> & { total: number | null };

/** アップロードされたファイル */
export interface UploadedFile {
  filename: string;
  bytes: Uint8Array;
  /** 書く画面で編集した画像なら、あとから編集し直すための、もとの画像と編集 */
  editing?: ImageEditing;
}

/**
 * ファイルをアップロードする（POST /attachments）。種類は中身で見分け（detectAttachmentType）、ファイル名と送られてきた種類は信じない。
 * 見分けた種類の上限（画像とそれ以外）を超えれば何も置かずに too_large。
 * 画像と動画は位置情報や撮った人を示しうるメタデータを除いた中身を置き（withoutMetadata）、大きさ・SHA-256・縦横もその中身のものを記録する。
 * SHA-256（16 進数の小文字）は、中核が暗号の実装を持たないので、API が sha256 で渡す。
 * 受け付ける種類でないか、除ききれなければ何も置かずに unsupported_type（HEIC の写真なら heic_photo）。
 * 置くと 1 人の合計の上限を超えるなら、何も置かずに over_quota。同時に送ったファイルは互いを数えないので、その分だけ上限を超えることがある。
 * ディスクを使い切らせないための目安なので、アップロードを 1 件ずつに並べてまでは防がない。
 * 添える編集は JSON の文字数で見積もる（保存したあとの大きさは DB が決めるので、置く前には分からない）
 * editing は、本人がアップロードして残っている画像がもとのときだけ記録する。ほかの人の画像をもとにすると、その人が消したあとも残し続けてしまう。
 * 本体を先にストレージに置いてから情報を記録するので、記録のあるファイルには必ず本体がある。記録できなかった本体は、あとでジョブが消す（putAndRegister）
 */
export async function uploadAttachment(
  deps: Pick<AttachmentDeps, 'attachments' | 'storage' | 'storageCleanups' | 'ids' | 'clock'>,
  viewer: Viewer,
  file: UploadedFile,
  sha256: (bytes: Uint8Array) => string,
  limits: AttachmentLimits,
): Promise<UploadAttachmentResult> {
  const contentType = detectAttachmentType(file.bytes);
  if (contentType === null) {
    return { kind: isHeicPhoto(file.bytes) ? 'heic_photo' : 'unsupported_type' };
  }
  if (file.bytes.byteLength > limits[attachmentKind(contentType)]) return { kind: 'too_large' };
  const bytes = withoutMetadata(file.bytes, contentType);
  if (bytes === null) return { kind: 'unsupported_type' };
  if (limits.total !== null) {
    const usedBytes = await deps.attachments.uploadedBytes(viewer.userId);
    const addedBytes =
      bytes.byteLength + (file.editing ? JSON.stringify(file.editing.edit).length : 0);
    if (usedBytes + addedBytes > limits.total) {
      return { kind: 'over_quota', usedBytes, limit: limits.total };
    }
  }
  const id = deps.ids.newId();
  const attachment: Attachment = {
    id,
    uploaderId: viewer.userId,
    storageKey: `attachments/${id}`,
    filename: file.filename,
    contentType,
    size: bytes.byteLength,
    sha256: sha256(bytes),
    imageSize: isVideoType(contentType)
      ? videoSize(bytes, contentType)
      : imageSize(bytes, contentType),
    createdAt: deps.clock.now(),
  };
  await putAndRegister(deps, { storageKey: attachment.storageKey, bytes, contentType }, () =>
    deps.attachments.create(attachment, file.editing),
  );
  return { kind: 'uploaded', attachment };
}

/**
 * 書く画面で編集した画像の、もとの画像と編集（GET /attachments/{id}/editing）。返すのはアップロードした本人だけ。
 * もとの画像には、切り抜いた所やぼかす前の文字が残っている。編集した画像を読める人にも、もとの画像があることを知らせない
 */
export async function findImageEditing(
  deps: Pick<AttachmentDeps, 'attachments'>,
  viewer: Viewer,
  id: string,
): Promise<{ source: Attachment; edit: unknown } | null> {
  const attachment = await deps.attachments.findById(id);
  if (attachment?.uploaderId !== viewer.userId) return null;
  const editing = await deps.attachments.findEdit(id);
  if (editing === null) return null;
  const source = await deps.attachments.findById(editing.sourceId);
  return source?.uploaderId === viewer.userId ? { source, edit: editing.edit } : null;
}

/** 画像と動画から、位置情報などのメタデータを除いた中身。除ききれなければ null。ほかの種類はそのまま */
function withoutMetadata(bytes: Uint8Array, contentType: string): Uint8Array | null {
  if (isVideoType(contentType)) return stripVideoMetadata(bytes, contentType);
  const image = detectImageType(bytes);
  return image === null ? bytes : stripImageMetadata(bytes, image);
}

/** 添付を読めるかを確かめるのに使う接続口 */
type ReadableDeps = Pick<
  AttachmentDeps,
  'attachments' | 'notes' | 'comments' | 'settingGroups' | 'peerReviews'
>;

/**
 * viewer が読めるファイルの情報。読めなければ、あるかどうかを知らせないよう、ないときと同じく null。
 * 読めるのは、上げた本人と、上げた人が自分で書き入れたノートの本文（isAttachmentListedFor）か、上げた人の削除していないコメントが使い、
 * そのノートを viewer が読めるときと、上げた管理者が自分で「このサイトについて」に書き入れたときと、viewer が確認を頼まれて、いま読める原稿が使うとき
 * （見せてよいファイルは、頼んだときに同じ決まりで選んである）。ほかの人がノートやコメントに ID を書いても数えない（ID を知っているだけで読めないように）
 */
async function findReadable(
  deps: ReadableDeps,
  viewer: Viewer,
  id: string,
): Promise<Attachment | null> {
  const attachment = await deps.attachments.findById(id);
  if (attachment === null) return null;
  if (attachment.uploaderId === viewer.userId) return attachment;
  if (await deps.notes.isAttachmentListedFor(attachment, viewer.userId)) return attachment;
  // 原稿は索引で引けるので、上げた人のコメントの本文をすべて調べるより先に見る
  for (const { note, review } of await deps.peerReviews.listSharing(attachment.id, viewer.userId)) {
    if (canReadPeerReview(note, review, viewer)) return attachment;
  }
  for (const noteId of await deps.comments.noteIdsUsingAttachment(attachment)) {
    if ((await getNote(deps, viewer, noteId)) !== null) return attachment;
  }
  const shown = (await siteGuideFiles(deps)).some(
    (file) => file.attachmentId === attachment.id && file.writerId === attachment.uploaderId,
  );
  return shown ? attachment : null;
}

/**
 * ファイルの本体の代わりに返すもの。cover は PDF・Word・PowerPoint の表紙（読むか変換し終えたものだけ）、
 * pdf は Word と PowerPoint を変換した PDF（変換し終えたものだけ）、small は小さくした写真（作り終えたものだけ）
 */
export type AttachmentVariant = 'cover' | 'pdf' | 'small';

/** 読みたい部分。start から end まで（end も含む。省くと終わりまで）か、終わりの last バイト */
export type RequestedRange = { start: number; end?: number } | { last: number };

/**
 * 終わりを指定しない部分の要求に、1 回で返す大きさの上限（バイト）。ブラウザーは動画を「ここから終わりまで」と求め、
 * 要る分だけ読むと切るか待たせるので、毎回残りの全部をストレージから読まない。足りなければ、続きを求めてくる
 */
export const OPEN_RANGE_MAX = 1024 * 1024;

/** 求められた部分のうち、返すところ。ファイルの外なら null */
function spanOf(range: RequestedRange, size: number): ByteSpan | null {
  const [start, end] =
    'last' in range
      ? [Math.max(size - range.last, 0), size - 1]
      : [range.start, Math.min(range.end ?? range.start + OPEN_RANGE_MAX - 1, size - 1)];
  return start <= end ? { start, end } : null;
}

export type ReadVideoPartResult =
  | { kind: 'part'; attachment: Attachment; body: FileBody; span: ByteSpan }
  /** 求められた部分がファイルの外 */
  | { kind: 'out_of_range'; attachment: Attachment };

/**
 * 動画の一部だけを読む（GET /files/{id}/{ファイル名} の Range）。途中の位置から再生するのに、全体を読まずに済ませる。
 * 読める人は readAttachment と同じ。読めないか、動画でなければ null
 */
export async function readVideoPart(
  deps: ReadableDeps & Pick<AttachmentDeps, 'storage'>,
  viewer: Viewer,
  id: string,
  range: RequestedRange,
): Promise<ReadVideoPartResult | null> {
  const attachment = await findReadable(deps, viewer, id);
  if (attachment === null || !isVideoType(attachment.contentType)) return null;
  const span = spanOf(range, attachment.size);
  if (span === null) return { kind: 'out_of_range', attachment };
  return {
    kind: 'part',
    attachment,
    body: await openBody(deps.storage, id, attachment.storageKey, span),
    span,
  };
}

const missingBody = (id: string, storageKey: string) =>
  new Error(`添付ファイル ${id} の ${storageKey} がストレージにありません`);

/** span の部分の中身。記録のあるファイルには必ず実体があるはずなので、ないのは失敗とする */
const openBody = (storage: ObjectStorage, id: string, storageKey: string, span: ByteSpan) =>
  openFileBody(async (piece) => {
    // 空のファイルには、指定できる部分がない
    const stored = await storage.get(storageKey, piece.start <= piece.end ? piece : undefined);
    if (stored === null) throw missingBody(id, storageKey);
    return stored.body;
  }, span);

/**
 * ファイルを読む（GET /files/{id}/{ファイル名}）。読めるのは、アップロードした人と、アップロードした人が自分で書き入れたノートのうち、
 * そのファイルを見せる本文で使うものがある人（isAttachmentListedFor。並ぶノートの公開中の版と、書けるノートの下書き）と、
 * アップロードした人のコメントがそのファイルを使うノートを読める人と、そのファイルを使う原稿の確認を頼まれて、いま読める人だけ。
 * ほかの人がノートに ID を書いても読めるようにはならない。書いたときに読めたかを記録して読ませ続けると、元のノートを非公開にしたりゴミ箱に移したりしても、
 * 書いた先から見え続けるので、読むたびにいまの状態で決める。公開したノートでも、下書きにだけ書いたファイルは
 * 公開し直すまで、書ける人のほかには見せない。管理者でも、他人の非公開ノートだけが使うファイルは読めない。
 * variant を渡すと、本体の代わりに作ったもの（AttachmentVariant）を返し、なければ null。
 * 読めなければ、あるかどうかを知らせないよう、ないときと同じく null
 */
export async function readAttachment(
  deps: ReadableDeps & Pick<AttachmentDeps, 'storage'>,
  viewer: Viewer,
  id: string,
  variant?: AttachmentVariant,
): Promise<{ attachment: Attachment; contentType: string; body: FileBody } | null> {
  const found = await findSource(deps, viewer, id, variant);
  if (found === null) return null;
  const { attachment, source } = found;
  const { storageKey } = source;
  const size =
    variant === undefined ? attachment.size : (await deps.storage.head(storageKey))?.size;
  if (size === undefined) throw missingBody(id, storageKey);
  const body = await openBody(deps.storage, id, storageKey, { start: 0, end: size - 1 });
  return { attachment, contentType: source.contentType, body };
}

/**
 * AI に見せる画像の大きさ（バイト）の上限。Claude Desktop は、1 MB を超えるツールの結果を丸ごと捨て、ファイルの情報も届かない。
 * base64 で 4/3 倍になっても、ファイルの情報と合わせて収まるようにする
 */
const VIEWABLE_IMAGE_MAX_BYTES = 700_000;
/**
 * AI に見せる画像の 1 辺（ピクセル）の上限。Claude の API は、1 辺が 3000 を超える画像があると、それまでの画像と合わせて 20 枚を超えたときに
 * 要求ごと断ることがある。ツールの結果は会話に残って毎回送られるので、そこから会話を続けられなくなる
 */
const VIEWABLE_IMAGE_MAX_SIDE = 3000;

/**
 * AI に画像として見せる中身（MCP の get_attachment）。読める人は readAttachment と同じ。小さくした写真があれば、軽いそちらを返す。
 * 読めないか、モデルの受け取らない種類（図の SVG など）か、大きすぎるか、縦横が分からなければ、本体を読み込まずに null
 */
export async function readViewableImage(
  deps: ReadableDeps & Pick<AttachmentDeps, 'storage'>,
  viewer: Viewer,
  id: string,
): Promise<{ contentType: string; bytes: Uint8Array } | null> {
  const attachment = await findReadable(deps, viewer, id);
  if (attachment === null || !isImageType(attachment.contentType)) return null;
  const small = await deps.attachments.findSmallImage(id);
  const { storageKey, contentType } = small ?? attachment;
  const side = small ?? attachment.imageSize;
  if (side === null || Math.max(side.width, side.height) > VIEWABLE_IMAGE_MAX_SIDE) return null;
  const size = small === null ? attachment.size : (await deps.storage.head(storageKey))?.size;
  if (size === undefined) throw missingBody(id, storageKey);
  if (size > VIEWABLE_IMAGE_MAX_BYTES) return null;
  const stored = await deps.storage.get(storageKey);
  if (stored === null) throw missingBody(id, storageKey);
  return { contentType, bytes: stored.body };
}

/** readAttachment で読めるか。本体は取りに行かない */
export async function canReadAttachment(
  deps: ReadableDeps,
  viewer: Viewer,
  id: string,
  variant?: AttachmentVariant,
): Promise<boolean> {
  return (await findSource(deps, viewer, id, variant)) !== null;
}

/** 読める添付と、その保存先のキーと種類。読めないか、variant がなければ null */
async function findSource(
  deps: ReadableDeps,
  viewer: Viewer,
  id: string,
  variant?: AttachmentVariant,
) {
  const attachment = await findReadable(deps, viewer, id);
  if (attachment === null) return null;
  const source =
    variant === undefined ? attachment : await findVariant(deps, attachment.id, variant);
  return source && { attachment, source };
}

/** 本体の代わりに作ったものの、保存先のキーと種類。まだ作っていないか、作れない種類なら null */
async function findVariant(
  { attachments }: Pick<AttachmentDeps, 'attachments'>,
  id: string,
  variant: AttachmentVariant,
): Promise<{ storageKey: string; contentType: string } | null> {
  if (variant === 'small') return attachments.findSmallImage(id);
  const preview = await attachments.findPreview(id);
  if (preview?.status === 'ready') {
    return variant === 'cover'
      ? preview.cover
      : { storageKey: preview.pdfStorageKey, contentType: 'application/pdf' };
  }
  if (variant !== 'cover') return null;
  const content = await attachments.findContent(id);
  return content?.status === 'read' ? (content.pdf?.cover ?? null) : null;
}

/**
 * ファイルの情報を読む（GET /attachments/{id}）。読める人は readAttachment と同じ。
 * 中身を読む種類なら、読んだ結果（文字の数と、PDF ならページ数・表紙）を content に、Word と PowerPoint なら画面に表示するための PDF を preview に添える。
 * 文字は readAttachmentText で読む。当てはまらない種類ではどちらも null
 */
export async function getAttachment(
  deps: ReadableDeps,
  viewer: Viewer,
  id: string,
): Promise<{
  attachment: Attachment;
  content: AttachmentContent | null;
  preview: PreviewState | null;
} | null> {
  const attachment = await findReadable(deps, viewer, id);
  if (attachment === null) return null;
  const [content, preview] = await Promise.all([
    deps.attachments.findContent(attachment.id),
    deps.attachments.findPreview(attachment.id),
  ]);
  return { attachment, content, preview };
}

/**
 * ファイルから取り出した文字を、offset 文字目（コードポイントで 0 から）から limit 文字まで読む（GET /attachments/{id}/text）。
 * 読める人は readAttachment と同じ。文字がまだないか、読めないファイルなら text は null
 */
export async function readAttachmentText(
  deps: ReadableDeps,
  viewer: Viewer,
  id: string,
  range: { offset: number; limit: number },
): Promise<{
  attachment: Attachment;
  content: AttachmentContent | null;
  text: string | null;
} | null> {
  const attachment = await findReadable(deps, viewer, id);
  if (attachment === null) return null;
  const [content, text] = await Promise.all([
    deps.attachments.findContent(attachment.id),
    deps.attachments.findText(attachment.id, range),
  ]);
  return { attachment, content, text };
}

/** 1 回のジョブで読むファイルの数。100 MiB の PDF を 1 件読むのに数十秒かかりうるので少なくする */
const CONTENT_BATCH = 10;

/**
 * まだ中身を読んでいない添付ファイル（中身を読む種類）を読み、文字と、PDF ならページ数・表紙を記録する（ジョブ処理が 1 分ごとに呼ぶ）。
 * 表紙は attachment-variants/{ID}/pdf-cover.webp に置く（本体のキー attachments/{ID} の下には置けない。VersityGW の posix はファイルの下にファイルを作れない）。
 * 読めなければ（壊れている・暗号化されている・時間内に読めない）unreadable にして、読み直さない。
 * 読む仕組みの失敗（本体を取れない、読むスレッドを起動できない、表紙や結果を保存できない）はファイルのせいではないので、
 * unreadable にせず次の回に読み直す。1 件が失敗しても後ろのファイルは続けて読み、失敗はまとめて最後に投げる（ジョブの失敗として残す）。
 * 失敗したファイルは後ろへ回す。失敗し続けるファイルがたまっても、あとから上げたファイルを待たせないため。
 * 途中で止まっても、読んでいないものは次の回にまた読み、同じキーに置き直すだけなので同じ結果になる。読もうとした数を返す
 */
export async function readPendingContents(
  deps: Pick<AttachmentDeps, 'attachments' | 'storage' | 'clock'> &
    Stoppable & { contents: ContentReader },
): Promise<number> {
  return forEachPending(
    deps,
    await deps.attachments.listPendingContents(CONTENT_BATCH),
    (attachment) => readContent(deps, attachment),
    (id) => deps.attachments.postponeContent(id, deps.clock.now()),
    (failed) =>
      `添付ファイルの中身を ${failed} 件読めませんでした（読めないファイルにしたもの以外は、次の回に読み直す）`,
  );
}

/** 1 件が失敗したら後ろへ回して（postpone）続きを処理し、失敗があればまとめて最後に投げる。ファイルを開くサーバーにつながらなければ、そこでやめる。処理した数を返す */
async function forEachPending(
  { stopping }: Stoppable,
  pending: Attachment[],
  handle: (attachment: Attachment) => Promise<void>,
  postpone: (id: string) => Promise<void>,
  message: (failed: number) => string,
): Promise<number> {
  const errors: unknown[] = [];
  let handled = 0;
  let failed = 0;
  for (const attachment of pending) {
    if (stopping?.aborted) break;
    handled++;
    try {
      await handle(attachment);
    } catch (error) {
      failed++;
      errors.push(error);
      // 残りも同じように失敗する。待つ時間を 1 件ごとに重ねず、順番も変えずに、次の回に試す
      if (error instanceof FileServerUnreachableError) break;
      try {
        await postpone(attachment.id);
      } catch (postponeError) {
        errors.push(postponeError);
      }
    }
  }
  if (failed > 0) throw new AggregateError(errors, message(failed));
  return handled;
}

/**
 * そのファイルが原因かもしれない失敗を、あきらめるまでに試す回数。1 回で決めつけると、前のファイルで詰まったサーバーに送った正常なファイルや、
 * 本体が一時的に欠けているだけのファイルまで見られなくなり、限りなく試すと、直らないファイルがサーバーを塞ぎ、同じエラーを書き続ける。
 * ストレージや変換のサーバーにつながらないなど、ほかのファイルも一緒に失敗するものは数えない
 */
const FAILURE_LIMIT = 3;

/** そのファイルが原因かもしれない失敗（problem）を数え、FAILURE_LIMIT 回目なら settle で結果を決める。ログに残るよう、どちらも例外にする */
async function failFile(
  problem: string,
  count: () => Promise<number>,
  settle: () => Promise<unknown>,
  settled: string,
): Promise<never> {
  const times = await count();
  if (times < FAILURE_LIMIT) throw new Error(`${problem}（${times} 回目）`);
  await settle();
  throw new Error(`${problem}（${times} 回目なので、${settled}にした）`);
}

/** 記録のあるファイルには必ず本体があるはずなので、ないのは失敗として扱う */
const withoutBody = (id: string) => `添付ファイル ${id} の本体がストレージにない`;

/** 読んでいる途中で読む側が落ちた。いつも落とすファイルを読み続けないよう数える */
const readingInterrupted = (id: string) => `添付ファイル ${id} を読んでいる途中で切れた`;

/** 1 件読んで記録する。読めないファイルは unreadable を記録し、読む仕組みの失敗は例外にする。本体がないか、途中で切れたら、FAILURE_LIMIT 回目で unreadable にする */
async function readContent(
  deps: Pick<AttachmentDeps, 'attachments' | 'storage' | 'clock'> & { contents: ContentReader },
  attachment: Attachment,
): Promise<void> {
  const { id, storageKey, contentType } = attachment;
  const unreadable = () =>
    deps.attachments.saveContent(id, { status: 'unreadable' }, deps.clock.now());
  const fail = (problem: string) =>
    failFile(
      problem,
      () => deps.attachments.countContentFailure(id),
      unreadable,
      '読めないファイル',
    );
  const stored = await deps.storage.get(storageKey);
  if (stored === null) return fail(withoutBody(id));
  const reading = await deps.contents.read(stored.body, contentType);
  if (reading === 'interrupted') return fail(readingInterrupted(id));
  if (reading === null) return unreadable();
  const pdf = reading.pdf && {
    pageCount: reading.pdf.pageCount,
    cover: await putCover(deps.storage, id, reading.pdf.cover),
  };
  await deps.attachments.saveContent(
    id,
    { status: 'read', text: normalizeContentText(reading.text), pdf },
    deps.clock.now(),
  );
}

/** PDF の表紙をストレージに置き、その情報を返す */
async function putCover(
  storage: ObjectStorage,
  id: string,
  { bytes, width, height }: DrawnImage,
): Promise<StoredImage> {
  const cover: StoredImage = {
    storageKey: `attachment-variants/${id}/pdf-cover.webp`,
    contentType: 'image/webp',
    width,
    height,
  };
  await storage.put(cover.storageKey, bytes, cover.contentType);
  return cover;
}

/** 1 回のジョブで変換するファイルの数。ふつうは 1 件 1 秒ほどだが、上限まで待つと 1 件に数分かかるので少なくする */
const PREVIEW_BATCH = 10;

type PreviewDeps = Pick<
  AttachmentDeps,
  'attachments' | 'storage' | 'storageCleanups' | 'ids' | 'clock'
> & {
  converter: OfficeConverter;
  contents: ContentReader;
};

/**
 * まだ PDF に変換していない Word と PowerPoint を変換し、PDF とその表紙を置いて記録する（ジョブ処理が 1 分ごとに呼ぶ）。
 * 変換できないファイルは unavailable にして変換し直さず、変換の仕組みの失敗（変換のサーバーにつながらないなど）は次の回に変換し直す。
 * 変換が途中で切れたファイルと本体がないファイルも変換し直し、FAILURE_LIMIT 回目で unavailable にする。
 * 失敗の扱いと、途中で止まったときの振る舞いは readPendingContents と同じ。変換しようとした数を返す
 */
export async function convertPendingOfficeFiles(deps: PreviewDeps & Stoppable): Promise<number> {
  return forEachPending(
    deps,
    await deps.attachments.listPendingPreviews(PREVIEW_BATCH),
    (attachment) => convertOfficeFile(deps, attachment),
    (id) => deps.attachments.postponePreview(id, deps.clock.now()),
    (failed) =>
      `Office ファイルを ${failed} 件変換できませんでした（変換できないファイルにしたもの以外は、次の回に変換し直す）`,
  );
}

/**
 * 1 件を変換して記録する。変換しているあいだにファイルが消されるか、重なって動いた回が先に記録しても、PDF と表紙が残らないよう、置く前に予約する。
 * 置き場所は変換するたびに変える。同じ場所に置くと、途中で止まった前の回の予約の回収と重なったとき、置いたばかりのものが消える
 */
async function convertOfficeFile(deps: PreviewDeps, attachment: Attachment): Promise<void> {
  const { id, storageKey, contentType } = attachment;
  if (!isPreviewable(contentType)) throw new Error(`${contentType} は変換しない種類です`);
  const unavailable = () =>
    deps.attachments.savePreview(id, { status: 'unavailable' }, deps.clock.now());
  const fail = (problem: string) =>
    failFile(
      problem,
      () => deps.attachments.countPreviewFailure(id),
      unavailable,
      '変換できないファイル',
    );
  const stored = await deps.storage.get(storageKey);
  if (stored === null) return fail(withoutBody(id));
  const conversion = await deps.converter.toPdf(stored.body, contentType);
  if (conversion.kind === 'interrupted') return fail(`添付ファイル ${id} の変換が途中で切れた`);
  if (conversion.kind === 'unconvertible') {
    await unavailable();
    return;
  }
  const { pdf } = conversion;
  const reading = await deps.contents.read(pdf, 'application/pdf');
  if (reading === 'interrupted') return fail(readingInterrupted(id));
  const pages = reading?.pdf ?? null;
  if (pages === null) {
    await unavailable();
    return;
  }
  const prefix = `attachment-variants/${id}/${deps.ids.newId()}`;
  const pdfStorageKey = `${prefix}/preview.pdf`;
  const { bytes, width, height } = pages.cover;
  const cover: StoredImage = {
    storageKey: `${prefix}/preview-cover.webp`,
    contentType: 'image/webp',
    width,
    height,
  };
  await putReserved(
    deps,
    [
      { key: pdfStorageKey, bytes: pdf, contentType: 'application/pdf' },
      { key: cover.storageKey, bytes, contentType: cover.contentType },
    ],
    (now) =>
      deps.attachments.savePreview(
        id,
        { status: 'ready', pdfStorageKey, pageCount: pages.pageCount, cover },
        now,
      ),
  );
}

/** 作ったものを、予約してから置いて記録する。記録できなければ、すぐに回収されるよう予約し直す */
async function putReserved(
  deps: Pick<AttachmentDeps, 'storage' | 'storageCleanups' | 'clock'>,
  files: { key: string; bytes: Uint8Array; contentType: string }[],
  save: (now: Date) => Promise<boolean>,
): Promise<void> {
  const reserve = async (dueAt: Date) => {
    for (const { key } of files) await deps.storageCleanups.reserve(key, dueAt);
  };
  await reserve(new Date(deps.clock.now().getTime() + REGISTRATION_LIMIT_MS));
  for (const { key, bytes, contentType } of files) await deps.storage.put(key, bytes, contentType);
  const now = deps.clock.now();
  if (!(await save(now))) await reserve(now);
}

/** 1 回のジョブで小さくする写真の数。1 枚 1 秒ほどなので、写真の多いノートでも数分で済み、1 分ごとの次の回を長く待たせない数にする */
const SMALL_IMAGE_BATCH = 30;

type SmallImageDeps = Pick<
  AttachmentDeps,
  'attachments' | 'storage' | 'storageCleanups' | 'ids' | 'clock'
> & { images: ImageShrinker };

/**
 * まだ小さくしていない写真を小さくし、置いて記録する（ジョブ処理が 1 分ごとに呼ぶ）。作り終えるまでは、読む画面も本体を読む。
 * 動く画像、小さくしても軽くならない写真、描けない写真は、本体のまま送ると記録して、試し直さない。
 * 失敗の扱いと、途中で止まったときの振る舞いは convertPendingOfficeFiles と同じ。小さくしようとした数を返す
 */
export async function shrinkPendingImages(deps: SmallImageDeps & Stoppable): Promise<number> {
  return forEachPending(
    deps,
    await deps.attachments.listPendingSmallImages(SMALL_IMAGE_BATCH),
    (attachment) => shrinkImage(deps, attachment),
    (id) => deps.attachments.postponePreview(id, deps.clock.now()),
    (failed) =>
      `写真を ${failed} 枚小さくできませんでした（本体のまま送ることにしたもの以外は、次の回に試し直す）`,
  );
}

/** 1 枚を小さくして記録する。置き場所を毎回変えるわけは convertOfficeFile と同じ */
async function shrinkImage(deps: SmallImageDeps, attachment: Attachment): Promise<void> {
  const { id, storageKey, contentType } = attachment;
  if (!isShrinkableContentType(contentType))
    throw new Error(`${contentType} は小さくしない種類です`);
  const keepOriginal = () => deps.attachments.saveSmallImage(id, null, deps.clock.now());
  const fail = (problem: string) =>
    failFile(
      problem,
      () => deps.attachments.countPreviewFailure(id),
      keepOriginal,
      '本体のまま送るファイル',
    );
  const stored = await deps.storage.get(storageKey);
  if (stored === null) return fail(withoutBody(id));
  const drawn = isAnimated(stored.body, contentType)
    ? null
    : await deps.images.shrink(stored.body, contentType, SMALL_IMAGE_WIDTH);
  if (drawn === 'interrupted') return fail(`写真 ${id} を小さくしている途中で切れた`);
  if (drawn === null || drawn.bytes.byteLength >= stored.body.byteLength) {
    await keepOriginal();
    return;
  }
  const { bytes, ...size } = drawn;
  const small: StoredImage = {
    storageKey: `attachment-variants/${id}/${deps.ids.newId()}/small.webp`,
    contentType: 'image/webp',
    ...size,
  };
  await putReserved(
    deps,
    [{ key: small.storageKey, bytes, contentType: small.contentType }],
    (now) => deps.attachments.saveSmallImage(id, small, now),
  );
}

/** 使われなくなった添付を残しておく時間 */
const KEEP_UNUSED_MS = 24 * 60 * 60 * 1000;
/** 使われているかを 1 度に調べるファイルの数。1 度ごとにコメントの本文をすべて見るので、小さくすると遅くなる */
const USAGE_BATCH = 5000;

/**
 * ノート（下書き・公開中の版・過去の版）にもコメントにも「このサイトについて」にも、人に確認を頼んだ原稿にも、残っている画像の編集のもとにも使われないまま 24 時間たった添付を消し、消した数を返す（ジョブ処理が毎時呼ぶ）。
 * 使われていないことに気づいた時刻を記録し、24 時間後もそのままなら消す。使われ始めたら記録を消すので、数え直しになる。
 * 途中で止まっても、次の回がいまの状態から調べ直す。実体は、同じトランザクションで書く予約からジョブ（cleanUpStorage）が消す
 * 使用の確認後に本文の保存が先に確定すると、保存側が未使用の記録を消す。整理が先に確定した場合は、存在しない URL も本文に書ける。
 */
export async function deleteUnusedAttachments(
  deps: Pick<
    AttachmentDeps,
    'attachments' | 'notes' | 'comments' | 'settingGroups' | 'peerReviews' | 'clock'
  >,
): Promise<number> {
  const now = deps.clock.now();
  const since = new Date(now.getTime() - KEEP_UNUSED_MS);
  let deleted = 0;
  let after: string | null = null;
  for (;;) {
    const ids: string[] = await deps.attachments.listIds(after, USAGE_BATCH);
    const last = ids.at(-1);
    if (last === undefined) return deleted;
    after = last;
    const used = new Set(await deps.notes.usedAttachmentIds(ids));
    const rest = ids.filter((id) => !used.has(id));
    for (const id of await deps.comments.usedAttachmentIds(rest)) used.add(id);
    // 原稿は下書きを写して作るので、ノートのあとに調べる。逆だと、間に頼んでから下書きを直したファイルを、どちらでも見落とす
    for (const id of await deps.peerReviews.usedAttachmentIds(rest)) used.add(id);
    for (const { attachmentId } of await siteGuideFiles(deps)) {
      if (rest.includes(attachmentId)) used.add(attachmentId);
    }
    for (const id of await deps.attachments.editSourcesAmong(rest)) used.add(id);
    const unused = rest.filter((id) => !used.has(id));
    await deps.attachments.recordUsage({ used: [...used], unused }, now);
    deleted += await deps.attachments.deleteUnused(unused, since, now);
  }
}
