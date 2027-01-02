import type { Size } from './figure-zoom';
import { type Area, areaBetween, clamp, clampPoint, type Point } from './image-edit';

/** 切り抜く範囲を決めるまでの計算。決めたあとは、lib/image-edit.ts の 1 つの編集になる */

/** 切り抜く範囲の縦横の比。free は決めず、original は切り抜く前の画像の比、custom は数で決める */
export const CROP_RATIOS = [
  'free',
  'original',
  '1:1',
  '4:3',
  '3:2',
  '16:9',
  '3:4',
  '2:3',
  '9:16',
  'custom',
] as const;
export type CropRatio = (typeof CROP_RATIOS)[number];

/** まだ切り抜いていない範囲。area は、囲んでいなければ null。drawn は手で囲んだ範囲で、比を選び直すたびに小さくならないよう、いつもここから合わせる。custom は、比を数で決めるときに入れた 2 つの数 */
export interface CropDraft {
  ratio: CropRatio;
  custom: { width: string; height: string };
  area: Area | null;
  drawn: Area | null;
}

export const noCrop: CropDraft = {
  ratio: 'free',
  custom: { width: '5', height: '4' },
  area: null,
  drawn: null,
};

/** 横を縦で割った比。決めないか、入れた数から比を作れなければ null */
export function ratioOf({ ratio, custom }: CropDraft, image: Size): number | null {
  if (ratio === 'free') return null;
  if (ratio === 'original') return image.width / image.height;
  const [width, height] =
    ratio === 'custom' ? [custom.width, custom.height] : (ratio.split(':') as [string, string]);
  const value = Number(width) / Number(height);
  // 割ると 0 や無限大になる極端な数も、比なしとして扱う
  return Number(width) > 0 && value > 0 && Number.isFinite(value) ? value : null;
}

/** 比を選んだときの範囲。いまの範囲（なければ全体）と同じ広さと中心のまま比に合わせ、visible に入るまで縮めて寄せる */
export function fitCrop(area: Area | null, ratio: number, visible: Area): Area {
  const now = area ?? visible;
  const wanted = Math.sqrt(now.width * now.height * ratio);
  const width = Math.min(wanted, visible.width, visible.height * ratio);
  const size = {
    width: Math.max(1, Math.round(width)),
    height: Math.max(1, Math.round(width / ratio)),
  };
  const along = (center: number, length: number, start: number, room: number) =>
    clamp(Math.round(center - length / 2), start, start + room - length);
  return {
    x: along(now.x + now.width / 2, size.width, visible.x, visible.width),
    y: along(now.y + now.height / 2, size.height, visible.y, visible.height),
    ...size,
  };
}

/**
 * from を角にして pulled まで引いた範囲。比があれば、引いた長さのうち余る向きに合わせて広げ、visible の端で止める。
 * minimum より小さければ、押しただけとみなして null
 */
export function drawCrop(
  from: Point,
  pulled: Point,
  ratio: number | null,
  visible: Area,
  minimum: number,
): Area | null {
  let to = clampPoint(pulled, visible);
  if (ratio !== null) {
    // 端に沿ってまっすぐ引いたときは、広げられる側へ広げる
    const right = to.x === from.x ? from.x < visible.x + visible.width : to.x > from.x;
    const down = to.y === from.y ? from.y < visible.y + visible.height : to.y > from.y;
    const wide = Math.min(
      Math.max(Math.abs(to.x - from.x), Math.abs(to.y - from.y) * ratio),
      right ? visible.x + visible.width - from.x : from.x - visible.x,
      (down ? visible.y + visible.height - from.y : from.y - visible.y) * ratio,
    );
    const [width, height] = [Math.round(wide), Math.round(wide / ratio)];
    to = { x: from.x + (right ? width : -width), y: from.y + (down ? height : -height) };
  }
  const area = areaBetween(from, to);
  return Math.min(area.width, area.height) < minimum ? null : area;
}

/** 大きさを変えずに by だけ動かす。visible の端で止める */
export const moveCrop = (area: Area, by: Point, visible: Area): Area => ({
  ...area,
  x: clamp(area.x + by.x, visible.x, visible.x + visible.width - area.width),
  y: clamp(area.y + by.y, visible.y, visible.y + visible.height - area.height),
});

/** 引いて area にした下書き。moved は、大きさを変えずに動かしたとき。手で囲んだ範囲の広さは残し、中心だけを動かした先に合わせる */
export function placeCrop(draft: CropDraft, area: Area, moved: boolean): CropDraft {
  const { drawn } = draft;
  if (!moved || drawn === null) return { ...draft, area, drawn: area };
  const x = area.x + (area.width - drawn.width) / 2;
  const y = area.y + (area.height - drawn.height) / 2;
  return { ...draft, area, drawn: { ...drawn, x, y } };
}

export const sameArea = (a: Area, b: Area | null): boolean =>
  b !== null && a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;

/** 切り抜くと変わる範囲。囲んでいないか、見えている全体のままなら null */
export const croppedArea = (area: Area | null, visible: Area): Area | null =>
  area !== null && (area.width < visible.width || area.height < visible.height) ? area : null;
