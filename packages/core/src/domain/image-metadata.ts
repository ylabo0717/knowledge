import type { ImageContentType } from './attachment.js';

/**
 * 画像から、どこで・だれが撮ったかを示しうるメタデータを除く。
 * 描き直さず、ファイルの中の区切り（JPEG のセグメント、PNG・WebP のチャンク、GIF のブロック）を最後までたどり、
 * 見た目に要るものだけを、もとのバイト列のまま残す。知らない区切りは残さない。
 * 途中で切れているか壊れていて最後までたどれなければ、除ききれたと言えないので null。
 * GIF だけは、たどれたコマまでを残して閉じる（stripGif）
 */
export function stripImageMetadata(
  bytes: Uint8Array,
  contentType: ImageContentType,
): Uint8Array | null {
  return STRIPPERS[contentType](bytes);
}

const STRIPPERS: Record<ImageContentType, (bytes: Uint8Array) => Uint8Array | null> = {
  'image/jpeg': stripJpeg,
  'image/png': stripPng,
  'image/webp': stripWebp,
  'image/gif': stripGif,
};

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

/**
 * 残す部分を、先に確保したバッファーへ写して集める。区切りごとに部品を積まないので、
 * 小さな区切りが大量に並んでも（残すものと除くものが交互でも）メモリーは入力の大きさほどで済む。
 * 書き直したもの（Orientation だけの Exif など）で足りなくなれば広げる
 */
class Kept {
  private out: Uint8Array;
  private length = 0;
  /** まだ写していない、もとのバイト列の続いた範囲 */
  private runStart = 0;
  private runEnd = 0;

  constructor(
    private readonly source: Uint8Array,
    capacity = source.length,
  ) {
    this.out = new Uint8Array(capacity);
  }

  /** もとのバイト列の start から end まで */
  range(start: number, end: number): void {
    if (start !== this.runEnd) {
      this.flush();
      this.runStart = start;
    }
    this.runEnd = end;
  }

  /** 書き直したバイト列 */
  add(part: Uint8Array): void {
    this.flush();
    this.reserve(part.length);
    this.out.set(part, this.length);
    this.length += part.length;
  }

  /** 集めたもの */
  join(): Uint8Array {
    this.flush();
    return this.out.subarray(0, this.length);
  }

  private flush(): void {
    const size = this.runEnd - this.runStart;
    if (size === 0) return;
    this.reserve(size);
    this.out.set(this.source.subarray(this.runStart, this.runEnd), this.length);
    this.length += size;
    this.runStart = this.runEnd;
  }

  private reserve(size: number): void {
    if (this.length + size <= this.out.length) return;
    const grown = new Uint8Array(Math.max(this.out.length * 2, this.length + size));
    grown.set(this.out.subarray(0, this.length));
    this.out = grown;
  }
}

/** bytes の at から text（1 文字 1 バイト）が始まるか */
const startsWith = (bytes: Uint8Array, at: number, text: string) =>
  [...text].every((c, i) => bytes[at + i] === c.charCodeAt(0));

/** bytes の at からの 4 バイトの種類の名前（PNG・WebP のチャンク） */
export const fourCC = (bytes: Uint8Array, at: number) =>
  String.fromCharCode(bytes[at] ?? 0, bytes[at + 1] ?? 0, bytes[at + 2] ?? 0, bytes[at + 3] ?? 0);

const latin1 = (bytes: Uint8Array) => String.fromCharCode(...bytes);

export const view = (bytes: Uint8Array) =>
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/* ---------- JPEG ---------- */

const APP0 = 0xe0;
const APP1 = 0xe1;
const APP2 = 0xe2;
const APP14 = 0xee;
const SOS = 0xda;
const EOI = 0xd9;

/**
 * 画像のデータとして残す印。フレーム（SOF0〜3・5〜7・9〜11・13〜15）・ハフマン表（DHT）・算術符号の表（DAC）・
 * スキャン（SOS）・量子化表（DQT）・行数（DNL）・リスタートの間隔（DRI）・階層型の頭（DHP）・拡大（EXP）
 */
