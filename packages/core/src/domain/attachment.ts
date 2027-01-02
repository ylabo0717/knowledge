import { uint } from './bytes.js';
import type { ImageSize } from './size.js';
import { detectVideoType, type VideoContentType } from './video.js';

/**
 * 添付ファイル。画像・図・動画・PDF・Office ファイル・HTML・テキスト（CSV を含む）を受け付ける。
 * 本文にはアプリの固定の URL（/files/{ID}/{ファイル名}）を書き、読めるかはそのファイルを使うノートで決める。
 * このパッケージは外部の製品（DB、検索、ストレージ、認証など）を一切 import しない。
 */

/** 書く画面で編集した画像の、もとの画像と編集。edit の形は API の契約が決め、中核は中を見ない */
export interface ImageEditing {
  sourceId: string;
  edit: unknown;
}

/** 受け付ける画像の種類 */
export type ImageContentType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/** アップロードしたファイルの情報 */
export interface Attachment {
  id: string;
  /** アップロードした人のユーザー ID */
  uploaderId: string;
  /** 本体を置いたストレージのキー */
  storageKey: string;
  /** アップロードしたときの元のファイル名 */
  filename: string;
  /** 中身から見分けた種類（MIME タイプ） */
  contentType: string;
  /** バイト数 */
  size: number;
  /** 中身の SHA-256（16 進数の小文字） */
  sha256: string;
  /** 画像・図・動画の、画面に出すときの縦横（imageSize・videoSize）。ほかの種類か、読めなければ null */
  imageSize: ImageSize | null;
  createdAt: Date;
}

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));

/**
 * 種類ごとの、中身の先頭のバイト列（マジックナンバー）。null の位置は何のバイトでもよい。
 * 拡張子と送られてきた Content-Type は信じず、これだけで見分ける。
 * SVG は文字で書いた図でスクリプトを含められるので入れない
 */
const IMAGE_SIGNATURES: readonly {
  contentType: ImageContentType;
  signature: readonly (number | null)[];
}[] = [
  { contentType: 'image/png', signature: [0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a] },
  { contentType: 'image/jpeg', signature: [0xff, 0xd8, 0xff] },
  { contentType: 'image/gif', signature: ascii('GIF87a') },
  { contentType: 'image/gif', signature: ascii('GIF89a') },
  // RIFF の次の 4 バイトはファイルの長さ
  {
    contentType: 'image/webp',
    signature: [...ascii('RIFF'), null, null, null, null, ...ascii('WEBP')],
  },
];

export const isImageType = (contentType: string): contentType is ImageContentType =>
  IMAGE_SIGNATURES.some((image) => image.contentType === contentType);

/** 中身の先頭のバイト列から、受け付ける画像の種類を見分ける。どれでもなければ null */
export function detectImageType(bytes: Uint8Array): ImageContentType | null {
  const found = IMAGE_SIGNATURES.find(
    ({ signature }) =>
      signature.length <= bytes.length && signature.every((b, i) => b === null || bytes[i] === b),
  );
  return found?.contentType ?? null;
}

/** 添付から描いた画像（PDF と、Word・PowerPoint を変換した PDF の 1 ページ目の表紙、小さくした写真）。本体と同じストレージに置く */
export interface StoredImage {
  storageKey: string;
  /** 画像の種類。いまは WebP だけ */
  contentType: 'image/webp';
  width: number;
  height: number;
}

/**
 * 中身を読む種類（READABLE_CONTENT_TYPES）の添付ファイルから、文字を読んだ結果（ジョブ処理がアップロードのあとに読む）。
 * pending はまだ読んでいない、unreadable は壊れているか、暗号化されているか、時間の上限までに読みきれなかった
 */
export type AttachmentContent =
  | { status: 'pending' }
  | { status: 'unreadable' }
  | {
      status: 'read';
      /** 取り出した文字の数（コードポイント）。文字そのものは大きいので、要るときだけ AttachmentRepository.findText で読む */
      textLength: number;
      /** PDF だけが持つもの。ほかの種類は null */
      pdf: PdfDetails | null;
    };

/** PDF のページ数と表紙 */
export interface PdfDetails {
  pageCount: number;
  cover: StoredImage;
}

