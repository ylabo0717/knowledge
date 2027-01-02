import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import {
  type Area,
  blurBlocks,
  type Drag,
  dragMark,
  drawnEdit,
  handleAt,
  handlesOf,
  type ImageEdit,
  keepInside,
  type LineStyle,
  labelAt,
  labelBox,
  type Mark,
  type MarkColor,
  markAt,
  type Picture,
  type Point,
  pictureOf,
} from './image-edit';

const sequences = <T>(length: number, from: readonly T[]): T[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1, from).flatMap((rest) => from.map((one) => [...rest, one]));

/* ---------- 回す・動かす ---------- */

const image = { width: 800, height: 600 };
const at = (x: number, y: number): Point => ({ x, y });
const steps: Record<string, ImageEdit> = {
  回す: { tool: 'rotate' },
  番号: { tool: 'number', color: 'green', at: at(100, 140) },
  文字: { tool: 'text', color: 'yellow', at: at(220, 60), text: 'ここ' },
  端に長い文字: { tool: 'text', color: 'black', at: at(400, 26), text: 'ここを押してください' },
  枠: {
    tool: 'rect',
    line: { color: 'blue', width: 'thick' },
    area: { x: 20, y: 40, width: 200, height: 80 },
  },
  丸: {
    tool: 'ellipse',
    line: { color: 'yellow', width: 'medium' },
    area: { x: 300, y: 200, width: 100, height: 60 },
  },
  矢印: {
    tool: 'arrow',
    line: { color: 'white', width: 'thin' },
    from: at(60, 80),
    to: at(260, 160),
    bend: at(140, 40),
  },
};
/** 何番目に置いた印を、どこへ動かすか */
const moves: Record<string, { order: number; to: Point }> = {
  '1 つ目を動かす': { order: 0, to: at(60, 180) },
  '2 つ目を動かす': { order: 1, to: at(400, 60) },
};
/** history の手を、編集の並びにする。まだ置いていない印は指せないので、並びにない番号にする */
const editsOf = (history: readonly string[]): ImageEdit[] =>
  history.map((name) => {
    const edit = steps[name];
    if (edit !== undefined) return edit;
    const { order, to } = moves[name] as (typeof moves)[string];
    const id = history.flatMap((other, i) => (other in written ? [i] : []))[order] ?? -1;
    const { color = 'red', text } = written[history[id] ?? ''] ?? {};
    const number = history.slice(0, id + 1).filter((other) => other === '番号').length;
    return { tool: 'place', mark: { id, color, at: to, text: text ?? String(number) } };
  });

/** 印を置く手で、色と、置く位置と文字。番号の文字は、置いた順で決まる */
const written: Record<string, { color: MarkColor; at: Point; text: string | null }> = {
  番号: { color: 'green', at: at(100, 140), text: null },
  文字: { color: 'yellow', at: at(220, 60), text: 'ここ' },
  端に長い文字: { color: 'black', at: at(400, 26), text: 'ここを押してください' },
};

/** 囲んで描く手の、線の色と太さと、囲んだ範囲の向かい合う 2 つの角 */
const boxed: Record<string, { style: string; corners: [Point, Point] }> = {
  枠: { style: 'blue thick', corners: [at(20, 40), at(220, 120)] },
  丸: { style: 'yellow medium', corners: [at(300, 200), at(400, 260)] },
};

/** 縦横が size の画像の点が、右に 90 度ずつ turns 回したあとに移る位置 */
function turned({ x, y }: Point, { width, height }: typeof image, turns: number): Point {
  if (turns === 1) return at(height - y, x);
  if (turns === 2) return at(width - x, height - y);
  return turns === 3 ? at(y, width - x) : at(x, y);
}

/** 文字の大きさが 32 画素になる 800×600 の画像での、印の半分の大きさだけ端から離した位置 */
const clear = (point: Point, text: string, { width, height }: typeof image): Point => {
  const half = { ここ: 44.8, ここを押してください: 172.8 }[text] ?? 25.6;
  const along = (value: number, size: number, gap: number) =>
    Math.round(Math.max(gap, Math.min(size - gap, value)));
  return at(along(point.x, width, half), along(point.y, height, 25.6));
};

const pointText = ({ x, y }: Point) => `${x},${y}`;