const IMAGE_DATA_MARKERS = new Set([
  0xc0,
  0xc1,
  0xc2,
  0xc3,
  0xc4,
  0xc5,
  0xc6,
  0xc7,
  0xc9,
  0xca,
  0xcb,
  0xcc,
  0xcd,
  0xce,
  0xcf,
  SOS,
  0xdb,
  0xdc,
  0xdd,
  0xde,
  0xdf,
]);

/**
 * 残すセグメント。画像のデータの印と、APPn のうち JFIF（APP0）・ICC プロファイル（APP2）・Adobe の色の変換（APP14）だけを、
 * 識別子を確かめて残す。Exif と XMP（APP1）、IPTC（APP13）、C2PA（APP11）、JFXX の縮小画像（APP0）などほかの APPn と、
 * コメント（COM）、予約された印（JPGn など）は除く
 */
function keepsJpegSegment(marker: number, bytes: Uint8Array, at: number): boolean {
  if (IMAGE_DATA_MARKERS.has(marker)) return true;
  if (marker === APP0) return startsWith(bytes, at + 4, 'JFIF\0');
  if (marker === APP2) return startsWith(bytes, at + 4, 'ICC_PROFILE\0');
  if (marker === APP14) return startsWith(bytes, at + 4, 'Adobe');
  return false;
}

/** 長さを持たない印（TEM・RST0〜7・SOI）。スキャンの外の、セグメントの位置には来ない */
const isStandaloneMarker = (marker: number) =>
  marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8);

const EXIF_ID = 'Exif\0\0';
const ORIENTATION_TAG = 0x0112;
const SHORT = 3;

/** Exif（APP1 のセグメント）の IFD0 の Orientation。1（そのまま）か、読めなければ null */
export function orientationOf(segment: Uint8Array): number | null {
  const tiff = segment.subarray(4 + EXIF_ID.length);
  const little = startsWith(tiff, 0, 'II');
  if (tiff.length < 8 || (!little && !startsWith(tiff, 0, 'MM'))) return null;
  const v = view(tiff);
  const ifd = v.getUint32(4, little);
  if (ifd + 2 > tiff.length) return null;
  const end = Math.min(ifd + 2 + v.getUint16(ifd, little) * 12, tiff.length);
  for (let entry = ifd + 2; entry + 12 <= end; entry += 12) {
    if (v.getUint16(entry, little) !== ORIENTATION_TAG) continue;
    if (v.getUint16(entry + 2, little) !== SHORT) return null;
    const orientation = v.getUint16(entry + 8, little);
    return orientation >= 2 && orientation <= 8 ? orientation : null;
  }
  return null;
}

/** Orientation だけを IFD0 に持つ Exif（APP1 のセグメント）。携帯電話で撮った写真を、除いたあとも正しい向きで表示させる */
function orientationExif(orientation: number): Uint8Array {
  return Uint8Array.from(
    [
      [0xff, APP1, 0, 34],
      [...EXIF_ID].map((c) => c.charCodeAt(0)),
      // TIFF の頭（ビッグエンディアン。IFD0 は 8 バイト目から）
      [0x4d, 0x4d, 0, 42, 0, 0, 0, 8],
      // IFD0 の項目は 1 つ（Orientation、SHORT、1 個）で、次の IFD（縮小画像）はない
      [0, 1],
      [ORIENTATION_TAG >> 8, ORIENTATION_TAG & 0xff, 0, SHORT, 0, 0, 0, 1, 0, orientation, 0, 0],
      [0, 0, 0, 0],
    ].flat(),
  );
}

/**
 * スキャン（SOS のセグメント）のあとの、符号化されたデータの終わり（次の印の 0xFF の位置）。
 * データの中の 0xFF は 0xFF 0x00 と書かれ、RST0〜7 の印もデータの続きなので読み飛ばす。
 * 印の前には詰め物の 0xFF が続きうるので、その次のバイトで印を見分ける。印がないまま終われば null
 */
