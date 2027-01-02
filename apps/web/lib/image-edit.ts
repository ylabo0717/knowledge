import type { ImageEditing } from '@knowledge/contract';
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

/**
 * 1 回の編集。形は契約（packages/contract の imageEdit）から導く。ここで書き直すと、片方だけに足した欄が保存のときに落ちる。
 * crop は area だけを残し、margin は見えている範囲の side の外に size だけ白い余白を足す。rotate は右に 90 度回し、flip は左右を反転する。
 * place・style・reword は描いてあるものを直す。place は、動かしたあとの形に替える。style は、場所を変えずに見た目だけを、reword は文字だけを替える
 */
export type ImageEdit = ImageEditing['edits'][number];
type EditBy<T extends ImageEdit['tool']> = Extract<ImageEdit, { tool: T }>;

/** 線で描く形。色と太さは、描いたときに選んであったもの。選び直すまで変わらない。矢印の bend は曲げて通す点で、まっすぐなら null */
type LineShape = Extract<ImageEdit, { line: unknown }>;
export type LineStyle = LineShape['line'];

export type Blur = EditBy<'blur'>;
export type BlurStyle = Pick<Blur, 'strength'>;

/** 選べるぼかしの強さと、色を平均する区切りの下限にかける倍率。下限そのものが、文字を読み戻せない弱さの限りなので、1 より小さいものは足さない */
export const BLUR_STRENGTHS = { normal: 1, strong: 2, strongest: 4 };

/** 選べる見た目。線は色と太さを、印は色を、ぼかしは強さを使う */
export type MarkStyle = LineStyle & BlurStyle;

/** 矢印の場所 */
type ArrowPlace = Pick<Extract<LineShape, { tool: 'arrow' }>, 'from' | 'to' | 'bend'>;

/** 引いて描く形 */
export type Shape = LineShape | Blur;

/** 番号・文字・吹き出しを置く編集。at は印の中心で、tip は吹き出しが指す点。番号は、置いた順に 1 から振る。color は地の色 */
export type PlacedEdit = EditBy<'number' | 'text' | 'callout'>;

/** 余白を足す側 */
export const SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type Side = (typeof SIDES)[number];

/** 画像の上で使うツール。select は、描いてあるものを選んで直す */
export type ImageTool = 'select' | 'crop' | 'margin' | (Shape | PlacedEdit)['tool'];

/** 印を書く所と、書く文字。tip があれば、そこを指す吹き出しになる。形はこの 3 つで決まる */
interface LabelText {
  at: Point;
  text: string;
  tip?: Point;
}

/** 画像に書く印。番号と文字は、同じ形で描く */
export type Label = { color: MarkColor; at: Point; text: string } & (
  | { tool: 'number' | 'text'; tip?: undefined }
  | { tool: 'callout'; tip: Point }
);

/** 描いてあるもの。id は、それを描いた編集が並びの何番目か。取り消しても切り抜いても、ほかのものを指さない */
type Drawn<T> = T & { id: number };

/** 動かして直せるもの。ぼかしは、ずらすと隠した所が出てしまうので含めない */
export type Mark = Drawn<LineShape> | Drawn<Label>;
/** 選んで見た目を直せるもの */
export type Picked = Mark | Drawn<Blur>;
export const isMark = <T extends Picked>(one: T): one is Extract<T, Mark> =>
  'text' in one || one.tool !== 'blur';

/** 見せる範囲。stroke は、普通の太さの線の幅（画素）で、印の文字もこれに合わせる */
export interface View extends Area {
  stroke: number;
}

