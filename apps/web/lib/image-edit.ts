import type { Size } from './figure-zoom';

/**
 * 書く画面での画像の編集の計算。編集は並びで持ち、座標は、その編集をしたときに見えていた向きの画素にする。
 * 切り抜く範囲の計算は lib/image-crop.ts、描くのは lib/image-canvas.ts、操作は app/notes/photo-dialog.tsx。
 * この 4 つは編集を開いたときにだけ読み込む。本文から編集できる画像を探す photoImages は lib/body-images.ts に置く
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

/** 矢印の場所。bend は曲げて通す点で、まっすぐなら null */
interface ArrowPlace {
  from: Point;
  to: Point;
  bend: Point | null;
}

/** 線で描く形。色と太さは、描いたときに選んであったもの。選び直すまで変わらない */
type LineShape = { line: LineStyle } & (
  | ({ tool: 'arrow' } & ArrowPlace)
  | { tool: 'rect' | 'ellipse'; area: Area }
);

/** 引いて描く形 */
export type Shape = LineShape | { tool: 'blur'; area: Area };

/** 番号か文字を置く編集。at は印の中心。番号は、置いた順に 1 から振る。color は地の色 */
export type PlacedEdit =
  | { tool: 'number'; color: MarkColor; at: Point }
  | { tool: 'text'; color: MarkColor; at: Point; text: string };

/** 描いてあるものを直す編集。place は、動かしたあとの形に替える。style は、場所を変えずに色と太さだけを替える */
type ChangeEdit =
  { tool: 'place'; mark: Mark } | { tool: 'style'; id: number; style: Partial<LineStyle> };

/** 1 回の編集。crop は area だけを残し、rotate は右に 90 度回し、flip は左右を反転する */
export type ImageEdit =
  Shape | PlacedEdit | ChangeEdit | { tool: 'crop'; area: Area } | { tool: 'rotate' | 'flip' };

/** 画像の上で使うツール。select は、描いてあるものを選んで直す */
export type ImageTool = 'select' | 'crop' | (Shape | PlacedEdit)['tool'];

/** 印を書く所と、書く文字。形はこの 2 つで決まる */
interface LabelText {
  at: Point;
  text: string;
}

/** 画像に書く印。番号と文字は、同じ形で描く */
export interface Label extends LabelText {
  color: MarkColor;
}

/** 描いてあるもの。id は、それを描いた編集が並びの何番目か。取り消しても切り抜いても、ほかのものを指さない */
type Drawn<T> = T & { id: number };

/** 選んで直せるもの。ぼかしは、ずらすと隠した所が出てしまうので含めない */
export type Mark = Drawn<LineShape> | Drawn<Label>;
const isMark = <T extends Drawn<Shape> | Drawn<Label>>(one: T): one is Extract<T, Mark> =>
  'text' in one || one.tool !== 'blur';

