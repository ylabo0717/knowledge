import type { Attachment, ImageContentType } from './attachment.js';
import { fourCC } from './image-metadata.js';

/**
 * 読む画面に送る、小さくした写真の幅（ピクセル）。スマートフォンの画面（440px ほどまでで、1px を 3 つの点で描く）にも、
 * 細かい画面のパソコンの本文の幅（760px で、1px を 2 つの点で描く）にも足りる。足りないと、ブラウザーは本体のほうを読む
 */
export const SMALL_IMAGE_WIDTH = 1600;

/** 小さくする種類。GIF は動くものが多く、図（SVG）は文字なので小さくしない */
export const SHRINKABLE_CONTENT_TYPES = [
  'image/jpeg',
  'image/png',
  'image/webp',
] as const satisfies readonly ImageContentType[];
export type ShrinkableContentType = (typeof SHRINKABLE_CONTENT_TYPES)[number];

export const isShrinkableContentType = (
  contentType: string,
): contentType is ShrinkableContentType =>
  (SHRINKABLE_CONTENT_TYPES as readonly string[]).includes(contentType);

/** 小さくした写真。本体と同じストレージに置く */
export interface SmallImage {
  storageKey: string;
  contentType: 'image/webp';
  width: number;
  height: number;
}

/**
 * 小さくした写真の幅。もともと狭いか、小さくしない種類なら null。
 * 動く画像（isAnimated）と、小さくしても軽くならない写真は中身を見るまで分からないので、ここでは幅を返す。そのときは本体を送る
 */
export function smallImageWidth({
  contentType,
  imageSize,
}: Pick<Attachment, 'contentType' | 'imageSize'>): number | null {
  if (!isShrinkableContentType(contentType) || imageSize === null) return null;
  return imageSize.width > SMALL_IMAGE_WIDTH ? SMALL_IMAGE_WIDTH : null;
}

/** VP8X の、アニメーションがあることを示す印 */
const VP8X_ANIMATION = 0x02;

/** 動く PNG か WebP か。小さくすると 1 コマだけになるので、本体のまま送る */
export function isAnimated(bytes: Uint8Array, contentType: ShrinkableContentType): boolean {
  if (contentType === 'image/webp') {
    return fourCC(bytes, 12) === 'VP8X' && ((bytes[20] ?? 0) & VP8X_ANIMATION) !== 0;
  }
  if (contentType !== 'image/png') return false;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // 動く PNG は、最初の画像のデータ（IDAT）より前に acTL を持つ
  for (let at = 8; at + 8 <= bytes.length; at += 12 + view.getUint32(at)) {
    const type = fourCC(bytes, at + 4);
    if (type === 'acTL') return true;
    if (type === 'IDAT') return false;
  }
  return false;
}