/** 編集を当てた結果。座標は、反転して回したあとの向きの画素にそろえてある */
export interface Picture extends Size {
  /** 左右を反転してから turns だけ回すと、いまの向きになる */
  mirrored: boolean;
  /** 右に 90 度回した回数（0〜3） */
  turns: number;
  /** 切り抜いて残る範囲と、足した余白。どちらもしていなければ画像の全体 */
  visible: View;
  /** もとの画像の全体が来る所 */
  frame: Area;
  /** もとの画像のうち見せる所。visible のここより外は、余白にする。切り抜いた所は、あとから余白を足しても出さない */
  photo: Area;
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

/** 置いた文字を書き直す。続けて打った分は、まとめて 1 回の編集にする */
export function rewordLabel(history: EditHistory, id: number, text: string): EditHistory {
  const last = history.edits.at(-1);
  const same = last?.tool === 'reword' && last.id === id && history.undone.length === 0;
  return addEdit(same ? undoEdit(history) : history, { tool: 'reword', id, text });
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
  if ('text' in one) {
    return { ...one, at: move(one.at), ...(one.tip && { tip: move(one.tip) }) };
  }
  if (one.tool === 'pen') return { ...one, points: one.points.map(move) };
  if (one.tool !== 'arrow') return { ...one, area: mapArea(one.area, move) };
  const { from, to, bend } = one;
  return { ...one, from: move(from), to: move(to), bend: bend && move(bend) };
}

/** 画像全体の座標を移す。回す・反転する・余白の分だけずらすときに使う */
const mapPicture = (picture: Picture, move: (point: Point) => Point): Picture => ({
  ...picture,
  visible: { ...picture.visible, ...mapArea(picture.visible, move) },
  frame: mapArea(picture.frame, move),
  photo: mapArea(picture.photo, move),
  shapes: picture.shapes.map((shape) => mapPoints(shape, move)),
  labels: picture.labels.map((label) => mapPoints(label, move)),
});

/**
 * 編集を順に当てる。回すか反転すると、それまでに描いたものも一緒に移る。印は位置だけが移り、文字はいつも読める向きに描く。
 * 印は、残る範囲の端で文字が切れない所に寄せて返す。寄せた位置は次の編集に引き継がないので、回して元の向きに戻すと元の所に戻る
 */
export function pictureOf({ width, height }: Size, edits: readonly ImageEdit[]): Picture {
  const whole = { x: 0, y: 0, width, height };
  const picture = edits.reduce(applyEdit, {
    width,
    height,
    mirrored: false,
    turns: 0,
    visible: viewOf(whole),
    frame: whole,
    photo: whole,
    shapes: [],
    labels: [],
    numbers: 0,
  });
  const { labels, visible } = picture;
  return {
    ...picture,
    labels: labels.map((label) => ({ ...label, at: placeLabel(label, visible) })),
  };
}

function applyEdit(picture: Picture, edit: ImageEdit, id: number): Picture {
  const { width, height, visible, shapes, labels } = picture;
  switch (edit.tool) {
    case 'rotate':
      return {
        ...mapPicture(picture, (point) => turnPoint(point, height)),
        width: height,
        height: width,
        turns: (picture.turns + 1) % 4,
      };
    case 'flip':
      return {
        ...mapPicture(picture, ({ x, y }) => ({ x: width - x, y })),
        mirrored: !picture.mirrored,
        // 回したあとに反転するのは、反転してから逆に回すのと同じ
        turns: (4 - picture.turns) % 4,
      };
    case 'crop': {
      const left = viewOf(intersect(visible, edit.area), visible.stroke);
      // すっかり切り落とした線とぼかしは、あとから余白を足しても出てこない。端にかかる線は、余白の上に続きも描く
      const shown = shapes.filter((shape) => paints(shape, left));
      // 見えている所の中心が切り落とされた印は、なくなる。指す点だけが切り落とされた吹き出しは、つかみ直せるよう端を指す
      const kept = labels
        .filter((label) => isInside(placeLabel(label, visible), left))
        .map((label) => (label.tip ? { ...label, tip: clampPoint(label.tip, left) } : label));
      const photo = intersect(picture.photo, left);
      return { ...picture, visible: left, photo, shapes: shown, labels: kept };
    }
    case 'margin': {
      const { side, size } = edit;
      const level = side === 'left' || side === 'right';
      const grown = {
        x: visible.x - (side === 'left' ? size : 0),
        y: visible.y - (side === 'top' ? size : 0),
        stroke: visible.stroke,
        width: visible.width + (level ? size : 0),
        height: visible.height + (level ? 0 : size),
      };
      // 座標が 0 より小さくならないよう、はみ出した分だけ全体をずらす
      const by = { x: Math.max(0, -grown.x), y: Math.max(0, -grown.y) };
      const moved = mapPicture({ ...picture, visible: grown }, ({ x, y }) => ({
        x: x + by.x,
        y: y + by.y,
      }));
      return {
        ...moved,
        width: Math.max(width + by.x, moved.visible.x + grown.width),
        height: Math.max(height + by.y, moved.visible.y + grown.height),
      };
    }
    case 'place': {
      const { mark } = edit;
      return 'text' in mark
        ? { ...picture, labels: labels.map((label) => (label.id === mark.id ? mark : label)) }
        : { ...picture, shapes: shapes.map((shape) => (shape.id === mark.id ? mark : shape)) };
    }
    case 'style': {
      const { id, style } = edit;
      const { strength, ...line } = style;
      const { color } = line;
      return {
        ...picture,
        shapes: shapes.map((shape) =>
          shape.id !== id
            ? shape
            : shape.tool === 'blur'
              ? { ...shape, strength: strength ?? shape.strength }
              : { ...shape, line: { ...shape.line, ...line } },
        ),
        labels: labels.map((label) => (label.id === id && color ? { ...label, color } : label)),
      };
    }
    case 'reword': {
      const { id, text } = edit;
      return {
        ...picture,
        labels: labels.map((label) => (label.id === id ? { ...label, text } : label)),
      };
    }
    case 'number': {
      const numbers = picture.numbers + 1;
      return {
        ...picture,
        numbers,
        labels: [...labels, { ...edit, id, text: String(numbers) }],
      };
    }
    case 'text':
    case 'callout':
      return { ...picture, labels: [...labels, { ...edit, id }] };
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

/** 画像の上を from から to まで引いた操作。見た目は、引き始めたときに選んであったもの */
export type Drag = { from: Point; to: Point } & (
  | { tool: Exclude<LineShape['tool'], 'pen'>; line: LineStyle }
  | ({ tool: 'blur' } & BlurStyle)
);

/** 引いて描いた形。minimum（画像の画素）より小さければ、押しただけとみなして null */
export function drawnEdit(drag: Drag, minimum: number): Shape | null {
  const { from, to } = drag;
  const area = areaBetween(from, to);
  if (drag.tool === 'arrow') {
    return Math.hypot(area.width, area.height) < minimum
      ? null
      : { tool: drag.tool, line: drag.line, from, to, bend: null };
  }
  if (Math.min(area.width, area.height) < minimum) return null;
  if (drag.tool === 'blur') return { tool: drag.tool, area, strength: drag.strength };
  const { tool, line } = drag;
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
 * ぼかす範囲を、色を平均する区切りに分ける。元の文字を読み戻せないよう、区切りは次のどれよりも小さくしない。強くすると、その 2 倍か 4 倍にする。
 * - 24 画素
 * - 画像の短い辺の 25 分の 1（画面の写真のふつうの文字の 2 倍ほど）
 * - 範囲の短い辺の 4 分の 1（大きな文字だけを囲んだときのため）
 * 端に細い余りを残すと元の画素に近い色が出るので、余りは作らずに割り切る。
 * 区切りは、左上から行ごとに並べて返す
 */
export function blurBlocks(
  image: Size,
  area: Area,
  strength: BlurStyle['strength'],
): { columns: number; rows: number; blocks: Area[] } {
  const smallest =
    BLUR_STRENGTHS[strength] *
    Math.max(24, Math.min(image.width, image.height) / 25, Math.min(area.width, area.height) / 4);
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

/** area を見せるとき。線の幅は短い辺に合わせ、limit より太くしない。余白を足しても、描いたものは大きくならない */
export const viewOf = (area: Area, limit = Number.POSITIVE_INFINITY): View => ({
  ...area,
  stroke: Math.min(limit, Math.max(3, Math.round(Math.min(area.width, area.height) / 160))),
});

const lineWidth = ({ line }: LineShape, { stroke }: View) =>
  Math.round(stroke * LINE_WIDTHS[line.width]);

/**
 * 線で描く形の SVG のパス。canvas でも画面に重ねる SVG でも、同じものを塗る。
 * 枠と丸の内側は、逆に回って抜く。重なりを抜く塗り方（evenodd）にすると、曲げた矢印の輪郭が自分と重なる所まで抜ける
 */
export function linePath(shape: LineShape, visible: View): string {
  const width = lineWidth(shape, visible);
  if (shape.tool === 'arrow') return `M${arrowOutline(shape, width).map(pathPoint).join('L')}Z`;
  if (shape.tool === 'pen') return penPath(shape.points, width);
  const { area } = shape;
  const inner = insideLine(area, width);
  return shape.tool === 'rect'
    ? ring(area, inner)
    : ellipseOutline(area, 1) + ellipseOutline(inner, 0);
}

/** 枠か丸の線の内側。線は範囲の内側に引く。線より細い範囲では、中を残さずに塗る */
function insideLine({ x, y, width, height }: Area, line: number): Area {
  const inset = Math.min(line, width / 2, height / 2);
  return { x: x + inset, y: y + inset, width: width - inset * 2, height: height - inset * 2 };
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

/** point から、a から b への向きの横に side だけ離れた点 */
const beside = (point: Point, a: Point, b: Point, side: number) => {
  const long = between(a, b) || 1;
  const at = (n: number) => Number(n.toFixed(2));
  return {
    x: at(point.x - ((b.y - a.y) / long) * side),
    y: at(point.y + ((b.x - a.x) / long) * side),
  };
};

const pathPoint = ({ x, y }: Point) => `${x} ${y}`;

/** 矢印の輪郭の点。先は to に届き、短い矢印では先の三角を線に合わせて小さくする */
function arrowOutline(arrow: ArrowPlace, width: number): Point[] {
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
  const edge = (side: number) => [
    ...line
      .slice(0, steps + 1)
      .map((point, i) => beside(point, line[i - 1] ?? point, line[i + 1] ?? to, side)),
    beside(neck, neck, to, side),
  ];
  return [
    ...edge(width / 2),
    beside(neck, neck, to, head / 2),
    beside(to, neck, to, 0),
    beside(neck, neck, to, -head / 2),
    ...edge(-width / 2).reverse(),
  ];
}

/** 手描きの線の、点と点の間をなめらかにつなぐ折れ線の数 */
const PEN_STEPS = 4;

/** 手描きの線をたどる折れ線。引いた点を目印に、となり合う点の真ん中を通る曲線にして、角をならす */
function penLine(points: readonly Point[]): Point[] {
  const [first, ...rest] = points;
  const last = rest.at(-1);
  if (first === undefined || last === undefined) return [...points];
  const line = [first];
  let from = first;
  rest.slice(0, -1).forEach((bend, i) => {
    const next = rest[i + 1] ?? last;
    const to = { x: (bend.x + next.x) / 2, y: (bend.y + next.y) / 2 };
    for (let step = 1; step <= PEN_STEPS; step++) {
      const t = step / PEN_STEPS;
      const at = (a: number, middle: number, b: number) =>
        (1 - t) ** 2 * a + 2 * t * (1 - t) * middle + t ** 2 * b;
      line.push({ x: at(from.x, bend.x, to.x), y: at(from.y, bend.y, to.y) });
    }
    from = to;
  });
  return [...line, last];
}

/** 手描きの線の形。両端の丸い棒を、折れ線の 1 本ずつに重ねる。どの棒も同じ向きに回るので、重なっても抜けない */
function penPath(points: readonly Point[], width: number): string {
  const line = penLine(points);
  const r = width / 2;
  const arc = `A${r} ${r} 0 0 1 `;
  return line
    .slice(1)
    .map((b, i) => {
      const a = line[i] ?? b;
      const start = pathPoint(beside(a, a, b, -r));
      const [near, far, back] = [beside(b, a, b, -r), beside(b, a, b, r), beside(a, a, b, r)].map(
        pathPoint,
      );
      return `M${start}L${near}${arc}${far}L${back}${arc}${start}Z`;
    })
    .join('');
}

/** 範囲を囲む四角のパス */
export const outline = ({ x, y, width, height }: Area) =>
  `M${x} ${y}L${x + width} ${y}L${x + width} ${y + height}L${x} ${y + height}Z`;

/** outer のうち、inner の外だけを塗るパス。内側を逆に回して抜く */
export const ring = (outer: Area, inner: Area) =>
  outline(outer) + outline({ ...inner, x: inner.x + inner.width, width: -inner.width });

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

/* ---------- 印（番号・文字・吹き出し） ---------- */

/** 印に書ける文字数 */
export const LABEL_MAX = 20;
export const CALLOUT_MAX = 60;

/** 吹き出しの 1 行の長さ（全角の文字数） */
const LINE_LENGTH = 14;

/** 半角を全角の 0.6 と数えた長さ。描くときは、この幅に収める */
const lengthOf = (text: string) =>
  [...text].reduce((sum, char) => sum + (char <= '\u007e' ? 0.6 : 1), 0);

/** 吹き出しの文字を行に分ける。英数字の語は、1 行に入る長さなら途中で分けない */
function linesOf(text: string): string[] {
  const lines = [''];
  for (const word of text.match(/[!-~]{1,20}|./gsu) ?? []) {
    const line = lines.at(-1) ?? '';
    // 折り返した所に空白が続いても、空白だけの行を作らない
    if (line === '' && word.trim() === '') continue;
    if (lengthOf(line + word) <= LINE_LENGTH) lines[lines.length - 1] = line + word;
    else lines.push(word.trim());
  }
  return lines.map((line) => line.trim());
}

/** 印の形と、文字を描く所 */
interface LabelBox extends Area {
  /** 文字の大きさ */
  font: number;
  /** 文字の行と、その行を置く高さ */
  lines: { text: string; baseline: number }[];
  textWidth: number;
}

/** 文字の大きさは普通の太さの線に合わせ、長い文でも細い画像でも、残る範囲に収める。吹き出しは、少し小さな字で折り返す */
export function labelBox({ at, text, tip }: LabelText, visible: View): LabelBox {
  // 前後の空白は数えない。打っている途中で、印がずれたり、空の行ができたりしないようにする
  const words = text.trim();
  const lines = tip ? linesOf(words) : [words];
  const wide = Math.max(1.6, ...lines.map((line) => lengthOf(line) + 0.8));
  const tall = (lines.length - 1) * 1.3 + 1.6;
  const size = visible.stroke * (tip ? 6 : 8);
  // 吹き出しは、どこを指しても上下か左右のどちらかに入る大きさにする
  const room = Math.max(visible.width / (wide + 2), visible.height / (tall + 2)) / 2;
  const font = Math.min(
    tip ? Math.min(size, room) : size,
    visible.width / wide,
    visible.height / tall,
  );
  const width = font * wide;
  const height = font * tall;
  return {
    x: at.x - width / 2,
    y: at.y - height / 2,
    width,
    height,
    font,
    lines: lines.map((line, i) => ({
      text: line,
      baseline: at.y + font * (0.36 + (i - (lines.length - 1) / 2) * 1.3),
    })),
    textWidth: width - font * 0.6,
  };
}

/** 印の地の形（SVG のパス）。1 行なら両端を丸くし、番号では円になる。吹き出しは、tip まで細くなる先を付ける */
export function labelPath(label: LabelText, visible: View): string {
  const { x, y, width, height, font } = labelBox(label, visible);
  const r = Math.min(height / 2, font * 0.8);
  const [right, bottom] = [x + width, y + height];
  const arc = (toX: number, toY: number) => `A${r} ${r} 0 0 1 ${toX} ${toY}`;
  const body = `M${x + r} ${y}L${right - r} ${y}${arc(right, y + r)}L${right} ${bottom - r}${arc(right - r, bottom)}L${x + r} ${bottom}${arc(x, bottom - r)}L${x} ${y + r}${arc(x + r, y)}Z`;
  const { tip } = label;
  if (tip === undefined) return body;
  // 先の付け根は、地の中の、指す点にいちばん近い所
  const root = {
    x: clamp(tip.x, x + r, right - r),
    y: clamp(tip.y, y + r, bottom - r),
  };
  const long = between(root, tip) || 1;
  const side = { x: ((tip.y - root.y) / long) * r * 0.6, y: ((root.x - tip.x) / long) * r * 0.6 };
  // 地と同じ向きに回るので、重なっても抜けない
  return `${body}M${root.x + side.x} ${root.y + side.y}L${tip.x} ${tip.y}L${root.x - side.x} ${root.y - side.y}Z`;
}

/** 吹き出しの文字が、指す点を隠しているか */
const coversTip = (label: LabelText, visible: View) =>
  label.tip !== undefined && isInside(label.tip, labelBox(label, visible));

/** 指す点を隠さないように、吹き出しの文字を置く所。上、下、右、左の順に、入る所を探す */
export function besideTip(text: string, tip: Point, visible: View): Point {
  const { width, height, font } = labelBox({ at: tip, text, tip }, visible);
  const [x, y] = [width / 2 + font * 2, height / 2 + font * 2];
  const places = [
    { x: tip.x, y: tip.y - y },
    { x: tip.x, y: tip.y + y },
    { x: tip.x + x, y: tip.y },
    { x: tip.x - x, y: tip.y },
  ].map((at) => keepInside({ at, text, tip }, visible));
  return places.find((at) => !coversTip({ at, text, tip }, visible)) ?? tip;
}

/** 印を見せる所。文字が切れない所に寄せ、回すか書き直して指す点を隠すようになった吹き出しは、点の脇に置き直す */
function placeLabel(label: Label, visible: View): Point {
  const at = keepInside(label, visible);
  return label.tip && coversTip({ ...label, at }, visible)
    ? besideTip(label.text, label.tip, visible)
    : at;
}

/** 印の全体が残る範囲に入る、at にいちばん近い位置 */
export function keepInside(label: LabelText, visible: View): Point {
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
  visible: View,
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
export const markOf = ({ shapes, labels }: Picture, id: number | null): Picked | null =>
  [...shapes, ...labels].find((mark) => mark.id === id) ?? null;

/** 選んだものの、つかんで形を変える所。角を引くと、向かいの角 opposite を保って大きさが変わる */
export type Handle =
  | { part: 'from' | 'to' | 'bend' | 'tip'; at: Point }
  | { part: 'corner'; at: Point; opposite: Point };

/** 点をすべて囲む範囲 */
export function boundsOf(points: readonly Point[]): Area {
  const [xs, ys] = [points.map(({ x }) => x), points.map(({ y }) => y)];
  return areaBetween(
    { x: Math.min(...xs), y: Math.min(...ys) },
    { x: Math.max(...xs), y: Math.max(...ys) },
  );
}

const centerOf = ({ x, y, width, height }: Area): Point => ({
  x: x + width / 2,
  y: y + height / 2,
});

/** 範囲の角を、隣り合う順に並べる */
const cornersOf = ({ x, y, width, height }: Area): [Point, Point, Point, Point] => [
  { x, y },
  { x: x + width, y },
  { x: x + width, y: y + height },
  { x, y: y + height },
];

/** 番号と文字と手描きの線とぼかしは、形を変えられないので空 */
export function handlesOf(mark: Picked): Handle[] {
  if ('text' in mark) return mark.tip ? [{ part: 'tip', at: mark.tip }] : [];
  if (mark.tool === 'pen' || mark.tool === 'blur') return [];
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
function traceOf(shape: Shape): Point[] {
  if (shape.tool === 'arrow') return arrowLine(shape);
  if (shape.tool === 'pen') return penLine(shape.points);
  const { area } = shape;
  const corners = cornersOf(area);
  if (shape.tool !== 'ellipse') return [...corners, corners[0]];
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

/** 枠か丸かぼかしの、囲んだ中に point があるか */
function encloses(shape: Shape, point: Point): boolean {
  if (!('area' in shape)) return false;
  if (shape.tool !== 'ellipse') return isInside(point, shape.area);
  const { x, y, width, height } = shape.area;
  // 中心から縁までを 1 として測る
  return Math.hypot(((point.x - x) * 2) / width - 1, ((point.y - y) * 2) / height - 1) <= 1;
}

/** points を結んだ形を塗ると、point に色が付くか。形が自分と重なる所も塗る（canvas の nonzero と同じ） */
function isFilled(points: readonly Point[], point: Point): boolean {
  let turns = 0;
  points.forEach((b, i) => {
    const a = points.at(i - 1) ?? b;
    const [down, up] = [a.y <= point.y && b.y > point.y, a.y > point.y && b.y <= point.y];
    if (!down && !up) return;
    // point の右を横切る辺だけを、向きごとに数える
    if (a.x + ((point.y - a.y) / (b.y - a.y)) * (b.x - a.x) > point.x) turns += down ? 1 : -1;
  });
  return turns !== 0;
}

/** 描いた線の色かぼかしが、visible の中に少しでも出るか */
function paints(shape: Shape, visible: View): boolean {
  if (shape.tool === 'blur') {
    const { width, height } = intersect(shape.area, visible);
    return Math.min(width, height) > 0;
  }
  const width = lineWidth(shape, visible);
  // 端に触れているだけなら、色は出ない
  const seen = insideLine(visible, 0.5);
  const corners = cornersOf(seen);
  if (shape.tool === 'arrow') {
    const points = arrowOutline(shape, width);
    return (
      points.some((point, i) => within(points.at(i - 1) ?? point, point, seen) !== null) ||
      // 輪郭がどこも通らなければ、全体が矢印の中か外にある
      isFilled(points, centerOf(seen))
    );
  }
  if (shape.tool === 'pen') {
    const line = penLine(shape.points);
    return line.slice(1).some((b, i) => {
      const a = line[i] ?? b;
      // 離れた線分と四角のいちばん近い所は、どちらかの端か角にある
      const gaps = [
        ...[a, b].map((end) => between(end, clampPoint(end, seen))),
        ...corners.map((corner) => awayFrom(corner, a, b)),
      ];
      return within(a, b, seen) !== null || Math.min(...gaps) < width / 2;
    });
  }
  // 枠と丸は、外側の形にかかっていて、内側の抜けた所に収まっていなければ見える
  const { tool, area } = shape;
  const inner = { tool, line: shape.line, area: insideLine(area, width) };
  const nearest = clampPoint(centerOf(area), seen);
  return encloses(shape, nearest) && !corners.every((corner) => encloses(inner, corner));
}

/** point から、形の見えている所までの近さ。線の色が付いた所は 0、ほかは線の真ん中まで。ぼかしは縁を線とみなす。切り落として見えなければ null */
function awayFromShape(shape: Shape, point: Point, visible: View): number | null {
  const trace = traceOf(shape);
  const lines = trace.slice(1).map((end, i): [Point, Point] => [trace[i] ?? end, end]);
  const seen = lines.flatMap((line) => {
    const part = within(...line, visible);
    return part === null ? [] : [part];
  });
  // 線に太さがあるか、ぼかしの中なら、線が見えていなくても形は見えている。近さは、見えていない線まで測る
  if (seen.length === 0 && !paints(shape, visible)) return null;
  const away = Math.min(
    ...(seen.length > 0 ? seen : lines).map((line) => awayFrom(point, ...line)),
  );
  return isColored(shape, point, away, visible) ? 0 : away;
}

/** point に、形の線の色が付いているか。away は、線の真ん中までの近さ */
function isColored(shape: Shape, point: Point, away: number, visible: View): boolean {
  if (shape.tool === 'blur') return false;
  const width = lineWidth(shape, visible);
  if (shape.tool === 'arrow') return isFilled(arrowOutline(shape, width), point);
  return away <= width / 2;
}

/**
 * point で選ぶもの。なければ null。切り落として見えなくなった線は数えない。上に重なっている番号と文字が先で、次に、線が指の幅の中にある形、
 * 囲んだ中を押した形かぼかし、縁が指の幅の中にあるぼかしの順。どれも、いちばん近いもので、同じ近さなら、あとに描いたもの。
 * ぼかしは動かせないので、そばの矢印や枠より先に選ぶと、引いても何も動かなくなる
 */
export function markAt(
  { shapes, labels, visible }: Pick<Picture, 'shapes' | 'labels' | 'visible'>,
  point: Point,
  reach: number,
): Picked | null {
  const label = labelAt(labels, point, visible, reach);
  if (label !== null) return label;
  let found: { mark: Picked; rank: number; distance: number } | null = null;
  for (const shape of shapes) {
    const distance = awayFromShape(shape, point, visible);
    if (distance === null) continue;
    const near = distance <= reach;
    const rank = near && isMark(shape) ? 0 : encloses(shape, point) ? 1 : 2;
    if (!near && rank === 2) continue;
    if (
      found === null ||
      rank < found.rank ||
      (rank === found.rank && distance <= found.distance)
    ) {
      found = { mark: shape, rank, distance };
    }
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
  visible: View,
  minimum: number,
): Mark {
  const shift = ({ x, y }: Point): Point => ({ x: x + by.x, y: y + by.y });
  if (handle === null) {
    return 'text' in mark
      ? { ...mark, at: keepInside({ ...mark, at: shift(mark.at) }, visible) }
      : moveShape(mark, by, visible);
  }
  const pulled = shift(handle.at);
  const inside = clampPoint(pulled, visible);
  const to = { x: Math.round(inside.x), y: Math.round(inside.y) };
  if (mark.tool === 'callout') return { ...mark, tip: to };
  if ('area' in mark && handle.part === 'corner') {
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

/** 形を囲む範囲 */
function boxOf(shape: LineShape): Area {
  if ('area' in shape) return shape.area;
  if (shape.tool === 'pen') return boundsOf(shape.points);
  const { from, to, bend } = shape;
  return boundsOf(bend ? [from, to, bend] : [from, to]);
}

/** 形を崩さずに by だけ動かす。端が残る範囲の端に着いたら止める */
function moveShape(shape: Drawn<LineShape>, by: Point, visible: Area): Drawn<LineShape> {
  const box = boxOf(shape);
  const along = (wanted: number, at: number, size: number, start: number, length: number) => {
    const before = start - at;
    const after = start + length - (at + size);
    // 切り抜いて範囲からはみ出している形は、いまの所から中へ向けてだけ動かせる
    return Math.min(Math.max(0, after), Math.max(Math.min(0, before), wanted));
  };
  const x = along(by.x, box.x, box.width, visible.x, visible.width);
  const y = along(by.y, box.y, box.height, visible.y, visible.height);
  return mapPoints(shape, (point) => ({ x: point.x + x, y: point.y + y }));
}
