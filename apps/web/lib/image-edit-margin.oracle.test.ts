import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  type Area,
  type ImageEdit,
  type LineStyle,
  type Picture,
  type Point,
  pictureOf,
  type Side,
} from './image-edit';
import { at, red, sequences } from './testing/image-edit';

/* ---------- 余白・手描きの線・吹き出しの形 ---------- */

/** 5×4 画素の小さな画像。1 画素ずつに名前を付けて、どこへ移るかを見る */
const tiny = { width: 5, height: 4 };
type Grid = string[][];
const original: Grid = Array.from({ length: 4 }, (_, y) =>
  Array.from({ length: 5 }, (_, x) => `${x}${y}`),
);
const blank = (length: number) => Array.from({ length }, () => '  ');
const grids: Record<string, (grid: Grid) => Grid> = {
  回す: (grid) => (grid[0] ?? []).map((_, x) => grid.map((row) => row[x] ?? '').reverse()),
  反転: (grid) => grid.map((row) => [...row].reverse()),
  上に余白: (grid) => [blank(grid[0]?.length ?? 0), ...grid],
  右に余白: (grid) => grid.map((row) => [...row, ...blank(2)]),
  下に余白: (grid) => [...grid, blank(grid[0]?.length ?? 0)],
  左に余白: (grid) => grid.map((row) => [...blank(2), ...row]),
  左と下を切り落とす: (grid) => grid.slice(0, -1).map((row) => row.slice(1)),
  右と上を切り落とす: (grid) => grid.slice(1).map((row) => row.slice(0, -1)),
};
const gridEdit = (name: string, { x, y, width, height }: Area): ImageEdit => {
  const side = { 上: 'top', 右: 'right', 下: 'bottom', 左: 'left' }[name[0] ?? ''] as Side;
  if (name.endsWith('余白'))
    return { tool: 'margin', side, size: name[0] === '上' || name[0] === '下' ? 1 : 2 };
  if (name === '回す') return { tool: 'rotate' };
  if (name === '反転') return { tool: 'flip' };
  const left = name.startsWith('左');
  return {
    tool: 'crop',
    area: { x: x + (left ? 1 : 0), y: y + (left ? 0 : 1), width: width - 1, height: height - 1 },
  };
};
/** 画像の (1, 1) の画素の中心から (3, 2) の画素の中心への矢印 */
const pin: ImageEdit = {
  tool: 'arrow',
  line: red,
  from: at(1.5, 1.5),
  to: at(3.5, 2.5),
  bend: null,
};
const cellOf = (grid: Grid, name: string) =>
  grid.flatMap((row, y) => row.flatMap((cell, x) => (cell === name ? [`${x},${y}`] : [])))[0];

/** できあがりの画像の、見えている範囲の画素 */
function pixelsOf({ visible, frame, photo, turns, mirrored }: Picture): Grid {
  let source = mirrored ? (grids.反転 as (grid: Grid) => Grid)(original) : original;
  for (let i = 0; i < turns; i++) source = (grids.回す as (grid: Grid) => Grid)(source);
  return Array.from({ length: visible.height }, (_, row) =>
    Array.from({ length: visible.width }, (_, column) => {
      const [x, y] = [visible.x + column, visible.y + row];
      const shown =
        x >= photo.x && y >= photo.y && x < photo.x + photo.width && y < photo.y + photo.height;
      return shown ? (source[y - frame.y]?.[x - frame.x] ?? '外') : '  ';
    }),
  );
}

oracleProperty({
  id: 'photo-margin',
  owns: ['lib/image-edit.ts#pictureOf'],
  law: {
    statement:
      '余白を足すと、見えている範囲の外に白い所だけが増え、画像と描いたものは付いたまま動かない。切り抜いたあとに余白を足しても、切り落とした画素は戻らない。回転・反転・切り抜き・余白をどの順に重ねても、同じ決まりになる。',
    authority:
      'issue #644（必要な余白を画像外に設け、出力時に切れない。切り抜き・回転と併用できる）',
    limits:
      '5×4 画素の画像で、回転・反転・4 つの側の余白・2 通りの切り抜きを 4 手まで並べる。矢印は、両端の画素が残っているときだけ比べる。',
  },
  histories: [0, 1, 2, 3, 4].flatMap((length) => sequences(length, Object.keys(grids))),
  label: (history) => history.join('・') || 'なし',
  model: (history) => {
    const grid = history.reduce(
      (now, name) => (grids[name] as (grid: Grid) => Grid)(now),
      original,
    );
    const ends = [cellOf(grid, '11'), cellOf(grid, '32')];
    return {
      grid: grid.map((row) => row.join(' ')),
      arrow: ends.includes(undefined) ? null : ends,
    };
  },
  driver: (history, observe) => {
    let result: unknown;
    try {
      const edits: ImageEdit[] = [pin];
      for (const name of history) edits.push(gridEdit(name, pictureOf(tiny, edits).visible));
      const picture = pictureOf(tiny, edits);
      const { visible, width, height } = picture;
      const [arrow] = picture.shapes;
      const inside = (point: Point) => `${point.x - visible.x - 0.5},${point.y - visible.y - 0.5}`;
      const grid = pixelsOf(picture);
      const fits =
        visible.x >= 0 &&
        visible.y >= 0 &&
        visible.x + visible.width <= width &&
        visible.y + visible.height <= height;
      result = {
        grid: fits ? grid.map((row) => row.join(' ')) : 'canvas からはみ出す',
        arrow:
          arrow?.tool === 'arrow' && cellOf(grid, '11') && cellOf(grid, '32')
            ? [inside(arrow.from), inside(arrow.to)]
            : null,
      };
    } catch (error) {
      result = String(error);
    }
    observe('できあがり', result);
  },
  check: (_, trace, expected) =>
    differs('できあがり', '画素も描いたものもずれない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '切り落とした画素が、余白に戻る',
      history: { enumerated: '左と下を切り落とす・左に余白' },
      law: '画素も描いたものもずれない',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: {
            ...(o.value as object),
            grid: ['   00 10 20 30 40', '   01 11 21 31 41', '   02 12 22 32 42'],
          },
        })),
    },
  ],
});