oracleProperty({
  id: 'photo-picture',
  owns: ['lib/image-edit.ts#pictureOf'],
  law: {
    statement:
      '右に 90 度回すと、それまでに描いたものは、画像の同じ所に付いたまま、描いたときの色と線の太さで回る。動かした印は、置いたときの色のまま最後に動かした所にあり、ほかの印は動かない。番号は置いた順に 1 から振り、動かしても変わらない。文字が端で切れる所では、いちばん近い切れない所に見せ、寄せた分は次に回したときに残さない。',
    authority:
      'issue #558（写真を 90 度ずつ回せる。番号と短い文字を置いて動かせる）と、線の色と太さ、番号と文字の色を選べるようにする依頼',
    limits:
      '回す・番号・文字・端に置いた長い文字・1 つ目と 2 つ目の印を動かす・枠・丸・矢印を、4 手まで並べる。',
  },
  histories: [0, 1, 2, 3, 4].flatMap((length) =>
    sequences(length, [...Object.keys(steps), ...Object.keys(moves)]),
  ),
  label: (history) => history.join('・') || 'なし',
  model: (history) => {
    // 何手目かで描いたものを、そのあとに回した回数だけ一度に移す
    const turnsBefore = (i: number) => history.slice(0, i).filter((name) => name === '回す').length;
    const total = turnsBefore(history.length);
    const sizeAt = (turns: number) =>
      turns % 2 === 1 ? { width: image.height, height: image.width } : image;
    const moved = (point: Point, i: number) =>
      turned(point, sizeAt(turnsBefore(i)), (total - turnsBefore(i)) % 4);
    const labels = history.flatMap((name, i) => (name in written ? [i] : []));
    const shapes = history.flatMap((name, i) => {
      const box = boxed[name];
      if (box !== undefined) {
        const [a, b] = box.corners.map((corner) => moved(corner, i)) as [Point, Point];
        return [
          `${name} ${box.style} ${Math.min(a.x, b.x)},${Math.min(a.y, b.y)} ${Math.abs(a.x - b.x)}×${Math.abs(a.y - b.y)}`,
        ];
      }
      if (name === '矢印')
        return [
          `矢印 white thin ${pointText(moved(at(60, 80), i))} ${pointText(moved(at(260, 160), i))} ${pointText(moved(at(140, 40), i))}`,
        ];
      return [];
    });
    const marks = labels.map((i, order) => {
      const name = history[i] ?? '';
      const { color, at: own, text: fixed } = written[name] as (typeof written)[string];
      const text =
        fixed ?? `${labels.slice(0, order + 1).filter((l) => history[l] === '番号').length}`;
      const move = history.findLastIndex((other, j) => j > i && moves[other]?.order === order);
      const last = order === 0 ? at(60, 180) : at(400, 60);
      const point = move === -1 ? moved(own, i) : moved(last, move);
      return `${text} ${color} ${pointText(clear(point, text, sizeAt(total)))}`;
    });
    const { width, height } = sizeAt(total);
    return [`${width}×${height}`, `${total % 4} 回`, ...shapes, ...marks];
  },
  driver: (history, observe) => {
    let result: unknown;
    try {
      const { width, height, turns, shapes, labels } = pictureOf(image, editsOf(history));
      result = [
        `${width}×${height}`,
        `${turns} 回`,
        ...shapes.map((shape) => {
          if (shape.tool === 'blur') return shape.tool;
          const style = `${shape.line.color} ${shape.line.width}`;
          return shape.tool === 'arrow'
            ? `矢印 ${style} ${pointText(shape.from)} ${pointText(shape.to)} ${shape.bend && pointText(shape.bend)}`
            : `${shape.tool === 'rect' ? '枠' : '丸'} ${style} ${pointText(shape.area)} ${shape.area.width}×${shape.area.height}`;
        }),
        ...labels.map((label) => `${label.text} ${label.color} ${pointText(label.at)}`),
      ];
    } catch (error) {
      result = String(error);
    }
    observe('結果', result);
  },
  check: (_, trace, expected) =>
    differs('結果', '画像に付いたまま回る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '回しても、番号の位置が変わらない',
      history: { enumerated: '番号・回す' },
      law: '画像に付いたまま回る',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: ['600×800', '1 回', '1 100,140'] })),
    },
  ],
});

/* ---------- 引いて作る編集 ---------- */

const start = at(500, 400);
/** 引いた横と縦の長さと、丸が円になるときの直径。4 画素の前後と、まっすぐな線と、縦横の比が 0.85 の前後を入れる */
const pulls: [width: number, height: number, diameter?: number][] = [
  [100, 60],
  [60, 100],
  [100, 84],
  [84, 100],
  [100, 85, 85],
  [85, 100, 85],
  [60, 51, 51],
  [51, 60, 51],
  [60, 50],
  [100, 99, 99],
  [100, 100, 100],
  [5, 4],
  [4, 4, 4],
  [100, 4],
  [4, 100],
  [100, 3],
  [3, 100],
  [3, 3],
  [2, 3],
  [4, 0],
  [50, 0],
  [0, 50],
  [0, 0],
];
const tools: Drag['tool'][] = ['crop', 'arrow', 'rect', 'ellipse', 'blur'];
const lines: LineStyle[] = [
  { color: 'red', width: 'medium' },
  { color: 'blue', width: 'thick' },
];

oracleProperty({
  id: 'photo-drawn',
  owns: ['lib/image-edit.ts#drawnEdit'],
  law: {
    statement:
      'どの向きに引いても、引き始めの点を角にして囲んだ範囲になる。丸は、短い辺が長い辺の 0.85 倍以上なら、短い辺を直径にした円になり、円も引き始めの点を角にして、囲んだ範囲の外に出ない。矢印は、引き始めから引き終わりへ向く。線で描く形だけが、引いたときに選んであった色と太さを持つ。矢印は長さが、ほかは短い辺が 4 画素より小さければ、押しただけとみなして何も作らない。',
    authority:
      '線の色と太さを選べて、円と楕円を描けるようにする依頼と、画像の編集を始めたときからの決まり',
    limits: '4 つの向きと、23 通りの長さと、2 通りの線の色と太さ。',
  },
  histories: tools.flatMap((tool) =>
    lines.flatMap((line) =>
      pulls.flatMap(([width, height, diameter]) =>
        [1, -1].flatMap((right) =>
          [1, -1].map((down) => ({ tool, line, width, height, diameter, right, down })),
        ),
      ),
    ),
  ),
  label: ({ tool, line, width, height, right, down }) =>
    `${tool}・${line.color}・${width * right},${height * down}`,
  model: ({ tool, line, width, height, diameter, right, down }) => {
    if (tool === 'arrow') {
      const to = at(500 + width * right, 400 + height * down);
      return width ** 2 + height ** 2 < 16 ? null : { tool, line, from: start, to, bend: null };
    }
    if (width < 4 || height < 4) return null;
    const [w, h] = (tool === 'ellipse' && diameter && [diameter, diameter]) || [width, height];
    const area = {
      x: right === 1 ? 500 : 500 - w,
      y: down === 1 ? 400 : 400 - h,
      width: w,
      height: h,
    };
    return tool === 'rect' || tool === 'ellipse' ? { tool, line, area } : { tool, area };
  },
  driver: ({ tool, line, width, height, right, down }, observe) => {
    let result: unknown;
    try {
      const to = at(start.x + width * right, start.y + height * down);
      result = drawnEdit({ tool, line, from: start, to }, 4);
    } catch (error) {
      result = String(error);
    }
    observe('編集', result);
  },
  check: (_, trace, expected) =>
    differs('編集', '引いたとおりに描く', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '選んだ色と太さを使わない',
      history: { enumerated: 'arrow・blue・100,60' },
      law: '引いたとおりに描く',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), line: lines[0] } })),
    },
    {
      name: '左上に引いた円を、引き始めの点から離す',
      history: { enumerated: 'ellipse・red・-100,-85' },
      law: '引いたとおりに描く',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: { ...(o.value as object), area: { x: 400, y: 315, width: 85, height: 85 } },
        })),
    },
  ],
});