/** 編集を当てた結果。座標は、反転して回したあとの向きの画素にそろえてある */
export interface Picture extends Size {
  /** 左右を反転してから turns だけ回すと、いまの向きになる */
  mirrored: boolean;
  /** 右に 90 度回した回数（0〜3） */
  turns: number;
  /** 切り抜いて残る範囲。切り抜いていなければ画像の全体 */
  visible: Area;
  shapes: readonly Drawn<Shape>[];
  /** 形の上に重ねる印。あとからぼかしても、印は隠れない */
  labels: readonly Drawn<Label>[];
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

/** 向かい合う 2 つの角で囲む範囲 */
export const areaBetween = (a: Point, b: Point): Area => ({
  x: Math.min(a.x, b.x),
  y: Math.min(a.y, b.y),
  width: Math.abs(a.x - b.x),
  height: Math.abs(a.y - b.y),
});

export const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** 範囲の外の点を、いちばん近い端に寄せる */
export const clampPoint = ({ x, y }: Point, area: Area): Point => ({
  x: clamp(x, area.x, area.x + area.width),
  y: clamp(y, area.y, area.y + area.height),
});

const mapArea = ({ x, y, width, height }: Area, move: (point: Point) => Point): Area =>
  areaBetween(move({ x, y }), move({ x: x + width, y: y + height }));

/** 描いたものの、場所を決めるすべての点を移す */
function mapPoints<T extends Shape | Label>(one: T, move: (point: Point) => Point): T {
  if ('text' in one) return { ...one, at: move(one.at) };
  if (one.tool !== 'arrow') return { ...one, area: mapArea(one.area, move) };
  const { from, to, bend } = one;
  return { ...one, from: move(from), to: move(to), bend: bend && move(bend) };
}

/**
 * 編集を順に当てる。回すか反転すると、それまでに描いたものも一緒に移る。印は位置だけが移り、文字はいつも読める向きに描く。
 * 印は、残る範囲の端で文字が切れない所に寄せて返す。寄せた位置は次の編集に引き継がないので、回して元の向きに戻すと元の所に戻る
 */
export function pictureOf({ width, height }: Size, edits: readonly ImageEdit[]): Picture {
  const picture = edits.reduce(applyEdit, {
    width,
    height,
    mirrored: false,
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

/** 残る範囲と描いたものを、まとめて移す */
const mapPicture = (picture: Picture, move: (point: Point) => Point): Picture => ({
  ...picture,
  visible: mapArea(picture.visible, move),
  shapes: picture.shapes.map((shape) => mapPoints(shape, move)),
  labels: picture.labels.map((label) => mapPoints(label, move)),
});

function applyEdit(picture: Picture, edit: ImageEdit, id: number): Picture {
  const { width, height, visible, shapes, labels } = picture;
  switch (edit.tool) {
    case 'rotate': {
      const turn = (point: Point) => turnPoint(point, height);
      return {
        ...mapPicture(picture, turn),
        width: height,
        height: width,
        turns: (picture.turns + 1) % 4,
      };
    }
    case 'flip': {
      const mirror = ({ x, y }: Point): Point => ({ x: width - x, y });
      return {
        ...mapPicture(picture, mirror),
        mirrored: !picture.mirrored,
        // 回したあとに反転するのは、反転してから逆に回すのと同じ
        turns: (4 - picture.turns) % 4,
      };
    }
    case 'crop': {
      const left = intersect(visible, edit.area);
      // 見えている所の中心が切り落とされた印は、なくなる
      const kept = labels.filter((label) => isInside(keepInside(label, visible), left));
      return { ...picture, visible: left, labels: kept };
    }
    case 'place': {
      const { mark } = edit;
      return 'text' in mark
        ? { ...picture, labels: labels.map((label) => (label.id === mark.id ? mark : label)) }
        : { ...picture, shapes: shapes.map((shape) => (shape.id === mark.id ? mark : shape)) };
    }
    case 'style': {
      const { id, style } = edit;
      const { color } = style;
      return {
        ...picture,
        shapes: shapes.map((shape) =>
          shape.id === id && shape.tool !== 'blur'
            ? { ...shape, line: { ...shape.line, ...style } }
            : shape,
        ),
        labels: labels.map((label) => (label.id === id && color ? { ...label, color } : label)),
      };
    }
    case 'number': {
      const numbers = picture.numbers + 1;
      const { at, color } = edit;
      return { ...picture, numbers, labels: [...labels, { id, at, color, text: String(numbers) }] };
    }
    case 'text': {
      const { at, color, text } = edit;
      return { ...picture, labels: [...labels, { id, at, color, text }] };
    }
    default:
      return { ...picture, shapes: [...shapes, { ...edit, id }] };
  }
}

/* ---------- 座標 ---------- */

export const isInside = ({ x, y }: Point, area: Area) =>
  x >= area.x && y >= area.y && x <= area.x + area.width && y <= area.y + area.height;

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
  tool: Shape['tool'];
  line: LineStyle;
  from: Point;
  to: Point;
}

/** 引いて描いた形。minimum（画像の画素）より小さければ、押しただけとみなして null */
export function drawnEdit({ tool, line, from, to }: Drag, minimum: number): Shape | null {
  const area = areaBetween(from, to);
  if (tool === 'arrow') {
    return Math.hypot(area.width, area.height) < minimum
      ? null
      : { tool, line, from, to, bend: null };
  }
  if (Math.min(area.width, area.height) < minimum) return null;
  if (tool === 'blur') return { tool, area };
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

/**
 * 線で描く形の SVG のパス。canvas でも画面に重ねる SVG でも、同じものを塗る。
 * 枠と丸の内側は、逆に回って抜く。重なりを抜く塗り方（evenodd）にすると、曲げた矢印の輪郭が自分と重なる所まで抜ける
 */
export function linePath(shape: LineShape, visible: Area): string {
  const width = Math.round(strokeWidth(visible) * LINE_WIDTHS[shape.line.width]);
  if (shape.tool === 'arrow') return arrowPath(shape, width);
  const { area } = shape;
  // 線は範囲の内側に引く。線より細い範囲では、中を残さずに塗る
  const inset = Math.min(width, area.width / 2, area.height / 2);
  const inner = {
    x: area.x + inset,
    y: area.y + inset,
    width: area.width - inset * 2,
    height: area.height - inset * 2,
  };
  return shape.tool === 'rect'
    ? outline(area) + outline({ ...inner, x: inner.x + inner.width, width: -inner.width })
    : ellipseOutline(area, 1) + ellipseOutline(inner, 0);
}

/** 曲線をなめらかに見せる、折れ線の数 */
const CURVE_STEPS = 32;

/** 矢印の中心の線。曲げてあれば、真ん中で bend を通る曲線を折れ線にする */
function arrowLine({ from, to, bend }: ArrowPlace): Point[] {
  if (bend === null) return [from, to];
  return Array.from({ length: CURVE_STEPS + 1 }, (_, i) => {
    const t = i / CURVE_STEPS;
    const at = (a: number, middle: number, b: number) =>
      (1 - t) * (1 - 2 * t) * a + 4 * t * (1 - t) * middle + t * (2 * t - 1) * b;
    return { x: at(from.x, bend.x, to.x), y: at(from.y, bend.y, to.y) };
  });
}

const between = (a: Point, b: Point) => Math.hypot(b.x - a.x, b.y - a.y);

/** 矢印の形。先は to に届き、短い矢印では先の三角を線に合わせて小さくする */
function arrowPath(arrow: ArrowPlace, width: number): string {
  const { to } = arrow;
  const line = arrowLine(arrow);
  const lengths = line.slice(1).map((point, i) => between(line[i] ?? point, point));
  const length = lengths.reduce((sum, one) => sum + one, 0);
  const head = Math.min(length, width * 5);
  // 先の三角の付け根までを、線として残す
  let left = length - head;
  let steps = 0;
  while (steps < lengths.length - 1 && left > (lengths[steps] ?? 0)) left -= lengths[steps++] ?? 0;
  const ratio = left / (lengths[steps] || 1);
  const start = line[steps] ?? to;
  const end = line[steps + 1] ?? to;
  const neck = { x: start.x + (end.x - start.x) * ratio, y: start.y + (end.y - start.y) * ratio };
  /** point から、a から b への向きの横に side だけ離れた点 */
  const beside = (point: Point, a: Point, b: Point, side: number) => {
    const long = between(a, b) || 1;
    const at = (n: number) => Number(n.toFixed(2));
    return `${at(point.x - ((b.y - a.y) / long) * side)} ${at(point.y + ((b.x - a.x) / long) * side)}`;
  };
  const edge = (side: number) => [
    ...line
      .slice(0, steps + 1)
      .map((point, i) => beside(point, line[i - 1] ?? point, line[i + 1] ?? to, side)),
    beside(neck, neck, to, side),
  ];
  const corners = [
    ...edge(width / 2),
    beside(neck, neck, to, head / 2),
    beside(to, neck, to, 0),
    beside(neck, neck, to, -head / 2),
    ...edge(-width / 2).reverse(),
  ];
  return `M${corners.join('L')}Z`;
}

/** 範囲を囲む四角のパス */
export const outline = ({ x, y, width, height }: Area) =>
  `M${x} ${y}L${x + width} ${y}L${x + width} ${y + height}L${x} ${y + height}Z`;

/** 範囲に内接する楕円のパス。sweep は回る向き */
function ellipseOutline({ x, y, width, height }: Area, sweep: 0 | 1): string {
  const middle = y + height / 2;
  const half = (toX: number) => `A${width / 2} ${height / 2} 0 0 ${sweep} ${toX} ${middle}`;
  return `M${x} ${middle}${half(x + width)}${half(x)}Z`;
}

/** 切り抜いた左上を基準に、最後にぼかした範囲のうち見えている部分を原寸で確認する。 */
export function inspectionCenter({
  visible,
  shapes,
}: {
  visible: Area;
  shapes: readonly Shape[];
}): Point {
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

/** point にある印。なければ null。小さな印も指でつかめるよう、中心から reach までは印の上とみなす。重なれば、中心が近いほう */
export function labelAt<T extends LabelText>(
  labels: readonly T[],
  point: Point,
  visible: Area,
  reach: number,
): T | null {
  let found: { label: T; distance: number } | null = null;
  for (const label of labels) {
    const { width, height } = labelBox(label, visible);
    const x = Math.abs(point.x - label.at.x);
    const y = Math.abs(point.y - label.at.y);
    if (x > Math.max(reach, width / 2) || y > Math.max(reach, height / 2)) continue;
    const distance = Math.hypot(x, y);
    if (found === null || distance <= found.distance) found = { label, distance };
  }
  return found?.label ?? null;
}

/* ---------- 選んで直す ---------- */

/** id のもの。取り消したか切り落として、なくなっていれば null */
export const markOf = ({ shapes, labels }: Picture, id: number | null): Mark | null =>
  [...shapes, ...labels].filter(isMark).find((mark) => mark.id === id) ?? null;

/** 選んだものの、つかんで形を変える所。角を引くと、向かいの角 opposite を保って大きさが変わる */
export type Handle =
  { part: 'from' | 'to' | 'bend'; at: Point } | { part: 'corner'; at: Point; opposite: Point };

/** 範囲の角を、隣り合う順に並べる */
const cornersOf = ({ x, y, width, height }: Area): [Point, Point, Point, Point] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
];

/** 番号と文字は、大きさを変えられないので空 */
export function handlesOf(mark: Mark): Handle[] {
  if ('text' in mark) return [];
  if (mark.tool === 'arrow') {
    const { from, to, bend } = mark;
    const middle = bend ?? { x: (from.x + to.x) / 2, y: (from.y + to.y) / 2 };
    return [
      { part: 'from', at: from },
      { part: 'bend', at: middle },
      { part: 'to', at: to },
    ];
  }
  return cornerHandles(mark.area);
}

/** 範囲の 4 つの角 */
export function cornerHandles(area: Area): Handle[] {
  const [a, b, c, d] = cornersOf(area);
  return [
    { part: 'corner', at: a, opposite: c },
    { part: 'corner', at: b, opposite: d },
    { part: 'corner', at: c, opposite: a },
    { part: 'corner', at: d, opposite: b },
  ];
}

/** point でつかむ所。小さな形では、つかむ所どうしの間を残して、全体を動かせるようにする */
export function handleAt(handles: readonly Handle[], point: Point, reach: number): Handle | null {
  const gaps = handles.slice(1).map(({ at }, i) => between(handles[i]?.at ?? at, at));
  const near = Math.min(reach, Math.max(reach / 3, Math.min(...gaps) / 3));
  let found: Handle | null = null;
  for (const handle of handles) {
    if (between(handle.at, point) > near) continue;
    if (found === null || between(handle.at, point) < between(found.at, point)) found = handle;
  }
  return found;
}

/** 点から線分までの長さ */
function awayFrom(point: Point, a: Point, b: Point): number {
  const long = between(a, b) ** 2 || 1;
  const along = ((point.x - a.x) * (b.x - a.x) + (point.y - a.y) * (b.y - a.y)) / long;
  const t = Math.min(1, Math.max(0, along));
  return between(point, { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
}

/** 丸の縁をたどる点の数 */
const ELLIPSE_STEPS = 48;

/** 線で描く形の、線をたどる点 */
function traceOf(shape: LineShape): Point[] {
  if (shape.tool === 'arrow') return arrowLine(shape);
  const { area } = shape;
  const corners = cornersOf(area);
  if (shape.tool === 'rect') return [...corners, corners[0]];
  return Array.from({ length: ELLIPSE_STEPS + 1 }, (_, i) => {
    const angle = (i / ELLIPSE_STEPS) * Math.PI * 2;
    return {
      x: area.x + (area.width / 2) * (1 + Math.cos(angle)),
      y: area.y + (area.height / 2) * (1 + Math.sin(angle)),
    };
  });
}

/** 線分のうち、area に入っている部分。なければ null */
function within(a: Point, b: Point, area: Area): [Point, Point] | null {
  let start = 0;
  let end = 1;
  const axes = [
    [a.x, b.x - a.x, area.x, area.x + area.width],
    [a.y, b.y - a.y, area.y, area.y + area.height],
  ] as const;
  for (const [from, by, low, high] of axes) {
    if (by === 0) {
      if (from < low || from > high) return null;
      continue;
    }
    const [enter, leave] = [(low - from) / by, (high - from) / by].sort((p, q) => p - q);
    start = Math.max(start, enter ?? 0);
    end = Math.min(end, leave ?? 1);
  }
  const along = (t: number) => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  return start > end ? null : [along(start), along(end)];
}

/** 枠か丸の、線で囲んだ中に point があるか */
function encloses(shape: LineShape, point: Point): boolean {
  if (shape.tool === 'arrow') return false;
  if (shape.tool === 'rect') return isInside(point, shape.area);
  const { x, y, width, height } = shape.area;
  // 中心から縁までを 1 として測る
  return Math.hypot(((point.x - x) * 2) / width - 1, ((point.y - y) * 2) / height - 1) <= 1;
}

/**
 * point で選ぶもの。なければ null。切り落として見えなくなった線は数えない。上に重なっている番号と文字が先で、次に、線がいちばん近い形。
 * 枠と丸は、囲んだ中を押しても選べる。同じ近さなら、あとに描いたもの
 */
export function markAt(
  { shapes, labels, visible }: Pick<Picture, 'shapes' | 'labels' | 'visible'>,
  point: Point,
  reach: number,
): Mark | null {
  const label = labelAt(labels, point, visible, reach);
  if (label !== null) return label;
  let found: { mark: Mark; distance: number } | null = null;
  for (const shape of shapes.filter(isMark)) {
    const trace = traceOf(shape);
    const seen = trace.slice(1).flatMap((end, i) => {
      const line = within(trace[i] ?? end, end, visible);
      return line === null ? [] : [awayFrom(point, ...line)];
    });
    if (seen.length === 0) continue;
    const distance = Math.min(...seen);
    if (distance > reach && !encloses(shape, point)) continue;
    if (found === null || distance <= found.distance) found = { mark: shape, distance };
  }
  return found?.mark ?? null;
}

/** 場所も形も見た目も同じか */
export const sameMark = (a: Mark, b: Mark) => JSON.stringify(a) === JSON.stringify(b);

/** 描いたものを、handle をつかんで（null なら全体を）by だけ引いた結果。残る範囲の外へは出さず、minimum より小さくはしない */
export function dragMark(
  mark: Mark,
  handle: Handle | null,
  by: Point,
  visible: Area,
  minimum: number,
): Mark {
  const shift = ({ x, y }: Point): Point => ({ x: x + by.x, y: y + by.y });
  if ('text' in mark) {
    return { ...mark, at: keepInside({ text: mark.text, at: shift(mark.at) }, visible) };
  }
  if (handle === null) return moveShape(mark, by, visible);
  const pulled = shift(handle.at);
  const inside = clampPoint(pulled, visible);
  const to = { x: Math.round(inside.x), y: Math.round(inside.y) };
  if (mark.tool !== 'arrow' && handle.part === 'corner') {
    const { tool, line } = mark;
    const drawn = drawnEdit({ tool, line, from: handle.opposite, to }, minimum);
    return drawn !== null && 'area' in drawn ? { ...mark, area: drawn.area } : mark;
  }
  if (mark.tool !== 'arrow' || handle.part === 'corner') return mark;
  if (handle.part === 'bend') {
    // ほぼまっすぐな所まで戻したら、まっすぐな矢印にする。手では、ちょうどには戻せない
    const straight = awayFrom(to, mark.from, mark.to) < minimum * 1.5;
    return { ...mark, bend: straight ? null : to };
  }
  const next = { ...mark, [handle.part]: to };
  return between(next.from, next.to) < minimum ? mark : next;
}

/** 形を崩さずに by だけ動かす。端が残る範囲の端に着いたら止める */
function moveShape(shape: Drawn<LineShape>, by: Point, visible: Area): Drawn<LineShape> {
  const points =
    shape.tool === 'arrow'
      ? [shape.from, shape.to, ...(shape.bend ? [shape.bend] : [])]
      : cornersOf(shape.area);
  const within = (wanted: number, places: number[], start: number, length: number) => {
    const before = start - Math.min(...places);
    const after = start + length - Math.max(...places);
    // 切り抜いて範囲からはみ出している形は、いまの所から中へ向けてだけ動かせる
    return Math.min(Math.max(0, after), Math.max(Math.min(0, before), wanted));
  };
  const x = within(
    by.x,
    points.map((point) => point.x),
    visible.x,
    visible.width,
  );
  const y = within(
    by.y,
    points.map((point) => point.y),
    visible.y,
    visible.height,
  );
  return mapPoints(shape, (point) => ({ x: point.x + x, y: point.y + y }));
}
