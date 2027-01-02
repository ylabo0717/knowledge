import type { Point } from '../image-edit';

export const sequences = <T>(length: number, from: readonly T[]): T[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1, from).flatMap((rest) => from.map((one) => [...rest, one]));

export const image = { width: 800, height: 600 };
export const at = (x: number, y: number): Point => ({ x, y });

/** 文字の大きさが 32 画素になる 800×600 の画像での、印の半分の大きさだけ端から離した位置 */
export const clear = (point: Point, text: string, { width, height }: typeof image): Point => {
  const half = { ここ: 44.8, ここを押してください: 172.8 }[text] ?? 25.6;
  const along = (value: number, size: number, gap: number) =>
    Math.round(Math.max(gap, Math.min(size - gap, value)));
  return at(along(point.x, width, half), along(point.y, height, 25.6));
};

export const pointText = ({ x, y }: Point) => `${x},${y}`;
