/** 画像と動画の縦横（ピクセル） */
export interface ImageSize {
  width: number;
  height: number;
}

/** DB の integer に入る上限。PNG の仕様の上限でもある */
const MAX_SIDE = 0x7fffffff;

/** 縦横として使える値なら size のまま、読めていない（NaN）か、範囲の外なら null */
export function validSize(size: ImageSize | null): ImageSize | null {
  if (size === null) return null;
  const valid = [size.width, size.height].every((side) => side >= 1 && side <= MAX_SIDE);
  return valid ? size : null;
}