/* ---------- 印の大きさと位置 ---------- */

const areas: Record<string, Area> = {
  横長: { x: 0, y: 0, width: 1280, height: 800 },
  縦長: { x: 100, y: 50, width: 600, height: 1600 },
  大きな写真: { x: 0, y: 0, width: 4032, height: 3024 },
  細い帯: { x: 0, y: 0, width: 400, height: 20 },
  小さな画像: { x: 7, y: 3, width: 90, height: 60 },
};
const texts = ['1', '12', '電源', 'Wi-Fi の設定', 'あいうえおかきくけこさしすせそたちつてと'];
const ratios = [-0.2, 0, 0.3, 0.5, 1, 1.4];

/** 縦か横の 1 方向で、押した所 pressed のままか、印の端が範囲の端に付く所か。位置は画素に丸めるので、1 画素までの差は許す */
const isNearest = (placed: number, pressed: number, start: number, size: number, half: number) => {
  const target = Math.max(start + half, Math.min(start + size - half, pressed));
  return Math.abs(placed - target) <= 1;
};

oracleProperty({
  id: 'photo-label-inside',
  owns: ['lib/image-edit.ts#keepInside', 'lib/image-edit.ts#labelBox'],
  law: {
    statement:
      '画像のどこを押しても、印の全体が残る範囲に入る。入らない向きにだけ、押した所にいちばん近い、印が端に付く所まで寄せる。文字は全角 1 文字分の幅を持ち、画像の幅いっぱいに見ている画面でも読める大きさになる。',
    authority: 'issue #558（番号と短い文字を、写真の上に置いて動かせる）',
    limits:
      '5 種類の大きさの画像と、1〜20 文字の 5 つの文字と、縦横 6 つずつの位置。読める大きさは、長い文字を幅に収めるときを除く。',
  },
  histories: Object.keys(areas).flatMap((area) =>
    texts.flatMap((text) => ratios.flatMap((x) => ratios.map((y) => ({ area, text, x, y })))),
  ),
  label: ({ area, text, x, y }) => `${area}・${text}・${x}・${y}`,
  model: () => ({ inside: true, nearest: true, fits: true, readable: true }),
  driver: ({ area: name, text, x, y }, observe) => {
    let result: unknown;
    try {
      const area = areas[name] as Area;
      const pressed = {
        at: at(Math.round(area.x + area.width * x), Math.round(area.y + area.height * y)),
        text,
      };
      const placed = { text, at: keepInside(pressed, area) };
      const isInside = (label: typeof placed) => {
        const box = labelBox(label, area);
        // 位置は画素に丸めるので、1 画素までのはみ出しは許す
        return (
          box.x >= area.x - 1 &&
          box.y >= area.y - 1 &&
          box.x + box.width <= area.x + area.width + 1 &&
          box.y + box.height <= area.y + area.height + 1
        );
      };
      const box = labelBox(placed, area);
      const widest = [...text].filter((char) => char > '\u007e').length * box.font;
      const center = at(box.x + box.width / 2, box.y + box.height / 2);
      result = {
        inside: isInside(placed),
        nearest:
          isNearest(placed.at.x, pressed.at.x, area.x, area.width, box.width / 2) &&
          isNearest(placed.at.y, pressed.at.y, area.y, area.height, box.height / 2),
        fits:
          box.width > widest &&
          box.width >= box.height &&
          box.height > box.font &&
          Math.hypot(center.x - placed.at.x, center.y - placed.at.y) < 0.01,
        readable: text.length > 10 || box.font >= Math.min(area.width, area.height) / 25,
      };
    } catch (error) {
      result = String(error);
    }
    observe('印', result);
  },
  check: (_, trace, expected) =>
    differs('印', '範囲の中に、読める大きさで出る', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '端を押すと、はみ出す',
      history: { enumerated: '横長・1・0・0' },
      law: '範囲の中に、読める大きさで出る',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), inside: false } })),
    },
    {
      name: '端を押すと、真ん中に置く',
      history: { enumerated: '横長・1・0・0' },
      law: '範囲の中に、読める大きさで出る',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), nearest: false } })),
    },
  ],
});

/* ---------- 切り抜いて回したあとの印 ---------- */

/** いまの残る範囲の中で、次にすること。x と y は、残る範囲に対する割合 */
const cuts: Record<string, (picture: Picture) => ImageEdit> = {
  回す: () => ({ tool: 'rotate' }),
  上の端に文字: ({ visible }) => placeAt('ここを押してください', visible, 0.5, 0),
  左下に文字: ({ visible }) => placeAt('電源', visible, 0, 1),
  上半分を残す: ({ visible }) => cutTo(visible, 1, 0.5),
  左の細い所を残す: ({ visible }) => cutTo(visible, 0.3, 1),
};
const placeAt = (text: string, visible: Area, x: number, y: number): ImageEdit => ({
  tool: 'text',
  color: 'red',
  text,
  at: keepInside(
    { text, at: at(visible.x + visible.width * x, visible.y + visible.height * y) },
    visible,
  ),
});
const cutTo = (visible: Area, width: number, height: number): ImageEdit => ({
  tool: 'crop',
  // 残る範囲の左と上へはみ出して切り抜いても、はみ出した分は残らない
  area: {
    x: visible.x - 10,
    y: visible.y - 10,
    width: Math.round(visible.width * width) + 10,
    height: Math.round(visible.height * height) + 10,
  },
});
const within = ({ x, y }: Point, area: Area) =>
  x >= area.x && y >= area.y && x <= area.x + area.width && y <= area.y + area.height;

