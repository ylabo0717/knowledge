import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  type Area,
  type ImageEdit,
  keepInside,
  labelAt,
  labelBox,
  type Point,
  pictureOf,
} from './image-edit';

const sequences = <T>(length: number, from: readonly T[]): T[][] =>
  length === 0
    ? [[]]
    : sequences(length - 1, from).flatMap((rest) => from.map((one) => [...rest, one]));

/* ---------- 回す・動かす ---------- */

const image = { width: 40, height: 30 };
const at = (x: number, y: number): Point => ({ x, y });
const steps: Record<string, ImageEdit> = {
  回す: { tool: 'rotate' },
  番号: { tool: 'number', at: at(5, 7) },
  文字: { tool: 'text', at: at(11, 3), text: 'ここ' },
  '1 つ目を動かす': { tool: 'move', label: 0, at: at(2, 9) },
  '2 つ目を動かす': { tool: 'move', label: 1, at: at(20, 1) },
  枠: { tool: 'rect', area: { x: 1, y: 2, width: 10, height: 4 } },
  矢印: { tool: 'arrow', from: at(3, 4), to: at(13, 8) },
};

/** 縦横が size の画像の点が、右に 90 度ずつ turns 回したあとに移る位置 */
function turned({ x, y }: Point, { width, height }: typeof image, turns: number): Point {
  if (turns === 1) return at(height - y, x);
  if (turns === 2) return at(width - x, height - y);
  return turns === 3 ? at(y, width - x) : at(x, y);
}

const pointText = ({ x, y }: Point) => `${x},${y}`;

oracleProperty({
  id: 'photo-picture',
  owns: ['lib/image-edit.ts#pictureOf'],
  law: {
    statement:
      '右に 90 度回すと、それまでに描いたものは、画像の同じ所に付いたまま回る。動かした印は最後に動かした所にあり、ほかの印は動かない。番号は置いた順に 1 から振り、動かしても変わらない。',
    authority: 'issue #558（写真を 90 度ずつ回せる。番号と短い文字を置いて動かせる）',
    limits: '回す・番号・文字・1 つ目と 2 つ目の印を動かす・枠・矢印を、5 手まで並べる。',
  },
  histories: [0, 1, 2, 3, 4, 5].flatMap((length) => sequences(length, Object.keys(steps))),
  label: (history) => history.join('・') || 'なし',
  model: (history) => {
    // 何手目かで描いたものを、そのあとに回した回数だけ一度に移す
    const turnsBefore = (i: number) => history.slice(0, i).filter((name) => name === '回す').length;
    const total = turnsBefore(history.length);
    const sizeAt = (turns: number) =>
      turns % 2 === 1 ? { width: image.height, height: image.width } : image;
    const moved = (point: Point, i: number) =>
      turned(point, sizeAt(turnsBefore(i)), (total - turnsBefore(i)) % 4);
    const labels = history.flatMap((name, i) => (name === '番号' || name === '文字' ? [i] : []));
    const marks = history.flatMap((name, i) => {
      if (name === '枠') {
        const a = moved(at(1, 2), i);
        const b = moved(at(11, 6), i);
        return [
          `枠 ${Math.min(a.x, b.x)},${Math.min(a.y, b.y)} ${Math.abs(a.x - b.x)}×${Math.abs(a.y - b.y)}`,
        ];
      }
      if (name === '矢印')
        return [`矢印 ${pointText(moved(at(3, 4), i))} ${pointText(moved(at(13, 8), i))}`];
      const order = labels.indexOf(i);
      if (order === -1) return [];
      const text =
        name === '文字'
          ? 'ここ'
          : labels.slice(0, order + 1).filter((l) => history[l] === '番号').length;
      const move = history.findLastIndex(
        (other, j) => j > i && other === ['1 つ目を動かす', '2 つ目を動かす'][order],
      );
      const last = order === 0 ? at(2, 9) : at(20, 1);
      const own = name === '文字' ? at(11, 3) : at(5, 7);
      return [`${text} ${pointText(move === -1 ? moved(own, i) : moved(last, move))}`];
    });
    const { width, height } = sizeAt(total);
    return [`${width}×${height}`, `${total % 4} 回`, ...marks];
  },
  driver: (history, observe) => {
    let result: unknown;
    try {
      const { width, height, turns, marks } = pictureOf(
        image,
        history.flatMap((name) => steps[name] ?? []),
      );
      result = [
        `${width}×${height}`,
        `${turns} 回`,
        ...marks.map((mark) => {
          if (mark.tool === 'label') return `${mark.text} ${pointText(mark.at)}`;
          if (mark.tool === 'arrow') return `矢印 ${pointText(mark.from)} ${pointText(mark.to)}`;
          return `枠 ${pointText(mark.area)} ${mark.area.width}×${mark.area.height}`;
        }),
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
      corrupt: (trace) => trace.map((o) => ({ ...o, value: ['30×40', '1 回', '1 5,7'] })),
    },
  ],
});

/* ---------- 印の大きさと位置 ---------- */

const areas: Record<string, Area> = {
  横長: { x: 0, y: 0, width: 1280, height: 800 },
  縦長: { x: 100, y: 50, width: 600, height: 1600 },
  大きな写真: { x: 0, y: 0, width: 4032, height: 3024 },
  小さな画像: { x: 7, y: 3, width: 90, height: 60 },
};
const texts = ['1', '12', '電源', 'Wi-Fi の設定', 'あいうえおかきくけこさしすせそたちつてと'];
const ratios = [-0.2, 0, 0.3, 0.5, 1, 1.4];

oracleProperty({
  id: 'photo-label-inside',
  owns: ['lib/image-edit.ts#keepInside', 'lib/image-edit.ts#labelBox'],
  law: {
    statement:
      '画像のどこを押しても、印の全体が残る範囲に入る。初めから入っている印は動かさない。文字は全角 1 文字分の幅を持ち、画像の幅いっぱいに見ている画面でも読める大きさになる。',
    authority: 'issue #558（番号と短い文字を、写真の上に置いて動かせる）',
    limits:
      '4 種類の大きさの画像と、1〜20 文字の 5 つの文字と、縦横 6 つずつの位置。読める大きさは、長い文字を幅に収めるときを除く。',
  },
  histories: Object.keys(areas).flatMap((area) =>
    texts.flatMap((text) => ratios.flatMap((x) => ratios.map((y) => ({ area, text, x, y })))),
  ),
  label: ({ area, text, x, y }) => `${area}・${text}・${x}・${y}`,
  model: () => ({ inside: true, still: true, fits: true, readable: true }),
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
        still:
          !isInside({ ...pressed, at: pressed.at }) ||
          Math.hypot(placed.at.x - pressed.at.x, placed.at.y - pressed.at.y) <= 2,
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
  ],
});

/** 1000×800 の画像での、印の半分の幅と高さ。文字の大きさは 40 画素になる */
const halves = { '1': { x: 36, y: 32 }, 電源を切る: { x: 116, y: 32 } } as const;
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
    limits: '2 種類の印を 0〜2 個、重なる所と離れた所に置き、縦横 20 画素おきに押す。',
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

/** 格子の点ごとに、つかむ印の番号を並べる。つかまなければ「-」 */
function grabs(grab: (point: Point) => number | null): string {
  let result = '';
  for (let y = 200; y <= 420; y += 20)
    for (let x = 160; x <= 720; x += 20) result += grab(at(x, y)) ?? '-';
  return result;
}
