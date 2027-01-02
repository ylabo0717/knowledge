import type { Size } from './figure-zoom';

/**
 * 書く画面での画像の編集の計算。編集は並びで持ち、座標は、その編集をしたときに見えていた向きの画素にする。
 * 描くのは lib/image-canvas.ts、操作は app/notes/photo-dialog.tsx。
 * この 3 つは編集を開いたときにだけ読み込む。本文から編集できる画像を探す photoImages は lib/body-images.ts に置く
 */

export interface Point {
  x: number;
  y: number;
}

export interface Area extends Point, Size {}

/** 選べる色と、その色を地にした番号と文字に使う、読める色。値は globals.css の --color-mark-* */
export const LABEL_INK = {
  red: 'white',
  yellow: 'black',
  green: 'white',
  blue: 'white',
  black: 'white',
  white: 'black',
} as const;

export type MarkColor = keyof typeof LABEL_INK;

/** 選べる線の太さと、残る範囲に合わせた太さにかける倍率 */
export const LINE_WIDTHS = { thin: 0.5, medium: 1, thick: 2 };

export interface LineStyle {
  color: MarkColor;
  width: keyof typeof LINE_WIDTHS;
}

/** 線で描く形。描いたときに選んであった色と太さを持ち続ける */
export type LineShape = { line: LineStyle } & (
  | { tool: 'arrow'; from: Point; to: Point }
  | { tool: 'rect' | 'ellipse'; area: Area }
);

/** 引いて描く形 */
type Shape = LineShape | { tool: 'blur'; area: Area };

/** 引いて作る編集 */
export type DrawnEdit = Shape | { tool: 'crop'; area: Area };

/** 番号か文字を置くか、label 番目（0 から、見えている印の中で）の印を動かす編集。at は印の中心。番号は、置いた順に 1 から振る。color は地の色で、置いたときのまま変わらない */
export type PlacedEdit =
  | { tool: 'number'; color: MarkColor; at: Point }
  | { tool: 'text'; color: MarkColor; at: Point; text: string }
  | { tool: 'move'; label: number; at: Point };

/** 1 回の編集。rotate は右に 90 度回す */
export type ImageEdit = DrawnEdit | PlacedEdit | { tool: 'rotate' };

/** 画像の上で使うツール */
export type ImageTool = Exclude<ImageEdit['tool'], 'move' | 'rotate'>;

/** 印を書く所と、書く文字。形はこの 2 つで決まる */
interface LabelText {
  at: Point;
  text: string;
}

/** 画像に書く印。番号と文字は、同じ形で描く */
export interface Label extends LabelText {
  color: MarkColor;
}

/** 編集を当てた結果。座標は、回したあとの向きの画素にそろえてある */
export interface Picture extends Size {
  /** 右に 90 度回した回数（0〜3） */
  turns: number;
  /** 切り抜いて残る範囲。切り抜いていなければ画像の全体 */
  visible: Area;
  shapes: readonly Shape[];
  /** 形の上に重ねる印。あとからぼかしても、印は隠れない */
  labels: readonly Label[];
  /** 置いた番号の数 */
  numbers: number;
}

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

/* ---------- 回す・動かす ---------- */

/** height の高さの画像を右に 90 度回すと、点が移る位置 */
const turnPoint = ({ x, y }: Point, height: number): Point => ({ x: height - y, y: x });

const turnArea = ({ x, y, width, height }: Area, whole: number): Area => ({
  ...turnPoint({ x, y: y + height }, whole),
  width: height,
  height: width,
});

const turnShape = (shape: Shape, height: number): Shape =>
  shape.tool === 'arrow'
    ? { ...shape, from: turnPoint(shape.from, height), to: turnPoint(shape.to, height) }
    : { ...shape, area: turnArea(shape.area, height) };

/**
 * 編集を順に当てる。回すと、それまでに描いたものも一緒に回る。印は位置だけが移り、文字はいつも読める向きに描く。
 * 印は、残る範囲の端で文字が切れない所に寄せて返す。寄せた位置は次の編集に引き継がないので、回して元の向きに戻すと元の所に戻る
 */
export function pictureOf({ width, height }: Size, edits: readonly ImageEdit[]): Picture {
  const picture = edits.reduce(applyEdit, {
    width,
    height,
    turns: 0,
    visible: { x: 0, y: 0, width, height },
    shapes: [],
    labels: [],
    numbers: 0,
  });
  const { labels, visible } = picture;
  return {
    ...picture,
    labels: labels.map((label) => ({ ...label, at: keepInside(label, visible) })),
  };
}