oracleProperty({
  id: 'photo-label-kept',
  owns: ['lib/image-edit.ts#pictureOf'],
  law: {
    statement:
      '回しても切り抜いても、残る印の文字は端で切れない。印がなくなるのは、中心が切り落とされたときだけ。残る範囲は、切り抜くたびに狭くなり、回すと画像と一緒に向きが変わる。',
    authority: 'issue #558（写真を回せる。番号と短い文字を写真の上に置ける）',
    limits:
      '800×600 の画像で、回す・端に文字を置く（2 種類）・切り抜く（2 種類）を 4 手まで並べる。',
  },
  histories: [1, 2, 3, 4].flatMap((length) => sequences(length, Object.keys(cuts))),
  label: (history) => history.join('・'),
  model: () => ({ inside: true, kept: true, area: true }),
  driver: (history, observe) => {
    let result: unknown;
    try {
      const edits: ImageEdit[] = [];
      let before = pictureOf(image, edits);
      const seen = { inside: true, kept: true, area: true };
      for (const name of history) {
        const edit = cuts[name]?.(before);
        if (edit === undefined) throw new Error(name);
        edits.push(edit);
        const after = pictureOf(image, edits);
        const { visible } = after;
        for (const label of after.labels) {
          const box = labelBox(label, visible);
          // 位置は画素に丸めるので、1 画素までのはみ出しは許す
          const inner = { ...visible, x: visible.x - 1, y: visible.y - 1 };
          inner.width += 2;
          inner.height += 2;
          seen.inside &&=
            within(box, inner) && within(at(box.x + box.width, box.y + box.height), inner);
        }
        const expected = before.labels.filter(
          (label) => edit.tool !== 'crop' || within(label.at, visible),
        );
        const texts = expected.map((label) => label.text);
        if (edit.tool === 'text') texts.push(edit.text);
        seen.kept &&= texts.join() === after.labels.map((label) => label.text).join();
        const { x, y, width, height } = before.visible;
        const area =
          edit.tool === 'rotate'
            ? { x: before.height - y - height, y: x, width: height, height: width }
            : edit.tool === 'crop'
              ? { x, y, width: edit.area.width - 10, height: edit.area.height - 10 }
              : before.visible;
        seen.area &&=
          visible.x === area.x &&
          visible.y === area.y &&
          visible.width === area.width &&
          visible.height === area.height;
        before = after;
      }
      result = seen;
    } catch (error) {
      result = String(error);
    }
    observe('印', result);
  },
  check: (_, trace, expected) =>
    differs('印', '残る印は切れない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '端に置いた文字が、回したあとに切れる',
      history: { enumerated: '上の端に文字・回す' },
      law: '残る印は切れない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), inside: false } })),
    },
  ],
});

/* ---------- 印をつかむ ---------- */

/** 1000×800 の画像での、印の半分の幅と高さ。文字の大きさは 40 画素になる */
const halves = { '1': { x: 32, y: 32 }, 電源を切る: { x: 116, y: 32 } } as const;
const positions = [at(300, 300), at(340, 300), at(340, 340), at(600, 300)];
type Placed = { at: Point; text: keyof typeof halves };
const placed: Placed[] = positions.flatMap((point) =>
  (Object.keys(halves) as Placed['text'][]).map((text) => ({ at: point, text })),
);

oracleProperty({
  id: 'photo-label-grab',
  owns: ['lib/image-edit.ts#labelAt'],
  law: {
    statement:
      '押した所にある印をつかむ。印が小さくても、中心から指の幅までは印の上とみなす。いくつもあれば中心が近いほうで、同じ近さならあとに置いたもの。印のない所では何もつかまない。',
    authority: 'issue #558（スマホの指の操作で置ける）',
    limits:
      '2 種類の印を 0〜2 個、重なる所と離れた所に置き、縦横 20 画素おきと、印の縁と指の幅の 1 画素内と外を押す。',
  },
  histories: [[], ...placed.map((one) => [one]), ...sequences(2, placed)].flatMap((labels) =>
    [0, 60].map((reach) => ({ labels, reach })),
  ),
  label: ({ labels, reach }) =>
    `${labels.map((l) => `${l.text}@${pointText(l.at)}`).join('・') || 'なし'}（${reach}）`,
  model: ({ labels, reach }) =>
    grabs((point) => {
      const near = labels
        .map((label, index) => ({
          index,
          x: Math.abs(label.at.x - point.x),
          y: Math.abs(label.at.y - point.y),
          half: halves[label.text],
        }))
        .filter(({ x, y, half }) => (x <= half.x || x <= reach) && (y <= half.y || y <= reach))
        .sort((a, b) => a.x ** 2 + a.y ** 2 - b.x ** 2 - b.y ** 2 || b.index - a.index);
      return near[0]?.index ?? null;
    }),
  driver: ({ labels, reach }, observe) => {
    const visible = { x: 0, y: 0, width: 1000, height: 800 };
    let result: unknown;
    try {
      result = grabs((point) => {
        const label = labelAt(labels, point, visible, reach);
        // 同じものを 2 つ置く場面では、あとのほうの番号にそろえる（近さも同じなので、あとのほうが選ばれる）
        return label && labels.lastIndexOf(label);
      });
    } catch (error) {
      result = String(error);
    }
    observe('つかむ印', result);
  },
  check: (_, trace, expected) =>
    differs('つかむ印', '近い印をつかむ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '何もない所でも、印をつかむ',
      history: { enumerated: '1@300,300（0）' },
      law: '近い印をつかむ',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: String(o.value).replaceAll('-', '0') })),
    },
  ],
});

/** 印の中心から、印の縁と指の幅の 1 画素内と外までの長さ */
const edges = [32, 60, 116].flatMap((half) => [half - 1, half + 1]);
const pressed = [
  ...Array.from({ length: 12 }, (_, row) =>
    Array.from({ length: 29 }, (_, column) => at(160 + column * 20, 200 + row * 20)),
  ).flat(),
  ...positions.flatMap(({ x, y }) =>
    edges.flatMap((edge) => [at(x - edge, y), at(x + edge, y), at(x, y - edge), at(x, y + edge)]),
  ),
];

/** 押す点ごとに、つかむ印の番号を並べる。つかまなければ「-」 */
const grabs = (grab: (point: Point) => number | null) =>
  pressed.map((point) => grab(point) ?? '-').join('');