/** ジョブ処理が記録する、中身を読んだ結果。text は normalizeContentText を通したもの */
export type AttachmentContentResult =
  { status: 'unreadable' } | { status: 'read'; text: string; pdf: PdfDetails | null };

/**
 * 1 つの添付ファイルから持つ文字の数（コードポイント）の上限。A4 で千ページを超える分にあたり、文書はまず超えない。
 * 検索は一致したファイルの文字をすべて読むので、大きなログや CSV の全部を持つと遅くなる。超えた分は捨てる
 */
export const CONTENT_TEXT_MAX = 2_000_000;

/**
 * 取り出した文字を、記録する形にする。空白しかなければ（画像だけの PDF など）文字がないことにして空にし、
 * CONTENT_TEXT_MAX を超えた分は捨てる。PostgreSQL の text に入らず、保存を失敗させる NUL（U+0000）も、読む側が除き忘れていれば除く
 */
export function normalizeContentText(extracted: string): string {
  const text = extracted.replaceAll('\u0000', '');
  if (!/\S/u.test(text)) return '';
  // コードポイントの数は、文字列の長さを超えない
  if (text.length <= CONTENT_TEXT_MAX) return text;
  let end = 0;
  for (let count = 0; count < CONTENT_TEXT_MAX && end < text.length; count++) {
    end += (text.codePointAt(end) ?? 0) > 0xffff ? 2 : 1;
  }
  return text.slice(0, end);
}

/** normalizeContentText が後ろを捨てた文字か。数だけで決めるので、ちょうど上限の数のファイルも捨てたとみなす */
export const contentIsTruncated = (textLength: number): boolean => textLength >= CONTENT_TEXT_MAX;

/** 受け付ける Office ファイルの種類。中の部品の名前で見分ける */
export type OfficeContentType =
  | 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  | 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  | 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  | 'application/msword'
  | 'application/vnd.ms-excel'
  | 'application/vnd.ms-powerpoint';

/**
 * PDF に変換して画面に表示する Office ファイルの種類（Word と PowerPoint）。Excel は印刷のページに分かれると表が読みにくいので、ダウンロードだけにする
 */
export const PREVIEWABLE_CONTENT_TYPES = [
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/msword',
  'application/vnd.ms-powerpoint',
] as const satisfies readonly OfficeContentType[];

export type PreviewableContentType = (typeof PREVIEWABLE_CONTENT_TYPES)[number];

export const isPreviewable = (contentType: string): contentType is PreviewableContentType =>
  (PREVIEWABLE_CONTENT_TYPES as readonly string[]).includes(contentType);

/**
 * Word と PowerPoint を画面に表示するための PDF（ジョブ処理がアップロードのあとに変換する）。pending はまだ変換していない、
 * unavailable は壊れているか、パスワードが掛かっているか、時間の上限までに変換しきれなかった
 */
export type PreviewState =
  | { status: 'pending' }
  | { status: 'unavailable' }
  | {
      status: 'ready';
      /** 変換した PDF の保存先のキー */
      pdfStorageKey: string;
      pageCount: number;
      cover: StoredImage;
    };

/** 受け付けるファイルの種類 */
export type AttachmentContentType =
  | ImageContentType
  | VideoContentType
  | OfficeContentType
  | 'application/pdf'
  /** パスワードを掛けた新しい形式の Office ファイル（docx・xlsx・pptx）。中身から Word・Excel・PowerPoint を見分けられない。古い形式は暗号化してもストリームの名前で見分けられる */
  | 'application/octet-stream'
  | typeof HTML_CONTENT_TYPE
  | typeof DIAGRAM_CONTENT_TYPE
  | 'text/plain';

/**
 * 中身（文字）を読んで、検索と API で使う種類。ほかの種類の中身は読まない。
 * Excel は、言葉で探す中身でなく、大きな表が索引を占めるので読まない。古い形式の Office は読める部品がなく、パスワードを掛けたものは開けず、画像の文字は読まない（OCR はしない）。
 * 種類を足すときは、search_documents.attachment_ids をマイグレーションで埋め直す（例: 0074_attachment_contents.sql）。埋め直さないと、前に公開したノートの添付が、公開し直すまで検索に出ない
 */
export const READABLE_CONTENT_TYPES = [
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'text/html',
  'text/plain',
] as const satisfies readonly AttachmentContentType[];
export type ReadableContentType = (typeof READABLE_CONTENT_TYPES)[number];

