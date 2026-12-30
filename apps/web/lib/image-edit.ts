import type { Size } from './figure-zoom';

/**
 * 書く画面での画像の編集の計算。編集は並びで持ち、座標はすべて元の画像の画素にする。
 * 描くのは lib/image-canvas.ts、操作は app/notes/photo-dialog.tsx。
 * この 3 つは編集を開いたときにだけ読み込む。本文から編集できる画像を探す photoImages は lib/body-images.ts に置く
 */

export interface Point {
  x: number;
  y: number;
}

export interface Area extends Point, Size {}

/** 1 回の編集 */
export type ImageEdit =
  | { tool: 'crop'; area: Area }
  | { tool: 'arrow'; from: Point; to: Point }
  | { tool: 'rect'; area: Area }
  | { tool: 'mosaic'; area: Area };

export type ImageTool = ImageEdit['tool'];

/* ---------- 編集の並び ---------- */

/** した編集と、元に戻した編集（どちらも末尾がいちばん新しい） */
export interface EditHistory {
  edits: readonly ImageEdit[];
  undone: readonly ImageEdit[];
}

export const noEdits: EditHistory = { edits: [], undone: [] };

export const addEdit = ({ edits }: EditHistory, edit: ImageEdit): EditHistory => ({
  edits: [...edits, edit],
  undone: [],
});

export function undoEdit(history: EditHistory): EditHistory {
  const last = history.edits.at(-1);
  if (last === undefined) return history;
  return { edits: history.edits.slice(0, -1), undone: [...history.undone, last] };
}

export function redoEdit(history: EditHistory): EditHistory {
  const last = history.undone.at(-1);
  if (last === undefined) return history;
  return { edits: [...history.edits, last], undone: history.undone.slice(0, -1) };
}

/* ---------- 座標 ---------- */

function intersect(a: Area, b: Area): Area {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  return {
    x,
    y,
    width: Math.max(0, Math.min(a.x + a.width, b.x + b.width) - x),
    height: Math.max(0, Math.min(a.y + a.height, b.y + b.height) - y),
  };
}

/** 切り抜いて残る範囲。切り抜いていなければ画像の全体 */
export const visibleArea = (image: Size, edits: readonly ImageEdit[]): Area =>
  edits.reduce((left, edit) => (edit.tool === 'crop' ? intersect(left, edit.area) : left), {
    x: 0,
    y: 0,
    width: image.width,
    height: image.height,
  });

/** 画面の位置を、画像の画素の位置にする。visible は box に見せている範囲で、外の位置は端に寄せる */
export function toImagePoint(
  { clientX, clientY }: { clientX: number; clientY: number },
  box: { left: number; top: number; width: number; height: number },
  visible: Area,
): Point {
  const along = (ratio: number, start: number, length: number) =>
    start + Math.round(Math.min(1, Math.max(0, ratio)) * length);
  return {
    x: along((clientX - box.left) / box.width, visible.x, visible.width),
    y: along((clientY - box.top) / box.height, visible.y, visible.height),
  };
}

/** from から to まで引いた線で囲む範囲 */
export const areaBetween = (from: Point, to: Point): Area => ({
  x: Math.min(from.x, to.x),
  y: Math.min(from.y, to.y),
  width: Math.abs(from.x - to.x),
  height: Math.abs(from.y - to.y),
});

/** from から to まで引いて作る編集。minimum（画像の画素）より小さければ、押しただけとみなして null */
export function drawnEdit(
  tool: ImageTool,
  from: Point,
  to: Point,
  minimum: number,
): ImageEdit | null {
  if (tool === 'arrow') {
    return Math.hypot(to.x - from.x, to.y - from.y) < minimum ? null : { tool, from, to };
  }
  const area = areaBetween(from, to);
  return Math.min(area.width, area.height) < minimum ? null : { tool, area };
}

/* ---------- モザイク ---------- */

/**
 * モザイクの範囲を、1 色にする区切りに分ける。元の文字を読み戻せないよう、区切りは次のどれよりも小さくしない。
 * - 24 画素
 * - 画像の短い辺の 25 分の 1（画面の写真のふつうの文字の 2 倍ほど）
 * - 範囲の短い辺の 4 分の 1（大きな文字だけを囲んだときのため）
 * 端に細い余りを残すと元の画素に近い色が出るので、余りは作らずに割り切る
 */