function applyEdit(picture: Picture, edit: ImageEdit): Picture {
  const { width, height, visible, labels } = picture;
  switch (edit.tool) {
    case 'rotate': {
      return {
        ...picture,
        width: height,
        height: width,
        turns: (picture.turns + 1) % 4,
        visible: turnArea(visible, height),
        shapes: picture.shapes.map((shape) => turnShape(shape, height)),
        labels: labels.map((label) => ({ ...label, at: turnPoint(label.at, height) })),
      };
    }
    case 'crop': {
      const left = intersect(visible, edit.area);
      // 見えている所の中心が切り落とされた印は、なくなる
      const kept = labels.filter((label) => {
        const { x, y } = keepInside(label, visible);
        return x >= left.x && x <= left.x + left.width && y >= left.y && y <= left.y + left.height;
      });
      return { ...picture, visible: left, labels: kept };
    }
    case 'move':
      return {
        ...picture,
        labels: labels.map((label, index) =>
          index === edit.label ? { ...label, at: edit.at } : label,
        ),
      };
    case 'number': {
      const numbers = picture.numbers + 1;
      const { at, color } = edit;
      return { ...picture, numbers, labels: [...labels, { at, color, text: String(numbers) }] };
    }
    case 'text': {
      const { at, color, text } = edit;
      return { ...picture, labels: [...labels, { at, color, text }] };
    }
    default:
      return { ...picture, shapes: [...picture.shapes, edit] };
  }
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

/** 画像の上を from から to まで引いた操作。line は、引き始めたときに選んであった線の色と太さ */
export interface Drag {
  tool: DrawnEdit['tool'];
  line: LineStyle;
  from: Point;
  to: Point;
}

/** 引いて作る編集。minimum（画像の画素）より小さければ、押しただけとみなして null */
export function drawnEdit({ tool, line, from, to }: Drag, minimum: number): DrawnEdit | null {
  const area: Area = {
    x: Math.min(from.x, to.x),
    y: Math.min(from.y, to.y),
    width: Math.abs(from.x - to.x),
    height: Math.abs(from.y - to.y),
  };
  if (tool === 'arrow') {
    return Math.hypot(area.width, area.height) < minimum ? null : { tool, line, from, to };
  }
  if (Math.min(area.width, area.height) < minimum) return null;
  if (tool === 'crop' || tool === 'blur') return { tool, area };
  return { tool, line, area: tool === 'ellipse' ? ellipseArea(from, area) : area };
}

/** 短い辺が長い辺のこの割合以上なら、円を描こうとしたとみなす。マウスや指では、ちょうど同じ長さに引けない */
const CIRCLE_RATIO = 0.85;

/** from から引いて area を囲んだ丸の範囲。円は、短い辺を直径にして引き始めの角に付けるので、画像の外に出ない */
function ellipseArea(from: Point, area: Area): Area {
  const diameter = Math.min(area.width, area.height);
  if (diameter / Math.max(area.width, area.height) < CIRCLE_RATIO) return area;
  return {
    x: from.x === area.x ? from.x : from.x - diameter,
    y: from.y === area.y ? from.y : from.y - diameter,
    width: diameter,
    height: diameter,
  };
}

/* ---------- ぼかし ---------- */

/**
 * ぼかす範囲を、色を平均する区切りに分ける。元の文字を読み戻せないよう、区切りは次のどれよりも小さくしない。
 * - 24 画素
 * - 画像の短い辺の 25 分の 1（画面の写真のふつうの文字の 2 倍ほど）
 * - 範囲の短い辺の 4 分の 1（大きな文字だけを囲んだときのため）
 * 端に細い余りを残すと元の画素に近い色が出るので、余りは作らずに割り切る。
 * 区切りは、左上から行ごとに並べて返す
 */
export function blurBlocks(
  image: Size,
  area: Area,
): { columns: number; rows: number; blocks: Area[] } {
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
  const rows = spans(cuts(area.y, area.height));
  return {
    columns: columns.length,
    rows: rows.length,
    blocks: rows.flatMap((row) =>
      columns.map((column) => ({
        x: column.start,
        y: row.start,
        width: column.end - column.start,
        height: row.end - row.start,
      })),
    ),
  };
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

/** 普通の太さの線の幅（画素）。残る範囲の短い辺に合わせる */
const strokeWidth = ({ width, height }: Size) =>
  Math.max(3, Math.round(Math.min(width, height) / 160));

/** 線で描く形の SVG のパス。canvas でも画面に重ねる SVG でも、同じものを evenodd で塗る */
export function linePath(shape: LineShape, visible: Area): string {
  const width = Math.round(strokeWidth(visible) * LINE_WIDTHS[shape.line.width]);
  if (shape.tool === 'arrow') return arrowPath(shape.from, shape.to, width);
  const { area } = shape;
  const edge = shape.tool === 'rect' ? outline : ellipseOutline;
  // 線は範囲の内側に引く。線より細い範囲では、中を残さずに塗る
  const inset = Math.min(width, area.width / 2, area.height / 2);
  return (
    edge(area) +
    edge({
      x: area.x + inset,
      y: area.y + inset,
      width: area.width - inset * 2,
      height: area.height - inset * 2,
    })
  );
}

/** 矢印の形。先は to に届き、短い矢印では先の三角を線に合わせて小さくする */
function arrowPath(from: Point, to: Point, width: number): string {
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

/** 範囲に内接する楕円のパス */
function ellipseOutline({ x, y, width, height }: Area): string {
  const middle = y + height / 2;
  const half = (toX: number) => `A${width / 2} ${height / 2} 0 0 1 ${toX} ${middle}`;
  return `M${x} ${middle}${half(x + width)}${half(x)}Z`;
}

/** 切り抜いた左上を基準に、最後にぼかした範囲のうち見えている部分を原寸で確認する。 */
export function inspectionCenter({ visible, shapes }: Pick<Picture, 'visible' | 'shapes'>): Point {
  for (const edit of [...shapes].reverse()) {
    if (edit.tool !== 'blur') continue;
    const part = intersect(visible, edit.area);
    if (part.width > 0 && part.height > 0)
      return { x: part.x - visible.x + part.width / 2, y: part.y - visible.y + part.height / 2 };
  }
  return { x: visible.width / 2, y: visible.height / 2 };
}

/* ---------- 印（番号と文字） ---------- */

/** 印に書ける文字数 */
export const LABEL_MAX = 20;

/** 印の形と、文字を描く所 */
interface LabelBox extends Area {
  /** 文字の大きさ */
  font: number;
  baseline: number;
  textWidth: number;
}

/** 文字の大きさは普通の太さの線に合わせ、長い文でも細い画像でも、残る範囲に収める */
export function labelBox({ at, text }: LabelText, visible: Area): LabelBox {
  // 半角を全角の 0.6 と数えた長さ。描くときは、この幅に収める
  const length = [...text].reduce((sum, char) => sum + (char <= '\u007e' ? 0.6 : 1), 0);
  const wide = Math.max(1.6, length + 0.8);
  const font = Math.min(strokeWidth(visible) * 8, visible.width / wide, visible.height / 1.6);
  const width = font * wide;
  const height = font * 1.6;
  return {
    x: at.x - width / 2,
    y: at.y - height / 2,
    width,
    height,
    font,
    baseline: at.y + font * 0.36,
    textWidth: width - font * 0.6,
  };
}

/** 印の地の形（SVG のパス）。両端を丸くし、番号では円になる */
export function pillPath({ x, y, width, height }: Area): string {
  const r = height / 2;
  const arc = (toX: number, toY: number) => `A${r} ${r} 0 0 1 ${toX} ${toY}`;
  return `M${x + r} ${y}L${x + width - r} ${y}${arc(x + width - r, y + height)}L${x + r} ${y + height}${arc(x + r, y)}Z`;
}

/** 印の全体が残る範囲に入る、at にいちばん近い位置 */
export function keepInside(label: LabelText, visible: Area): Point {
  const { width, height } = labelBox(label, visible);
  const along = (at: number, start: number, length: number, size: number) =>
    Math.round(Math.min(start + length - size / 2, Math.max(start + size / 2, at)));
  return {
    x: along(label.at.x, visible.x, visible.width, width),
    y: along(label.at.y, visible.y, visible.height, height),
  };
}

/** point にある印が何番目か。なければ null。小さな印も指でつかめるよう、中心から reach までは印の上とみなす。重なれば、中心が近いほう */
export function labelAt(
  labels: readonly LabelText[],
  point: Point,
  visible: Area,
  reach: number,
): number | null {
  let found: { index: number; distance: number } | null = null;
  for (const [index, label] of labels.entries()) {
    const { width, height } = labelBox(label, visible);
    const x = Math.abs(point.x - label.at.x);
    const y = Math.abs(point.y - label.at.y);
    if (x > Math.max(reach, width / 2) || y > Math.max(reach, height / 2)) continue;
    const distance = Math.hypot(x, y);
    if (found === null || distance <= found.distance) found = { index, distance };
  }
  return found?.index ?? null;
}