/* ---------- ぼかしの区切り ---------- */

/** 画像と、その画像での区切りの下限（24 画素と、短い辺の 25 分の 1 の大きいほう） */
const photos = [
  { width: 300, height: 60, smallest: 24 },
  { width: 1280, height: 800, smallest: 32 },
  { width: 1600, height: 2560, smallest: 64 },
];
const sides = [1, 24, 25, 49, 50, 65, 66, 129, 130, 333, 900];

const sum = (lengths: readonly number[]) => lengths.reduce((total, length) => total + length, 0);
/** start を左上にして、縦横の長さの並びのとおりに行ごとに並べた区切り */
const tiled = (start: Point, widths: readonly number[], heights: readonly number[]) => ({
  columns: widths.length,
  rows: heights.length,
  blocks: heights.flatMap((height, row) =>
    widths.map((width, column) => ({
      x: start.x + sum(widths.slice(0, column)),
      y: start.y + sum(heights.slice(0, row)),
      width,
      height,
    })),
  ),
});

/** 区切りと、1 行目の幅の並びと、1 列目の高さの並び */
const measured = (split: ReturnType<typeof blurBlocks>) => ({
  split,
  widths: split.blocks.slice(0, split.columns).map((block) => block.width),
  heights: split.blocks.filter((_, i) => i % split.columns === 0).map((block) => block.height),
});

oracleProperty({
  id: 'photo-blur-blocks',
  owns: ['lib/image-edit.ts#blurBlocks'],
  law: {
    statement:
      'ぼかす範囲を、隙間も重なりもなく、左上から行ごとに、同じ大きさ（画素に丸める 1 画素の差まで）の区切りに分ける。分けたときの区切りは、24 画素・画像の短い辺の 25 分の 1・範囲の短い辺の 4 分の 1 のどれよりも小さくしない。その 2 倍あまりより粗いままにもしない。',
    authority: '隠した文字を読み戻せないようにする、画像の編集を始めたときからの区切りの決まり',
    limits: '3 種類の画像で、下限とその 2 倍の前後を含む 11 種類ずつの縦横と、2 つの位置。',
  },
  histories: photos.flatMap((photo) =>
    sides.flatMap((width) =>
      sides.flatMap((height) =>
        [at(0, 0), at(7, 14)].map((start) => ({ photo, area: { ...start, width, height } })),
      ),
    ),
  ),
  label: ({ photo, area }) =>
    `${photo.width}×${photo.height}・${pointText(area)}・${area.width}×${area.height}`,
  model: ({ photo, area }) => Math.max(photo.smallest, Math.min(area.width, area.height) / 4),
  driver: ({ photo, area }, observe) => {
    let result: unknown;
    try {
      result = measured(blurBlocks(photo, area));
    } catch (error) {
      result = String(error);
    }
    observe('区切り', result);
  },
  check: ({ area }, trace, smallest) => {
    const seen = trace[0]?.value as ReturnType<typeof measured> | string;
    if (typeof seen === 'string') return violation('区切り', seen, '隙間なく行ごとに並ぶ');
    const { split, widths, heights } = seen;
    const wrong =
      differs('区切り', '隙間なく行ごとに並ぶ', split, tiled(area, widths, heights)) ??
      differs(
        '区切り',
        '範囲をちょうど覆う',
        [sum(widths), sum(heights)],
        [area.width, area.height],
      );
    if (wrong !== undefined) return wrong;
    for (const lengths of [widths, heights]) {
      const [low, high] = [Math.min(...lengths), Math.max(...lengths)];
      const range = `${low}〜${high} 画素`;
      if (high - low > 1) return violation('区切り', range, '同じ大きさに分ける');
      if (lengths.length > 1 && low < smallest)
        return violation('区切り', range, '下限より小さくしない');
      if (high > smallest * 2 + 3) return violation('区切り', range, '粗いままにしない');
    }
    return pass;
  },
  calibrations: [
    {
      name: '列ごとに並べる',
      history: { enumerated: '1280×800・0,0・66×130' },
      law: '隙間なく行ごとに並ぶ',
      corrupt: (trace) =>
        trace.map((o) => {
          const split = tiled(at(0, 0), [33, 33], [43, 44, 43]);
          split.blocks.sort((a, b) => a.x - b.x || a.y - b.y);
          return { ...o, value: measured(split) };
        }),
    },
    {
      name: '端の余りをぼかさない',
      history: { enumerated: '1280×800・0,0・66×66' },
      law: '範囲をちょうど覆う',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: measured(tiled(at(0, 0), [32, 32], [33, 33])) })),
    },
    {
      name: '端に細い余りを残す',
      history: { enumerated: '1280×800・0,0・66×66' },
      law: '同じ大きさに分ける',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: measured(tiled(at(0, 0), [32, 32, 2], [33, 33])) })),
    },
    {
      name: '文字が読める細かさに分ける',
      history: { enumerated: '1280×800・0,0・66×66' },
      law: '下限より小さくしない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: measured(tiled(at(0, 0), [22, 22, 22], [33, 33])) })),
    },
    {
      name: '広い範囲を分けない',
      history: { enumerated: '1280×800・0,0・333×66' },
      law: '粗いままにしない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: measured(tiled(at(0, 0), [333], [33, 33])) })),
    },
  ],
});

/* ---------- 選んで直す ---------- */