export const isReadableContentType = (contentType: string): contentType is ReadableContentType =>
  (READABLE_CONTENT_TYPES as readonly string[]).includes(contentType);

/** HTML の文書。本文の中に、画面から切り離した枠で表示する */
export const HTML_CONTENT_TYPE = 'text/html';

/**
 * 書く画面で描いた図。編集用のデータを持つ SVG で、描き直せる。
 * スクリプトを含みうるので、本文には <img>（スクリプトも外部の読み込みも動かない）で出し、それ以外では開かせない
 */
export const DIAGRAM_CONTENT_TYPE = 'image/svg+xml';

/**
 * 大きさの上限を分ける種類。画像は本文にそのまま出すので小さく、ほかはダウンロードするだけなので大きい
 */
export type AttachmentKind = 'image' | 'file';

export function attachmentKind(contentType: string): AttachmentKind {
  return contentType.startsWith('image/') ? 'image' : 'file';
}

/**
 * 中身から、受け付けるファイルの種類を見分ける。どれでもなければ null。
 * 拡張子と送られてきた Content-Type は信じない。ZIP（Office の新しい形式）と複合ファイル（古い形式）は、
 * 中の部品の名前まで見て Office のものだけを受け付ける（JAR や MSI などは断る）。
 * どの形でもなく、制御文字（タブ・改行・改ページ・ESC・SUB を除く）を含まないものはテキストとする。
 * 文字コードは問わない（日本語の CSV は Shift_JIS が多い）。UTF-16 は先頭の BOM で見分け、2 バイトずつ確かめる。
 * パスワードを掛けた新しい形式の Office ファイルは種類を見分けられないので application/octet-stream にする。
 * テキストのうち、HTML の文書として始まるもの（HTML_START）は HTML に、図のエディターの編集用のデータを持つ SVG（DIAGRAM_START）は図にする。
 * ほかの SVG や HTML の断片はテキストのまま
 */
export function detectAttachmentType(bytes: Uint8Array): AttachmentContentType | null {
  const image = detectImageType(bytes);
  if (image !== null) return image;
  const video = detectVideoType(bytes);
  if (video !== null) return video;
  if (startsWith(bytes, PDF_SIGNATURE)) return 'application/pdf';
  if (startsWith(bytes, ZIP_SIGNATURE)) return ooxmlType(bytes);
  if (startsWith(bytes, CFB_SIGNATURE)) return legacyOfficeType(bytes);
  if (!isPlainText(bytes)) return null;
  if (HTML_START.test(headOf(bytes))) return HTML_CONTENT_TYPE;
  return diagramAttributes(bytes) === null ? 'text/plain' : DIAGRAM_CONTENT_TYPE;
}

/** HEIC の写真が、先頭の箱（ftyp）に書く形式の名前。HEIF の共通の名前（mif1）は AVIF も書くので数えない */
const HEIC_BRANDS = ['heic', 'heix', 'heim', 'heis', 'hevc', 'hevx'];

/**
 * iPhone などが撮る HEIC の写真か。見られないブラウザーが多いので受け付けず、JPEG で書き出してもらう案内に使う。
 * 形式の名前は、箱の長さ・種類（4 バイトずつ）のあとに主な形式、版の番号をはさんで、互換の形式が 4 バイトずつ並ぶ
 */
export function isHeicPhoto(bytes: Uint8Array): boolean {
  const head = headOf(bytes);
  if (!head.startsWith('ftyp', 4)) return false;
  const [major = '', , ...compatible] = head.slice(8, uint(bytes, 0, 4)).match(/.{4}/gs) ?? [];
  return [major, ...compatible].some((brand) => HEIC_BRANDS.includes(brand));
}

/** 図（DIAGRAM_START）の svg の属性のうち、編集用のデータより前に書いたもの。図でなければ null */
export function diagramAttributes(bytes: Uint8Array): string | null {
  return DIAGRAM_START.exec(headOf(bytes))?.[1] ?? null;
}

const headOf = (bytes: Uint8Array) => String.fromCharCode(...bytes.subarray(0, HEAD_BYTES));