export function mosaicBlocks(image: Size, area: Area): Area[] {
  const smallest = Math.max(
    24,
    Math.min(image.width, image.height) / 25,
    Math.min(area.width, area.height) / 4,
  );
  const cuts = (start: number, length: number) => {
    // 端を画素に丸めると 1 画素まで縮むので、その分を足して数える
    const count = Math.max(1, Math.floor(length / (smallest + 1)));
    return Array.from({ length: count + 1 }, (_, i) => start + Math.round((i * length) / count));
  };
  const spans = (edges: number[]) =>
    edges.slice(1).map((end, i) => ({ start: edges[i] ?? end, end }));
  const columns = spans(cuts(area.x, area.width));
  return spans(cuts(area.y, area.height)).flatMap((row) =>
    columns.map((column) => ({
      x: column.start,
      y: row.start,
      width: column.end - column.start,
      height: row.end - row.start,
    })),
  );
}

/** 画素（RGBA の並び）の平均の色。色は 0〜255、alpha は 0〜1。透けた画素の色は、透けた分だけ軽く数える */
export function averageColor(pixels: Uint8ClampedArray) {
  let red = 0;
  let green = 0;
  let blue = 0;
  let weight = 0;
  for (let i = 0; i < pixels.length; i += 4) {
    const alpha = pixels[i + 3] ?? 0;
    red += (pixels[i] ?? 0) * alpha;
    green += (pixels[i + 1] ?? 0) * alpha;
    blue += (pixels[i + 2] ?? 0) * alpha;
    weight += alpha;
  }
  const mean = (sum: number) => (weight === 0 ? 0 : Math.round(sum / weight));
  return {
    red: mean(red),
    green: mean(green),
    blue: mean(blue),
    alpha: weight / 255 / (pixels.length / 4),
  };
}

/* ---------- 線 ---------- */

/** 矢印と枠の線の太さ（画素）。残る範囲の短い辺に合わせる */
export const strokeWidth = ({ width, height }: Size) =>
  Math.max(3, Math.round(Math.min(width, height) / 160));

/** 矢印の形（SVG のパス。canvas でも同じものを塗る）。先は to に届き、短い矢印では先の三角を線に合わせて小さくする */
export function arrowPath(from: Point, to: Point, width: number): string {
  const length = Math.hypot(to.x - from.x, to.y - from.y);
  const along = { x: (to.x - from.x) / length, y: (to.y - from.y) / length };
  const head = Math.min(length, width * 5);
  const point = (distance: number, side: number) => {
    const at = (n: number) => Number(n.toFixed(2));
    return `${at(from.x + along.x * distance - along.y * side)} ${at(
      from.y + along.y * distance + along.x * side,
    )}`;
  };
  const neck = length - head;
  const corners = [
    point(0, width / 2),
    point(neck, width / 2),
    point(neck, head / 2),
    point(length, 0),
    point(neck, -head / 2),
    point(neck, -width / 2),
    point(0, -width / 2),
  ];
  return `M${corners.join('L')}Z`;
}

/** 範囲を囲む四角のパス */
export const outline = ({ x, y, width, height }: Area) =>
  `M${x} ${y}L${x + width} ${y}L${x + width} ${y + height}L${x} ${y + height}Z`;

/** 枠の形（外と内の四角のパス。evenodd で塗る）。線は範囲の内側に引く */
export function framePath(area: Area, width: number): string {
  const inset = Math.min(width, area.width / 2, area.height / 2);
  return (
    outline(area) +
    outline({
      x: area.x + inset,
      y: area.y + inset,
      width: area.width - inset * 2,
      height: area.height - inset * 2,
    })
  );
}

/** 切り抜いた左上を基準に、最後に付けたモザイクのうち見えている部分を原寸で確認する。 */
export function inspectionCenter(visible: Area, edits: readonly ImageEdit[]): Point {
  for (const edit of [...edits].reverse()) {
    if (edit.tool !== 'mosaic') continue;
    const part = intersect(visible, edit.area);
    if (part.width > 0 && part.height > 0)
      return { x: part.x - visible.x + part.width / 2, y: part.y - visible.y + part.height / 2 };
  }
  return { x: visible.width / 2, y: visible.height / 2 };
}