const wide: Area = { x: 0, y: 0, width: 800, height: 600 };
const red: LineStyle = { color: 'red', width: 'medium' };
/** 直すものと、同じ場面に置く、直さないもの */
const drawings: Record<string, ImageEdit> = {
  矢印: { tool: 'arrow', line: red, from: at(100, 100), to: at(300, 200), bend: null },
  曲がった矢印: {
    tool: 'arrow',
    line: red,
    from: at(100, 400),
    to: at(400, 400),
    bend: at(250, 300),
  },
  枠: { tool: 'rect', line: red, area: { x: 500, y: 100, width: 200, height: 100 } },
  丸: { tool: 'ellipse', line: red, area: { x: 500, y: 350, width: 160, height: 120 } },
  ぼかし: { tool: 'blur', area: { x: 20, y: 20, width: 60, height: 60 } },
  番号: { tool: 'number', color: 'red', at: at(400, 250) },
  文字: { tool: 'text', color: 'red', at: at(300, 500), text: 'ここ' },
};
const names = Object.keys(drawings);
const changes: Record<string, (id: number) => ImageEdit> = {
  色: (id) => ({ tool: 'style', id, style: { color: 'blue' } }),
  太さ: (id) => ({ tool: 'style', id, style: { width: 'thick' } }),
};
/** 直したあとに変わるはずの所。線のないものの太さのように、合わない直し方では何も変わらない */
const altered = (name: string, change: string): object => {
  if (name === 'ぼかし') return {};
  if (name === '番号' || name === '文字') return change === '色' ? { color: 'blue' } : {};
  return { line: change === '色' ? { ...red, color: 'blue' } : { ...red, width: 'thick' } };
};
/** 描いたものを、id の順に並べる */
const drawnIn = ({ shapes, labels }: Picture) => [...shapes, ...labels].sort((a, b) => a.id - b.id);

oracleProperty({
  id: 'photo-mark-change',
  owns: ['lib/image-edit.ts#pictureOf'],
  law: {
    statement:
      '描いてあるものを 1 つ直すと、その選んだ所だけが変わり、ほかのものは変わらない。間に切り抜いて別の印がなくなっても、同じものを直す。',
    authority: 'issue #643（移動・形状・色・太さを変えても、ほかの注釈は変わらない）',
    limits:
      '7 種類を 1 つずつ描いた画像で、1 つの色か太さを直す。間に切り抜くかどうか。場所と形は photo-mark-drag で確かめる。',
  },
  histories: names.flatMap((name) =>
    Object.keys(changes).flatMap((change) => [false, true].map((crop) => ({ name, change, crop }))),
  ),
  label: ({ name, change, crop }) => `${name}・${change}${crop ? '・切り抜いてから' : ''}`,
  model: ({ name, change, crop }) =>
    names.flatMap((other, id) => {
      // 下の端の文字だけが、切り抜くとなくなる
      if (crop && other === '文字') return [];
      const { tool, ...edit } = drawings[other] as ImageEdit;
      const label = other === '番号' ? { text: '1' } : other === '文字' ? {} : { tool };
      return [{ ...edit, ...label, id, ...(other === name ? altered(name, change) : {}) }];
    }),
  driver: ({ name, change, crop }, observe) => {
    let result: unknown;
    try {
      const edits = Object.values(drawings);
      if (crop) edits.push({ tool: 'crop', area: { ...wide, height: 480 } });
      edits.push((changes[change] as (typeof changes)[string])(names.indexOf(name)));
      result = drawnIn(pictureOf(image, edits));
    } catch (error) {
      result = String(error);
    }
    observe('描いたもの', result);
  },
  check: (_, trace, expected) =>
    differs('描いたもの', '選んだものだけを直す', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '隣のものまで色が変わる',
      history: { enumerated: '枠・色' },
      law: '選んだものだけを直す',
      corrupt: (trace) =>
        trace.map((o) => ({
          ...o,
          value: (o.value as object[]).map((one) => ({ ...one, line: { color: 'blue' } })),
        })),
    },
  ],
});

/** 描いたものを、選べる形で取り出す */
const marks = Object.fromEntries(
  drawnIn(pictureOf(image, Object.values(drawings))).map((mark, i) => [names[i], mark]),
) as Record<string, Mark>;
const markNames = names.filter((name) => name !== 'ぼかし');
/** 引く長さ。端で止まる長さと、形が裏返る長さを入れる */
const pulled = [-900, -130, -3, 0, 40, 260, 900];
const pointsOf = (mark: Mark): Point[] => {
  if ('text' in mark) return [mark.at];
  if (mark.tool === 'arrow') return [mark.from, mark.to, mark.bend ?? mark.from];
  const { x, y, width, height } = mark.area;
  return [at(x, y), at(x + width, y + height)];
};