/* ---------- 切り落とした線 ---------- */

/** 切り抜いても、普通の太さの線は 4 画素のまま */
const page = { width: 1280, height: 600 };
const thickness = { thin: 2, medium: 4, thick: 8 };
type Thickness = keyof typeof thickness;
/** 右の端が x=300 の近くに来る線と、太さが width のとき色が付く右の端 */
const lines: Record<
  string,
  { draw: (line: LineStyle) => ImageEdit; end: (width: number) => number }
> = {
  右を指す矢印: {
    draw: (line) => ({ tool: 'arrow', line, from: at(100, 200), to: at(300, 200), bend: null }),
    end: () => 300,
  },
  上を指す矢印: {
    draw: (line) => ({ tool: 'arrow', line, from: at(300, 400), to: at(300, 100), bend: null }),
    end: (width) => 300 + width * 2.5,
  },
  横の手描きの線: {
    draw: (line) => ({ tool: 'pen', line, points: [at(100, 200), at(200, 200), at(300, 200)] }),
    end: (width) => 300 + width / 2,
  },
  縦の手描きの線: {
    draw: (line) => ({ tool: 'pen', line, points: [at(300, 100), at(300, 200), at(300, 400)] }),
    end: (width) => 300 + width / 2,
  },
  枠: {
    draw: (line) => ({ tool: 'rect', line, area: { x: 100, y: 100, width: 200, height: 300 } }),
    end: () => 300,
  },
  丸: {
    draw: (line) => ({ tool: 'ellipse', line, area: { x: 100, y: 100, width: 200, height: 300 } }),
    end: () => 300,
  },
  '枠の中（枠の左の線）': {
    draw: (line) => ({ tool: 'rect', line, area: { x: 300, y: -100, width: 2000, height: 800 } }),
    end: (width) => 300 + width,
  },
};

oracleProperty({
  id: 'photo-cut-lines',
  owns: ['lib/image-edit.ts#paints', 'lib/image-edit.ts#pictureOf'],
  law: {
    statement:
      '切り抜いたあとに色が少しでも見えている線は残り、色がすっかり切り落とされた線はなくなるので、あとから余白を足しても出てこない。',
    authority: 'issue #644（余白は切り抜きと併用できる）',
    limits:
      '矢印・手描きの線・枠・丸と、枠の中だけを残す切り抜きの、3 つの太さ。切る所は、色の端から 2 画素内と 2 画素外。',
  },
  histories: Object.keys(lines).flatMap((name) =>
    (['thin', 'medium', 'thick'] as const).flatMap((width) =>
      [-2, 2].map((gap) => ({ name, width, gap })),
    ),
  ),
  label: ({ name, width, gap }) => `${name}・${width}・${gap}`,
  model: ({ gap }) => (gap < 0 ? '残る' : 'なくなる'),
  driver: ({ name, width, gap }, observe) => {
    let result: string;
    try {
      const { draw, end } = lines[name] as (typeof lines)[string];
      const x = end(thickness[width as Thickness]) + gap;
      const { shapes } = pictureOf(page, [
        draw({ color: 'red', width }),
        { tool: 'crop', area: { x, y: 0, width: page.width - x, height: page.height } },
        { tool: 'margin', side: 'left', size: 200 },
      ]);
      result = shapes.length > 0 ? '残る' : 'なくなる';
    } catch (error) {
      result = String(error);
    }
    observe('線', result);
  },
  check: (_, trace, expected) =>
    differs('線', '見えない線だけがなくなる', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '見えなくなった線が残る',
      history: { enumerated: '縦の手描きの線・medium・2' },
      law: '見えない線だけがなくなる',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '残る' })),
    },
  ],
});