/** HTML の文書と図の始まりを探す範囲（バイト）。前に置いた長いコメント（ライセンスなど）があっても届く長さ */
const HEAD_BYTES = 4096;
/** UTF-8 の BOM・空白・コメントのあとの <!doctype html か <html。1 バイトを 1 文字として読んだ文字に当てる */
const HTML_START = /^(?:\xef\xbb\xbf)?(?:\s|<!--(?:(?!-->).)*-->)*<(?:!doctype\s+html|html)[\s>]/is;
/** UTF-8 の BOM・空白・XML の宣言・コメント・doctype のあとの <svg で、その content 属性に編集用のデータ（mxfile か mxGraphModel）を持つもの */
const DIAGRAM_START =
  /^(?:\xef\xbb\xbf)?(?:\s|<\?xml[^>]*>|<!--(?:(?!-->).)*-->|<!doctype[^>]*>)*<svg(\s[^>]*?)\bcontent="(?:&lt;|<)mx(?:file|graphmodel)\b/is;

const PDF_SIGNATURE = ascii('%PDF-');
const ZIP_SIGNATURE = [...ascii('PK'), 0x03, 0x04];
const CFB_SIGNATURE = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

const startsWith = (bytes: Uint8Array, signature: readonly number[]) =>
  signature.length <= bytes.length && signature.every((b, i) => bytes[i] === b);

/** タブ・改行・改ページ・復帰・SUB（古いファイルの終わりの印）・ESC（ISO-2022-JP）のほかの制御文字か */
const isControl = (c: number) =>
  c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0c && c !== 0x0d && c !== 0x1a && c !== 0x1b;

/** 1 バイトの値ごとの、制御文字なら 1 の表 */
const CONTROL_BYTES = Uint8Array.from({ length: 256 }, (_, byte) => (isControl(byte) ? 1 : 0));

function isPlainText(bytes: Uint8Array): boolean {
  // UTF-16 は BOM（FF FE か FE FF）で見分け、2 バイトの単位で確かめる（Excel の「Unicode テキスト」など）
  const littleEndian = bytes[0] === 0xff && bytes[1] === 0xfe;
  if (littleEndian || (bytes[0] === 0xfe && bytes[1] === 0xff)) {
    if (bytes.length % 2 !== 0) return false;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    for (let at = 2; at < bytes.length; at += 2) {
      if (isControl(view.getUint16(at, littleEndian))) return false;
    }
    return true;
  }
  // 500 MiB のファイルも待たせずに見終えるよう、1 バイトずつ関数を呼ばず、表を引く
  for (let at = 0; at < bytes.length; at++) {
    if (CONTROL_BYTES[bytes[at] ?? 0] === 1) return false;
  }
  return true;
}

/** 範囲の外を読んだら null を返すための、リトルエンディアンの読み取り */
function reader(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return {
    u16: (at: number) => (at >= 0 && at + 2 <= bytes.length ? view.getUint16(at, true) : null),
    u32: (at: number) => (at >= 0 && at + 4 <= bytes.length ? view.getUint32(at, true) : null),
  };
}

