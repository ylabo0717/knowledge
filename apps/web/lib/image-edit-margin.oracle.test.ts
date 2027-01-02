import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  type Area,
  type ImageEdit,
  type LineStyle,
  markAt,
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
/** 右の端が x=300 の近くに来る線と、太さが width のとき色が付く右の端と、その高さ */
const lines: Record<
  string,
  {
    draw: (line: LineStyle) => ImageEdit;
    end: (width: number) => number;
    y: (width: number) => number;
  }
> = {
  右を指す矢印: {
    draw: (line) => ({ tool: 'arrow', line, from: at(100, 200), to: at(300, 200), bend: null }),
    y: () => 200,
    end: () => 300,
  },
  上を指す矢印: {
    draw: (line) => ({ tool: 'arrow', line, from: at(300, 400), to: at(300, 100), bend: null }),
    y: (width) => 99 + width * 5,
    end: (width) => 300 + width * 2.5,
  },
  横の手描きの線: {
    draw: (line) => ({ tool: 'pen', line, points: [at(100, 200), at(200, 200), at(300, 200)] }),
    end: (width) => 300 + width / 2,
    y: () => 200,
  },
  縦の手描きの線: {
    draw: (line) => ({ tool: 'pen', line, points: [at(300, 100), at(300, 200), at(300, 400)] }),
    end: (width) => 300 + width / 2,
    y: () => 200,
  },
  枠: {
    draw: (line) => ({ tool: 'rect', line, area: { x: 100, y: 100, width: 200, height: 300 } }),
    end: () => 300,
    y: () => 200,
  },
  丸: {
    draw: (line) => ({ tool: 'ellipse', line, area: { x: 100, y: 100, width: 200, height: 300 } }),
    end: () => 300,
    y: () => 250,
  },
  '枠の中（枠の左の線）': {
    draw: (line) => ({ tool: 'rect', line, area: { x: 300, y: -100, width: 2000, height: 800 } }),
    end: (width) => 300 + width,
    y: () => 200,
  },
};