function scanEnd(bytes: Uint8Array, from: number): number | null {
  for (let at = bytes.indexOf(0xff, from); at !== -1; ) {
    let next = at + 1;
    while (bytes[next] === 0xff) next++;
    const marker = bytes[next];
    if (marker === undefined) return null;
    if (marker !== 0x00 && (marker < 0xd0 || marker > 0xd7)) return at;
    at = bytes.indexOf(0xff, next + 1);
  }
  return null;
}

/**
 * SOI から EOI まで、スキャンのあいだ（プログレッシブ）も含めてすべてのセグメントをたどる。
 * EOI のあとに続くもの（Multi-Picture Format の 2 枚目の画像など。それぞれの Exif を持ちうる）は除く
 */
function stripJpeg(bytes: Uint8Array): Uint8Array | null {
  const kept = new Kept(bytes);
  kept.range(0, 2);
  let exifSeen = false;
  let pos = 2;
  for (;;) {
    const start = pos;
    if (bytes[pos] !== 0xff) return null;
    // 印の前の 0xFF は詰め物
    while (bytes[pos] === 0xff) pos++;
    const marker = bytes[pos++];
    if (marker === undefined || marker === 0x00 || isStandaloneMarker(marker)) return null;
    if (marker === EOI) {
      kept.range(start, pos);
      return kept.join();
    }
    if (pos + 2 > bytes.length) return null;
    const length = ((bytes[pos] ?? 0) << 8) | (bytes[pos + 1] ?? 0);
    const end = pos + length;
    if (length < 2 || end > bytes.length) return null;
    if (marker === APP1 && startsWith(bytes, pos + 2, EXIF_ID) && !exifSeen) {
      exifSeen = true;
      const orientation = orientationOf(bytes.subarray(pos - 2, end));
      if (orientation !== null) kept.add(orientationExif(orientation));
    } else if (keepsJpegSegment(marker, bytes, pos - 2)) {
      kept.range(start, end);
    }
    pos = end;
    if (marker === SOS) {
      const dataEnd = scanEnd(bytes, pos);
      if (dataEnd === null) return null;
      kept.range(pos, dataEnd);
      pos = dataEnd;
    }
  }
}

/* ---------- PNG ---------- */

/**
 * 残すチャンク。必須のチャンクと、見た目に関わる補助のチャンク（透過・色・物理的な大きさ・APNG のアニメーション）だけ。
 * Exif（eXIf）、文字（tEXt・zTXt・iTXt。XMP も入る）、日時（tIME）、C2PA（caBX）などほかは除く
 */
const PNG_KEPT_CHUNKS: ReadonlySet<string> = new Set([
  'IHDR',
  'PLTE',
  'IDAT',
  'IEND',
  'tRNS',
  'gAMA',
  'cHRM',
  'sRGB',
  'iCCP',
  'cICP',
  'mDCV',
  'cLLI',
  'sBIT',
  'bKGD',
  'pHYs',
  'acTL',
  'fcTL',
  'fdAT',
]);

/** 署名から IEND までのチャンクをたどる。IEND のあとに続くものは除く */
function stripPng(bytes: Uint8Array): Uint8Array | null {
  const kept = new Kept(bytes);
  kept.range(0, 8);
  const v = view(bytes);
  for (let pos = 8; pos + 12 <= bytes.length; ) {
    // 長さ（4）・種類（4）・中身・CRC（4）
    const end = pos + 12 + v.getUint32(pos);
    if (end > bytes.length) return null;
    const type = fourCC(bytes, pos + 4);
    if (PNG_KEPT_CHUNKS.has(type)) kept.range(pos, end);
    if (type === 'IEND') return kept.join();
    pos = end;
  }
  return null;
}

/* ---------- WebP ---------- */