oracleProperty({
  id: 'photo-mark-drag',
  owns: [
    'lib/image-edit.ts#dragMark',
    'lib/image-edit.ts#moveShape',
    'lib/image-edit.ts#handlesOf',
  ],
  law: {
    statement:
      '全体を引くと、形を保ったまま、引いた分だけ動き、画像の端で止まる。つかんだ所を引くと、そこだけが引いた所へ動き、矢印ではほかの 2 点、枠と丸では向かいの角が動かない。色と太さはどれでも変わらない。',
    authority: 'issue #643（両端で位置を、曲げ点で曲がり具合を変える。移動・形状を調整できる）',
    limits:
      '矢印 2 種類・枠・番号・文字を、全体と、つかめる所ごとに、縦横 7 通りずつ引く。丸の角は円に寄せるので photo-drawn で確かめる。4 画素より小さくする引き方と、ほぼまっすぐに戻す引き方は、変えないか、まっすぐにする。',
  },
  histories: markNames.flatMap((name) =>
    [null, 0, 1, 2, 3].flatMap((grip) => {
      const count = { 矢印: 3, 曲がった矢印: 3, 枠: 4 }[name] ?? 0;
      if (grip !== null && grip >= count) return [];
      return pulled.flatMap((x) => pulled.map((y) => ({ name, grip, by: at(x, y) })));
    }),
  ),
  label: ({ name, grip, by }) => `${name}・${grip ?? '全体'}・${pointText(by)}`,
  model: ({ name, grip, by }) => {
    const mark = marks[name] as Mark;
    const clamp = (value: number, low: number, high: number) =>
      Math.max(low, Math.min(high, value));
    if (grip === null) {
      if ('text' in mark)
        return { ...mark, at: clear(at(mark.at.x + by.x, mark.at.y + by.y), mark.text, image) };
      const all = pointsOf(mark);
      const [xs, ys] = [all.map((p) => p.x), all.map((p) => p.y)];
      const x = clamp(by.x, -Math.min(...xs), 800 - Math.max(...xs));
      const y = clamp(by.y, -Math.min(...ys), 600 - Math.max(...ys));
      const go = (p: Point) => at(p.x + x, p.y + y);
      return mark.tool === 'arrow'
        ? { ...mark, from: go(mark.from), to: go(mark.to), bend: mark.bend && go(mark.bend) }
        : { ...mark, area: { ...mark.area, ...go(mark.area) } };
    }
    const reached = (p: Point) => at(clamp(p.x + by.x, 0, 800), clamp(p.y + by.y, 0, 600));
    if ('text' in mark) return mark;
    if (mark.tool === 'arrow') {
      if (grip === 0) return { ...mark, from: reached(mark.from) };
      if (grip === 2) return { ...mark, to: reached(mark.to) };
      const bend = reached(mark.bend ?? at(200, 150));
      return { ...mark, bend };
    }
    // 左上・右上・右下・左下の順。向かいの角は動かない
    const own = [at(500, 100), at(700, 100), at(700, 200), at(500, 200)] as const;
    const fixed = own[(grip + 2) % 4] as Point;
    const moved = reached(own[grip] as Point);
    return {
      ...mark,
      area: {
        x: Math.min(fixed.x, moved.x),
        y: Math.min(fixed.y, moved.y),
        width: Math.abs(fixed.x - moved.x),
        height: Math.abs(fixed.y - moved.y),
      },
    };
  },
  driver: ({ name, grip, by }, observe) => {
    let result: unknown;
    try {
      const mark = marks[name] as Mark;
      const handle = grip === null ? null : (handlesOf(mark)[grip] ?? null);
      const dragged = dragMark(mark, handle, by, wide, 4);
      // 編集にして当て直しても、引いて見せたとおりになる
      const edits: ImageEdit[] = [...Object.values(drawings), { tool: 'place', mark: dragged }];
      result = { dragged, applied: drawnIn(pictureOf(image, edits))[mark.id] };
    } catch (error) {
      result = String(error);
    }
    observe('引いたもの', result);
  },
  check: ({ name, grip }, trace, expected) => {
    const seen = trace[0]?.value;
    if (typeof seen === 'string') return violation('引いたもの', seen, 'つかんだ所だけが動く');
    let want = expected as Mark;
    if (!('text' in want) && want.tool === 'arrow' && grip === 1 && want.bend !== null) {
      // 両端を結ぶ線から 6 画素より近ければ、まっすぐに戻す
      const { from, to, bend } = want;
      const t = [0, ...Array.from({ length: 4000 }, (_, i) => (i + 1) / 4000)];
      const gap = Math.min(
        ...t.map((n) =>
          Math.hypot(from.x + (to.x - from.x) * n - bend.x, from.y + (to.y - from.y) * n - bend.y),
        ),
      );
      if (gap < 6) want = { ...want, bend: null };
    }
    if (
      !('text' in want) &&
      want.tool === 'rect' &&
      Math.min(want.area.width, want.area.height) < 4
    )
      want = marks[name] as Mark;
    return (
      differs('引いたもの', 'つかんだ所だけが動く', seen, { dragged: want, applied: want }) ?? pass
    );
  },
  calibrations: [
    {
      name: '曲げると、先も一緒に動く',
      history: { enumerated: '矢印・1・40,260' },
      law: 'つかんだ所だけが動く',
      corrupt: (trace) =>
        trace.map((o) => {
          const dragged = { ...marks.矢印, bend: at(240, 410), to: at(340, 460) };
          return { ...o, value: { dragged, applied: dragged } };
        }),
    },
  ],
});

/* ---------- 選ぶ・つかむ ---------- */

/** 押す点と、選ばれるもの。線の近く・囲んだ中・重なり・何もない所 */
const taps: [what: string, point: Point, name: string | null][] = [
  ['矢印の線の上', at(200, 150), '矢印'],
  ['矢印の線から 20 画素', at(191, 168), '矢印'],
  ['矢印の線から 25 画素', at(189, 172), null],
  ['矢印の先', at(300, 200), '矢印'],
  ['曲がった矢印の、曲げた所', at(250, 300), '曲がった矢印'],
  ['曲がった矢印の、両端を結んだ所', at(250, 400), null],
  ['枠の線の上', at(500, 150), '枠'],
  ['枠の中', at(600, 150), '枠'],
  ['枠の外 20 画素', at(720, 150), '枠'],
  ['枠の外 25 画素', at(725, 150), null],
  ['丸の中', at(580, 410), '丸'],
  ['丸の中の、右下寄り', at(625, 430), '丸'],
  ['丸の右の縁', at(660, 410), '丸'],
  ['丸の右の外 15 画素', at(675, 410), '丸'],
  ['丸の下の外 15 画素', at(580, 485), '丸'],
  ['丸の外で、丸を囲む四角の中。線からは 25 画素', at(658, 468), null],
  ['丸を囲む四角の角の外。線からは 35 画素', at(665, 475), null],
  ['ぼかしの中', at(50, 50), null],
  ['番号', at(400, 250), '番号'],
  ['文字', at(300, 500), '文字'],
  ['何もない所', at(750, 560), null],
];
/** もう 1 つの画像。同じ所に、大きな枠・小さな枠・番号を重ねる */
const stacked: ImageEdit[] = [
  { tool: 'rect', line: red, area: { x: 100, y: 100, width: 600, height: 400 } },
  { tool: 'rect', line: red, area: { x: 350, y: 250, width: 100, height: 100 } },
  { tool: 'rect', line: red, area: { x: 350, y: 250, width: 100, height: 100 } },
  { tool: 'number', color: 'red', at: at(100, 100) },
];
const stackedTaps: [what: string, point: Point, id: number][] = [
  ['重ねた枠の中では、近い枠のうちあとに描いたもの', at(400, 300), 2],
  ['大きな枠だけの所', at(200, 300), 0],
  ['大きな枠の中の、隅寄り', at(670, 470), 0],
  ['枠の角に置いた番号', at(100, 100), 3],
];

