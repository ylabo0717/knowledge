import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import {
  type Area,
  blurBlocks,
  type Drag,
  drawnEdit,
  type ImageEdit,
  keepInside,
  type LineStyle,
  labelAt,
  labelBox,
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
  '1 つ目を動かす': { tool: 'move', label: 0, at: at(60, 180) },
  '2 つ目を動かす': { tool: 'move', label: 1, at: at(400, 60) },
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
  },
};

/** 印を置く手で、色と、置く位置と文字。番号の文字は、置いた順で決まる */
const written: Record<string, { color: string; at: Point; text: string | null }> = {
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
  histories: [0, 1, 2, 3, 4].flatMap((length) => sequences(length, Object.keys(steps))),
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
          `矢印 white thin ${pointText(moved(at(60, 80), i))} ${pointText(moved(at(260, 160), i))}`,
        ];
      return [];
    });
    const marks = labels.map((i, order) => {
      const name = history[i] ?? '';
      const { color, at: own, text: fixed } = written[name] as (typeof written)[string];
      const text =
        fixed ?? `${labels.slice(0, order + 1).filter((l) => history[l] === '番号').length}`;
      const move = history.findLastIndex(
        (other, j) => j > i && other === ['1 つ目を動かす', '2 つ目を動かす'][order],
      );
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
      const { width, height, turns, shapes, labels } = pictureOf(
        image,
        history.flatMap((name) => steps[name] ?? []),
      );
      result = [
        `${width}×${height}`,
        `${turns} 回`,
        ...shapes.map((shape) => {
          if (shape.tool === 'blur') return shape.tool;
          const style = `${shape.line.color} ${shape.line.width}`;
          return shape.tool === 'arrow'
            ? `矢印 ${style} ${pointText(shape.from)} ${pointText(shape.to)}`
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
      return width ** 2 + height ** 2 < 16 ? null : { tool, line, from: start, to };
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
      result = grabs((point) => labelAt(labels, point, visible, reach));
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