/** 残すチャンク。画像（VP8・VP8L・アルファ）・アニメーション・ICC プロファイルと、それらを示す VP8X だけ。EXIF・XMP などは除く */
const WEBP_KEPT_CHUNKS: ReadonlySet<string> = new Set(['VP8 ', 'VP8L', 'ALPH', 'ANIM', 'ICCP']);

/** ANMF のフレームの中に残すチャンク。画像だけ */
const WEBP_FRAME_CHUNKS: ReadonlySet<string> = new Set(['VP8 ', 'VP8L', 'ALPH']);

/** VP8X の、EXIF と XMP のチャンクがあることを示す印 */
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

/** ANMF の頭（FourCC・大きさの 8 バイトと、位置・大きさ・表示時間・描き方の 16 バイト） */
const ANMF_HEAD = 24;

/**
 * from から to までのチャンクをたどり、visit に種類・始まり・中身の終わり・詰め物を含む終わりを渡す。
 * チャンクが to を越えるか、visit が false を返せば false
 */
function walkWebpChunks(
  bytes: Uint8Array,
  from: number,
  to: number,
  visit: (type: string, pos: number, dataEnd: number, end: number) => boolean,
): boolean {
  const v = view(bytes);
  for (let pos = from; pos < to; ) {
    if (pos + 8 > to) return false;
    const dataEnd = pos + 8 + v.getUint32(pos + 4, true);
    // 中身の大きさが奇数なら、1 バイトの詰め物が付く
    const end = dataEnd + ((dataEnd - pos) % 2);
    if (end > to || !visit(fourCC(bytes, pos), pos, dataEnd, end)) return false;
    pos = end;
  }
  return true;
}

/** ANMF のフレームを、頭と画像のチャンクだけで作り直す */
function stripAnimationFrame(bytes: Uint8Array, pos: number, dataEnd: number): Uint8Array | null {
  if (dataEnd < pos + ANMF_HEAD) return null;
  const frame = new Kept(bytes, dataEnd - pos);
  const walked = walkWebpChunks(bytes, pos + ANMF_HEAD, dataEnd, (type, at, _, end) => {
    if (WEBP_FRAME_CHUNKS.has(type)) frame.range(at, end);
    return true;
  });
  if (!walked) return null;
  const head = bytes.slice(pos, pos + ANMF_HEAD);
  const images = frame.join();
  view(head).setUint32(4, ANMF_HEAD - 8 + images.length, true);
  return concat([head, images]);
}

/** RIFF の大きさの分のチャンクをたどる。RIFF の外に続くものは除く */
function stripWebp(bytes: Uint8Array): Uint8Array | null {
  const riffEnd = 8 + view(bytes).getUint32(4, true);
  if (riffEnd > bytes.length) return null;
  const kept = new Kept(bytes);
  kept.range(0, 12);
  const walked = walkWebpChunks(bytes, 12, riffEnd, (type, pos, dataEnd, end) => {
    if (type === 'VP8X') {
      if (dataEnd - pos !== 18) return false;
      const vp8x = bytes.slice(pos, end);
      vp8x[8] = (vp8x[8] ?? 0) & ~(VP8X_EXIF | VP8X_XMP);
      kept.add(vp8x);
    } else if (type === 'ANMF') {
      const frame = stripAnimationFrame(bytes, pos, dataEnd);
      if (frame === null) return false;
      kept.add(frame);
    } else if (WEBP_KEPT_CHUNKS.has(type)) {
      kept.range(pos, end);
    }
    return true;
  });
  if (!walked) return null;
  const out = kept.join();
  view(out).setUint32(4, out.length - 8, true);
  return out;
}

/* ---------- GIF ---------- */

/** 論理画面か画像の記述子の packed のバイトが示す、色の表のバイト数 */
const colorTableSize = (packed: number) => (packed & 0x80 ? 3 * (2 << (packed & 0x07)) : 0);