oracleProperty({
  id: 'photo-cut-lines',
  owns: ['lib/image-edit.ts#paints', 'lib/image-edit.ts#pictureOf'],
  law: {
    statement:
      '切り抜いたあとに色が少しでも見えている線は残り、そこを押すと選べる。色がすっかり切り落とされた線はなくなるので、あとから余白を足しても出てこない。',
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
  model: ({ gap }) => (gap < 0 ? '残って選べる' : 'なくなる'),
  driver: ({ name, width, gap }, observe) => {
    let result: string;
    try {
      const { draw, end, y } = lines[name] as (typeof lines)[string];
      const x = end(thickness[width as Thickness]) + gap;
      const edits: ImageEdit[] = [
        draw({ color: 'red', width }),
        { tool: 'crop', area: { x, y: 0, width: page.width - x, height: page.height } },
      ];
      const picked = markAt(pictureOf(page, edits), at(x + 1, y(thickness[width])), 1);
      const { shapes } = pictureOf(page, [...edits, { tool: 'margin', side: 'left', size: 200 }]);
      if (shapes.length === 0) result = 'なくなる';
      else result = picked === null ? '残るのに選べない' : '残って選べる';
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
      corrupt: (trace) => trace.map((o) => ({ ...o, value: '残って選べる' })),
    },
  ],
});

/* ---------- 矢印の中だけを残す ---------- */

interface Spot {
  along: number;
  side: number;
  size: number;
  seen: boolean;
  press?: [along: number, side: number];
}
/** 太い矢印は幅 6 の軸と、先から 30 までの、底の半分が 15 の三角。矢印に沿った所と横へのずれで表す、残す四角の中心と大きさ。press は中心に色がないときに押す所 */
const spots = {
  軸の中: { along: 100, side: 0, size: 4, seen: true },
  先の三角の中: { along: 176, side: 0, size: 8, seen: true },
  '軸の中で、真ん中から外れた所': { along: 100, side: 2, size: 2, seen: true },
  '先の三角の中で、真ん中から外れた所': { along: 176, side: 8, size: 4, seen: true },
  三角の横の端: { along: 176, side: 14, size: 8, seen: true, press: [173, 11] },
  軸の横: { along: 100, side: 9, size: 8, seen: false },
  三角の横の外: { along: 184, side: 16, size: 8, seen: false },
  先の前: { along: 206, side: 0, size: 8, seen: false },
} satisfies Record<string, Spot>;
/** 矢印の向き */
const ways = {
  右: { x: 1, y: 0 },
  下: { x: 0, y: 1 },
  左: { x: -1, y: 0 },
  上: { x: 0, y: -1 },
};

interface Cut {
  name: string;
  arrow: { from: Point; to: Point; bend: Point | null };
  /** 残す四角の中心と大きさ */
  middle: Point;
  size: number;
  press: Point;
  /** 切り抜いたあとに重ねる線 */
  over?: readonly Point[];
  expected: string;
}

oracleProperty({
  id: 'photo-cut-inside',
  owns: [
    'lib/image-edit.ts#paints',
    'lib/image-edit.ts#arrowOutline',
    'lib/image-edit.ts#markAt',
    'lib/image-edit.ts#awayFromShape',
    'lib/image-edit.ts#isColored',
  ],
  law: {
    statement:
      '矢印の塗った所の中だけを残す小さな切り抜きでも、矢印は残り、下の写真が出ない。残った矢印は、色の付いた所を押すと選べる。あとから重ねた線のほうが近ければ、その線を選ぶ。矢印のすぐ外だけを残すと、なくなる。',
    authority: 'issue #644（矢印と切り抜きを併用でき、後から直せる）',
    limits:
      '太いまっすぐな矢印の 4 つの向きと、中と外の 8 か所。折り返して自分と重なる矢印の、重なった所。線を重ねるのは、先の三角の横の端。指の幅は 1 画素。',
  },
  histories: [
    {
      name: '矢印の端に重ねた線',
      arrow: { from: at(300, 300), to: at(500, 300), bend: null },
      middle: at(476, 314),
      press: at(474, 311),
      size: 8,
      // 押す所から 1 画素ずれた線
      over: [at(472.5, 312), at(478, 312)],
      expected: '重ねた線を選ぶ',
    },
    ...Object.entries(ways).flatMap(([way, { x, y }]) =>
      Object.entries<Spot>(spots).map(([spot, { along, side, size, seen, press }]) => {
        const on = (far: number, off: number) =>
          at(300 + x * far - y * off, 300 + y * far + x * off);
        const arrow = { from: on(0, 0), to: on(200, 0), bend: null };
        const middle = on(along, side);
        return {
          name: `${way}・${spot}`,
          arrow,
          middle,
          press: press ? on(...press) : middle,
          size,
          expected: seen ? '残って選べる' : 'なくなる',
        };
      }),
    ),
    // 行きと帰りの軸が重なる。塗り方しだいで、重なった所だけが抜ける
    {
      name: '折り返して重なった所',
      arrow: { from: at(100, 300), to: at(100, 304), bend: at(500, 302) },
      middle: at(400, 302),
      press: at(400, 302),
      size: 4,
      expected: '残って選べる',
    },
  ],
  label: ({ name }) => name,
  model: ({ expected }) => expected,
  driver: ({ arrow, middle, press, size, over }: Cut, observe) => {
    let result: string;
    try {
      const line = { color: 'red', width: 'thick' } as const;
      const picture = pictureOf({ width: 600, height: 600 }, [
        { tool: 'arrow', line, ...arrow },
        {
          tool: 'crop',
          area: { x: middle.x - size / 2, y: middle.y - size / 2, width: size, height: size },
        },
        ...(over ? [{ tool: 'pen' as const, line, points: over }] : []),
      ]);
      const { shapes } = picture;
      const picked = markAt(picture, press, 1)?.id;
      if (shapes.length === 0) result = 'なくなる';
      else if (picked === undefined) result = '残るのに選べない';
      else result = picked === 0 ? '残って選べる' : '重ねた線を選ぶ';
    } catch (error) {
      result = String(error);
    }
    observe('矢印', result);
  },
  check: (_, trace, expected) =>
    differs('矢印', '見えている矢印はなくならない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '三角の中を残すと、なくなる',
      history: { enumerated: '右・先の三角の中' },
      law: '見えている矢印はなくならない',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: 'なくなる' })),
    },
  ],
});