/** 新しい形式の Office（Office Open XML）の、中の部品の置き場と種類 */
const OOXML_PARTS: readonly [prefix: string, contentType: OfficeContentType][] = [
  ['word/', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['xl/', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['ppt/', 'application/vnd.openxmlformats-officedocument.presentationml.presentation'],
];

/**
 * ZIP の中央ディレクトリの名前を読み、[Content_Types].xml と word/・xl/・ppt/ の部品があれば Office の種類を返す。
 * 中央ディレクトリの終わりの記録（EOCD）は、末尾のコメント（65535 バイトまで）の手前にある
 */
function ooxmlType(bytes: Uint8Array): OfficeContentType | null {
  const r = reader(bytes);
  const EOCD = 0x06054b50;
  const lowest = Math.max(0, bytes.length - 22 - 0xffff);
  let eocd = -1;
  for (let at = bytes.length - 22; at >= lowest; at--) {
    if (r.u32(at) === EOCD) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) return null;
  const count = r.u16(eocd + 10) ?? 0;
  let at = r.u32(eocd + 16) ?? bytes.length;
  const names = new Set<string>();
  for (let i = 0; i < count; i++) {
    if (r.u32(at) !== 0x02014b50) return null;
    const nameLength = r.u16(at + 28);
    const extraLength = r.u16(at + 30);
    const commentLength = r.u16(at + 32);
    if (nameLength === null || extraLength === null || commentLength === null) return null;
    if (at + 46 + nameLength > bytes.length) return null;
    // 探す名前は ASCII だけなので、1 バイトを 1 文字として読む
    names.add(String.fromCharCode(...bytes.subarray(at + 46, at + 46 + nameLength)));
    at += 46 + nameLength + extraLength + commentLength;
  }
  if (!names.has('[Content_Types].xml')) return null;
  const found = OOXML_PARTS.find(([prefix]) => [...names].some((name) => name.startsWith(prefix)));
  return found?.[1] ?? null;
}

/** 古い形式の Office（複合ファイル）の、本体のストリームの名前と種類 */
const LEGACY_STREAMS: readonly [name: string, contentType: AttachmentContentType][] = [
  ['WordDocument', 'application/msword'],
  ['Workbook', 'application/vnd.ms-excel'],
  ['Book', 'application/vnd.ms-excel'],
  ['PowerPoint Document', 'application/vnd.ms-powerpoint'],
  // パスワードを掛けた新しい形式（docx・xlsx・pptx）は、暗号化した ZIP をこの名前のストリームに入れる
  ['EncryptedPackage', 'application/octet-stream'],
];

/**
 * 複合ファイル（Compound File Binary）のディレクトリを、FAT の鎖をたどってすべて読み、Office の本体のストリームの名前を探す。
 * 壊れた鎖で回り続けたり同じ番号を積み続けたりしないよう、一度たどったセクターには戻らない
 */
function legacyOfficeType(bytes: Uint8Array): AttachmentContentType | null {
  const r = reader(bytes);
  const shift = r.u16(0x1e);
  if (shift !== 9 && shift !== 12) return null;
  const sectorSize = 1 << shift;
  const sectors = Math.floor(bytes.length / sectorSize) - 1;
  const offset = (sector: number) => (sector + 1) * sectorSize;
  const END = 0xfffffffe;

  // FAT のセクターの番号は、ヘッダーに 109 個、続きは DIFAT のセクターの鎖にある
  // FAT のセクターはヘッダーに書いた数（0x2C）までしか集めない。壊れた DIFAT の鎖が番号を積み続けても止まる
  const fatCount = Math.min(r.u32(0x2c) ?? 0, sectors);
  const fatSectors: number[] = [];
  for (let i = 0; i < 109; i++) {
    const sector = r.u32(0x4c + i * 4);
    if (sector === null) return null;
    if (sector < sectors) fatSectors.push(sector);
  }
  let difat = r.u32(0x44) ?? END;
  const visitedDifat = new Set<number>();
  while (difat < sectors && !visitedDifat.has(difat) && fatSectors.length < fatCount) {
    visitedDifat.add(difat);
    const perSector = sectorSize / 4 - 1;
    for (let i = 0; i < perSector; i++) {
      const sector = r.u32(offset(difat) + i * 4);
      if (sector !== null && sector < sectors) fatSectors.push(sector);
    }
    difat = r.u32(offset(difat) + perSector * 4) ?? END;
  }
  const next = (sector: number) => {
    const perSector = sectorSize / 4;
    const fat = fatSectors[Math.floor(sector / perSector)];
    if (fat === undefined) return null;
    return r.u32(offset(fat) + (sector % perSector) * 4);
  };

  const names = new Set<string>();
  let sector = r.u32(0x30);
  const visitedDirectory = new Set<number>();
  while (sector !== null && sector < sectors && !visitedDirectory.has(sector)) {
    visitedDirectory.add(sector);
    for (let entry = offset(sector); entry < offset(sector) + sectorSize; entry += 128) {
      const length = r.u16(entry + 0x40);
      if (length === null || length < 2 || length > 64) continue;
      let name = '';
      for (let i = 0; i < length - 2; i += 2) name += String.fromCharCode(r.u16(entry + i) ?? 0);
      names.add(name);
    }
    sector = next(sector);
  }
  const found = LEGACY_STREAMS.find(([name]) => names.has(name));
  return found?.[1] ?? null;
}

const FILES_PATH = '/files/';

/**
 * 本文に書くファイルの URL のパス（/files/{ID}/{ファイル名}）。ファイル名は URL に使えない文字と、
 * Markdown のリンクを閉じてしまう括弧を符号にする
 */
export function attachmentPath(attachment: Pick<Attachment, 'id' | 'filename'>): string {
  const name = encodeURIComponent(attachment.filename).replace(
    /[()]/g,
    (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${FILES_PATH}${attachment.id}/${name}`;
}

/** 本文の /files/{ID}/ から ID を取り出す正規表現（大文字と小文字は区別しない）。PostgreSQL の正規表現としても同じ意味になる */
export const FILE_ID_PATTERN = `${FILES_PATH}([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/`;

const FILE_ID_IN_PATH = new RegExp(FILE_ID_PATTERN, 'gi');

/**
 * 本文が使っているファイルの ID（本文の /files/{ID}/ の ID）を、重なりを除いて出てきた順に返す。小文字にそろえる。
 * 画像の記法かリンクかは問わない。ノートの保存の口は、書く本文からこれで note_attachments を作る
 */
export function attachmentIdsIn(markdown: string): string[] {
  return [
    ...new Set(Array.from(markdown.matchAll(FILE_ID_IN_PATH), ([, id = '']) => id.toLowerCase())),
  ];
}

/** 本文を before から after に書き換えたときに、新しく入ったファイルの ID */
export function newAttachmentIds(before: string, after: string): string[] {
  const already = new Set(attachmentIdsIn(before));
  return attachmentIdsIn(after).filter((id) => !already.has(id));
}

/** ノートの本文に、ファイル attachmentId を書き入れた人 */
export interface AttachmentWriter {
  attachmentId: string;
  writerId: string;
}

/**
 * 本文を before から after に書き換えたときに、writerId の人が書き入れたファイル（after に新しく入ったもの）。
 * 記録は、本文から外しても、ノートを完全に消すまで残す。前の版に戻したり、ほかの人が段落を切り取って貼り直したりしても、また読めるようにするため
 */
export function newAttachmentWriters(
  before: string,
  after: string,
  writerId: string,
): AttachmentWriter[] {
  return newAttachmentIds(before, after).map((attachmentId) => ({ attachmentId, writerId }));
}

/** ノートの持ち主と、本文にファイルを書き入れた人の記録 */
export interface NoteAttachmentWriters {
  ownerId: string;
  writers: readonly AttachmentWriter[];
}

/** 書き入れた人の記録に、ファイルと人の組があるかを答える関数を作る。ファイルの数だけ尋ねても、記録は読み直さない */
export function writerLookup(
  writers: readonly AttachmentWriter[],
): (writer: AttachmentWriter) => boolean {
  const keyOf = ({ attachmentId, writerId }: AttachmentWriter) => `${attachmentId} ${writerId}`;
  const keys = new Set(writers.map(keyOf));
  return (writer) => keys.has(keyOf(writer));
}

/**
 * ノートにファイル attachmentIds を書き入れた人（ファイルの順）。だれの記録もないファイルは、記録のない前の版のアプリが書いたもので、
 * そのときに書けたのは持ち主だけなので、持ち主が書き入れたものとする
 */
export function writersOf(
  { ownerId, writers }: NoteAttachmentWriters,
  attachmentIds: readonly string[],
): AttachmentWriter[] {
  const recorded = new Map<string, AttachmentWriter[]>();
  for (const { attachmentId, writerId } of writers) {
    const known = recorded.get(attachmentId) ?? [];
    known.push({ attachmentId, writerId });
    recorded.set(attachmentId, known);
  }
  return attachmentIds.flatMap(
    (attachmentId) => recorded.get(attachmentId) ?? [{ attachmentId, writerId: ownerId }],
  );
}

/**
 * ノートにファイル attachmentId を writerId の人が書き入れたかを答える関数を作る。だれの記録もないファイルの扱いは writersOf と同じ。
 * ファイルの数だけ尋ねても、記録は読み直さない
 */
export function writtenIn({
  ownerId,
  writers,
}: NoteAttachmentWriters): (writer: AttachmentWriter) => boolean {
  const isRecorded = writerLookup(writers);
  const recordedFiles = new Set(writers.map((w) => w.attachmentId));
  return (writer) =>
    isRecorded(writer) || (writer.writerId === ownerId && !recordedFiles.has(writer.attachmentId));
}
