/** 人のアイコンの色の数。globals.css の --color-avatar-{1..AVATAR_TONES}-bg / -fg と揃える */
export const AVATAR_TONES = 5;

/** アイコンに出す 1 文字。名前の最初の文字（絵文字や結合文字も 1 文字として扱う）。空なら「?」 */
export function avatarInitial(name: string): string {
  const [first] = new Intl.Segmenter('ja', { granularity: 'grapheme' }).segment(name.trim());
  return first?.segment.toUpperCase() ?? '?';
}

/** 人ごとに決まる色の番号（1〜AVATAR_TONES）。ID から決めるので、名前が変わっても同じ色 */
export function avatarTone(userId: string): number {
  let hash = 0;
  for (const char of userId) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return (hash % AVATAR_TONES) + 1;
}

/** 上げる前に縮めるアイコンの一辺のピクセル数（API の上限 AVATAR_MAX_BYTES に十分収まる大きさ） */
export const AVATAR_SIZE = 256;

/** 幅 width・高さ height の画像から、短い辺を一辺にした真ん中の正方形を切り出す範囲（端数は切り捨て） */
export function centerSquare(
  width: number,
  height: number,
): { x: number; y: number; size: number } {
  const size = Math.min(width, height);
  return { x: Math.floor((width - size) / 2), y: Math.floor((height - size) / 2), size };
}