/** 切り抜いたあとに押す点。x が 200 から 600、y が 120 から 480 の範囲だけが残る */
const cropped: ImageEdit[] = [
  { tool: 'rect', line: red, area: { x: 100, y: 100, width: 600, height: 400 } },
  { tool: 'arrow', line: red, from: at(190, 200), to: at(150, 300), bend: null },
  { tool: 'arrow', line: red, from: at(190, 400), to: at(400, 400), bend: null },
  { tool: 'arrow', line: red, from: at(560, 110), to: at(560, 200), bend: null },
  { tool: 'arrow', line: red, from: at(480, 130), to: at(520, 110), bend: null },
  { tool: 'crop', area: { x: 200, y: 120, width: 400, height: 360 } },
];
const croppedTaps: [what: string, point: Point, id: number | null][] = [
  ['残る範囲を囲む、見えない枠の中', at(400, 250), null],
  ['外の矢印まで 11 画素の、残る範囲の端', at(201, 200), null],
  ['端が切れた矢印の、見えている所', at(205, 400), 2],
  ['端が切れた縦の矢印の、見えている所', at(560, 125), 3],
  ['見えている先まで 22 画素より遠く、切れた先には近い所', at(523, 121), null],
];

oracleProperty({
  id: 'photo-mark-pick',
  owns: [
    'lib/image-edit.ts#markAt',
    'lib/image-edit.ts#encloses',
    'lib/image-edit.ts#traceOf',
    'lib/image-edit.ts#awayFrom',
    'lib/image-edit.ts#within',
  ],
  law: {
    statement:
      '押した所の注釈を選ぶ。番号と文字が先で、次に、線が指の幅の中でいちばん近いか、囲んだ中にある形。ぼかしと、切り落として見えない線と、何もない所では、何も選ばない。',
    authority: 'issue #643（矢印・枠・円・番号・文字を選べる。ぼかしを壊さない）',
    limits:
      '3 枚の画像の、線の近く・囲んだ中・重なり・切り落とした線・何もない所の 30 点。指の幅は 22 画素。',
  },
  histories: [
    ...taps.map(([what, point, name]) => ({
      what,
      point,
      edits: Object.values(drawings),
      id: name === null ? null : names.indexOf(name),
    })),
    ...stackedTaps.map(([what, point, id]) => ({ what, point, edits: stacked, id })),
    ...croppedTaps.map(([what, point, id]) => ({ what, point, edits: cropped, id })),
  ],
  label: ({ what }) => what,
  model: ({ id }) => id,
  driver: ({ point, edits }, observe) => {
    let result: unknown;
    try {
      result = markAt(pictureOf(image, edits), point, 22)?.id ?? null;
    } catch (error) {
      result = String(error);
    }
    observe('選ぶもの', result);
  },
  check: (_, trace, expected) =>
    differs('選ぶもの', '押した所のものを選ぶ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '曲げる前の線の上で選ぶ',
      history: { enumerated: '曲がった矢印の、両端を結んだ所' },
      law: '押した所のものを選ぶ',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: 1 })),
    },
  ],
});

const grips: [name: string, point: Point, index: number | null][] = [
  ['矢印', at(100, 100), 0],
  ['矢印', at(120, 100), 0],
  ['矢印', at(125, 100), null],
  ['矢印', at(200, 150), 1],
  ['矢印', at(300, 190), 2],
  ['曲がった矢印', at(250, 300), 1],
  ['曲がった矢印', at(250, 400), null],
  ['枠', at(500, 100), 0],
  ['枠', at(700, 100), 1],
  ['枠', at(700, 200), 2],
  ['枠', at(500, 200), 3],
  ['枠', at(600, 150), null],
  ['番号', at(400, 250), null],
];
/** 長さ 30 の横の矢印。つかむ所の間は 15 画素 */
const short: Mark = {
  id: 0,
  tool: 'arrow',
  line: red,
  from: at(100, 100),
  to: at(130, 100),
  bend: null,
};
/** 大きく折り返して、両端が 10 画素まで近づいた矢印。どちらの端も、指の幅の中に入る */
const folded: Mark = { ...short, to: at(100, 110), bend: at(200, 105) };

oracleProperty({
  id: 'photo-mark-handle',
  owns: ['lib/image-edit.ts#handleAt', 'lib/image-edit.ts#handlesOf'],
  law: {
    statement:
      '矢印は両端と真ん中（曲げてあれば曲げた所）、枠と丸は 4 つの角をつかめる。指の幅の中の、いちばん近い所をつかむ。小さな形では幅を狭めるが、指の幅の 3 分の 1 は残す。番号と文字に、つかむ所はない。',
    authority: 'issue #643（矢印は両端と曲げ点をドラッグする。タッチで操作できる）',
    limits:
      '4 種類の 13 点と、30 画素の短い矢印の 7 点と、折り返した矢印の 3 点。指の幅は 22 画素。',
  },
  histories: [
    ...grips.map(([name, point, index]) => ({ name, mark: marks[name] as Mark, point, index })),
    ...[
      [100, 0],
      [107, 0],
      [108, 1],
      [115, 1],
      [123, 2],
      [137, 2],
      [138, null],
    ].map(([x = 0, index = null]) => ({
      name: '短い矢印',
      mark: short,
      point: at(x ?? 0, 100),
      index,
    })),
    ...[
      [101, 0],
      [105, 0],
      [109, 2],
    ].map(([y = 0, index = null]) => ({
      name: '折り返した矢印',
      mark: folded,
      point: at(100, y ?? 0),
      index,
    })),
  ],
  label: ({ name, point }) => `${name}・${pointText(point)}`,
  model: ({ index }) => index,
  driver: ({ mark, point }, observe) => {
    let result: unknown;
    try {
      const handle = handleAt(mark, point, 22);
      result =
        handle &&
        handlesOf(mark).findIndex(({ at }) => at.x === handle.at.x && at.y === handle.at.y);
    } catch (error) {
      result = String(error);
    }
    observe('つかむ所', result);
  },
  check: (_, trace, expected) =>
    differs('つかむ所', '近い所をつかむ', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '枠の中でも、角をつかむ',
      history: { enumerated: '枠・600,150' },
      law: '近い所をつかむ',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: 0 })),
    },
  ],
});