/** pos から始まるデータの部分ブロック（大きさ・中身）の、大きさ 0 のブロックの次の位置。途中で切れていれば null */
function subBlocksEnd(bytes: Uint8Array, pos: number): number | null {
  for (let at = pos; at < bytes.length; ) {
    const size = bytes[at] ?? 0;
    at += 1 + size;
    if (size === 0) return at;
  }
  return null;
}

/** アニメーションの繰り返しを示すアプリケーション拡張。ほかのアプリケーション拡張（XMP など）は除く */
const GIF_KEPT_APPLICATIONS: ReadonlySet<string> = new Set(['NETSCAPE2.0', 'ANIMEXTS1.0']);

/** アプリケーション拡張の頭（0x21・0xFF と、大きさ 11 のブロック） */
const APPLICATION_HEAD = 14;

/**
 * 繰り返しのアプリケーション拡張（pos から end まで）の、残す範囲か書き直したもの。
 * 繰り返しの回数のブロック（大きさ 3、1 バイト目が 1）だけを残し、ほかのブロックは除く。回数のブロックがなければ null
 */
function loopingExtension(
  bytes: Uint8Array,
  pos: number,
  end: number,
): readonly [number, number] | Uint8Array | null {
  for (let at = pos + APPLICATION_HEAD; at < end - 1; at += 1 + (bytes[at] ?? 0)) {
    if (bytes[at] !== 3 || bytes[at + 1] !== 1) continue;
    // 頭のすぐあとに回数のブロックだけがあれば、もとのまま
    if (at === pos + APPLICATION_HEAD && at + 5 === end) return [pos, end];
    return concat([
      bytes.subarray(pos, pos + APPLICATION_HEAD),
      bytes.subarray(at, at + 4),
      Uint8Array.of(0),
    ]);
  }
  return null;
}

/** GIF の終わりの印（トレーラー） */
const GIF_TRAILER = Uint8Array.of(0x3b);

/**
 * 論理画面の記述子からトレーラーまで、ブロックをたどる。トレーラーのあとに続くものは除く。
 * トレーラーがない、途中で切れた、知らないブロックがある GIF も、ブラウザーはそこまでのコマを動かして見せるので断らず、
 * たどれたところまでを残してトレーラーで閉じる。残すのはたどれたブロックだけなので、メタデータは残らない。コマが 1 つもなければ null
 */
function stripGif(bytes: Uint8Array): Uint8Array | null {
  const headerEnd = 13 + colorTableSize(bytes[10] ?? 0);
  if (headerEnd > bytes.length) return null;
  const kept = new Kept(bytes);
  kept.range(0, headerEnd);
  let hasFrame = false;
  for (let pos = headerEnd; pos < bytes.length; ) {
    const introducer = bytes[pos];
    if (introducer === 0x2c) {
      // 画像の記述子（10）・色の表・LZW の最小の符号の長さ（1）・画像のデータ
      const end = subBlocksEnd(bytes, pos + 10 + colorTableSize(bytes[pos + 9] ?? 0) + 1);
      if (end === null) break;
      kept.range(pos, end);
      hasFrame = true;
      pos = end;
    } else if (introducer === 0x21) {
      const end = subBlocksEnd(bytes, pos + 2);
      if (end === null) break;
      const label = bytes[pos + 1];
      if (label === 0xf9) {
        // 描き方（Graphic Control Extension）は残す
        kept.range(pos, end);
      } else if (
        label === 0xff &&
        bytes[pos + 2] === 11 &&
        GIF_KEPT_APPLICATIONS.has(latin1(bytes.subarray(pos + 3, pos + APPLICATION_HEAD)))
      ) {
        const looping = loopingExtension(bytes, pos, end);
        if (looping instanceof Uint8Array) kept.add(looping);
        else if (looping !== null) kept.range(looping[0], looping[1]);
      }
      // コメント・プレーンテキスト・ほかのアプリケーション拡張は除く
      pos = end;
    } else {
      // トレーラーか、知らないブロック
      break;
    }
  }
  if (!hasFrame) return null;
  kept.add(GIF_TRAILER);
  return kept.join();
}
