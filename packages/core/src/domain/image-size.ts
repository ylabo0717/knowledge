import { DIAGRAM_CONTENT_TYPE, diagramAttributes, type ImageContentType } from './attachment.js';
import { uint } from './bytes.js';
import { orientationOf } from './image-metadata.js';
import { type ImageSize, validSize } from './size.js';

/**
 * 画像を画面に出すときの縦横（ピクセル）。読む画面が、画像が届く前に場所を空けておくのに使う。
 * 描き直さずファイルの頭だけを読む。画像でないか、縦横を読めなければ null（場所を空けないだけで、画像は表示できる）
 */
export function imageSize(bytes: Uint8Array, contentType: string): ImageSize | null {
  const read = (READERS as Partial<Record<string, SizeReader>>)[contentType];
  return validSize(read?.(new Bytes(bytes)) ?? null);
}

/** 範囲の外（途中で切れたファイル）を NaN として読むバイト列。NaN の縦横は imageSize が捨てる */
class Bytes {
  constructor(readonly source: Uint8Array) {}

  u8(at: number): number {
    return this.source[at] ?? Number.NaN;
  }

  /** at からの length バイトを、上の桁から並んだ整数として読む */
  big(at: number, length: number): number {
    return uint(this.source, at, length);
  }

  /** at からの length バイトを、下の桁から並んだ整数として読む */
  little(at: number, length: number): number {
    let value = 0;
    for (let i = length - 1; i >= 0; i--) value = value * 0x100 + this.u8(at + i);
    return value;
  }
}

type SizeReader = (bytes: Bytes) => ImageSize | null;

const READERS: Record<ImageContentType | typeof DIAGRAM_CONTENT_TYPE, SizeReader> = {
  // 先頭のチャンクは必ず IHDR
  'image/png': (b) => ({ width: b.big(16, 4), height: b.big(20, 4) }),
  'image/gif': (b) => ({ width: b.little(6, 2), height: b.little(8, 2) }),
  'image/jpeg': jpegSize,
  'image/webp': webpSize,
  [DIAGRAM_CONTENT_TYPE]: diagramSize,
};

/** フレームの頭（SOF0〜15）の印。同じ並びにある DHT（C4）・JPG（C8）・DAC（CC）は除く */
const isFrame = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker);

const APP1 = 0xe1;
/** スキャンの始まり。フレームは必ずこれより前にある */
const SOS = 0xda;

/** フレームの縦横。Exif の Orientation が横倒しの向き（5〜8）なら、ブラウザーは回して出すので入れ替える */
function jpegSize(b: Bytes): ImageSize | null {
  let sideways = false;
  let at = 2;
  while (b.u8(at) === 0xff) {
    // 印の前の 0xFF は詰め物
    while (b.u8(at + 1) === 0xff) at++;
    const marker = b.u8(at + 1);
    if (marker === SOS) return null;
    if (isFrame(marker)) {
      const [height, width] = [b.big(at + 5, 2), b.big(at + 7, 2)];
      return sideways ? { width: height, height: width } : { width, height };
    }
    const length = b.big(at + 2, 2);
    // 印だけで終わるもの（EOI）と、切れているもの
    if (!(length >= 2)) return null;
    const end = at + 2 + length;
    if (marker === APP1) sideways ||= (orientationOf(b.source.subarray(at, end)) ?? 1) >= 5;
    at = end;
  }
  return null;
}

/** 先頭のチャンクの種類ごとに、縦横の書き方が違う */
function webpSize(b: Bytes): ImageSize | null {
  const data = 20;
  switch (String.fromCharCode(...b.source.subarray(12, 16))) {
    case 'VP8X':
      return { width: b.little(data + 4, 3) + 1, height: b.little(data + 7, 3) + 1 };
    case 'VP8L': {
      // 1 バイトの印のあとに、幅 - 1 と高さ - 1 が 14 ビットずつ並ぶ
      const packed = b.little(data + 1, 4);
      return { width: (packed % 0x4000) + 1, height: (Math.floor(packed / 0x4000) % 0x4000) + 1 };
    }
    case 'VP8 ':
      // 上の 2 ビットは拡大の印
      return { width: b.little(data + 6, 2) % 0x4000, height: b.little(data + 8, 2) % 0x4000 };
    default:
      return null;
  }
}

/** svg の width と height。割合や、ピクセルでない単位なら null */
function diagramSize(b: Bytes): ImageSize | null {
  const attributes = diagramAttributes(b.source);
  if (attributes === null) return null;
  const side = (name: string) =>
    Math.round(Number(new RegExp(`\\s${name}="([\\d.]+)(?:px)?"`).exec(attributes)?.[1]));
  return { width: side('width'), height: side('height') };
}
