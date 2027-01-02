import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  besideTip,
  type Drag,
  drawnEdit,
  type LineStyle,
  labelBox,
  labelPath,
  linePath,
  type Point,
  type View,
} from './image-edit';
import { areas, at, wide } from './testing/image-edit';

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
const tools: Drag['tool'][] = ['arrow', 'rect', 'ellipse', 'blur'];
const lines: LineStyle[] = [
  { color: 'red', width: 'medium' },
  { color: 'blue', width: 'thick' },
];

/** 線の見た目ごとに、ぼかしの強さも替える */
const strengthOf = (line: LineStyle) => (line.width === 'thick' ? 'strongest' : 'normal');

oracleProperty({
  id: 'photo-drawn',
  owns: ['lib/image-edit.ts#drawnEdit'],
  law: {
    statement:
      'どの向きに引いても、引き始めの点を角にして囲んだ範囲になる。丸は、短い辺が長い辺の 0.85 倍以上なら、短い辺を直径にした円になり、円も引き始めの点を角にして、囲んだ範囲の外に出ない。矢印は、引き始めから引き終わりへ向く。線で描く形は引いたときに選んであった色と太さを、ぼかしは強さを持つ。矢印は長さが、ほかは短い辺が 4 画素より小さければ、押しただけとみなして何も作らない。',
    authority:
      '線の色と太さを選べて、円と楕円を描けるようにする依頼と、画像の編集を始めたときからの決まり',
    limits: '4 つの向きと、23 通りの長さと、2 通りの線の色と太さ（ぼかしでは強さ）。',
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
    return tool === 'rect' || tool === 'ellipse'
      ? { tool, line, area }
      : { tool, area, strength: strengthOf(line) };
  },
  driver: ({ tool, line, width, height, right, down }, observe) => {
    let result: unknown;
    try {
      const to = at(start.x + width * right, start.y + height * down);
      const drag = { from: start, to };
      result = drawnEdit(
        tool === 'blur' ? { ...drag, tool, strength: strengthOf(line) } : { ...drag, tool, line },
        4,
      );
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

/** パスを、閉じた形ごとの、通る点の並びにする */
const loopsOf = (path: string): Point[][] =>
  path
    .split('Z')
    .filter((loop) => loop !== '')
    .map((loop) =>
      [...loop.matchAll(/[MLA]([^MLA]+)/g)].map(([, numbers = '']) => {
        const [x = 0, y = 0] = numbers.trim().split(/ +/).map(Number).slice(-2);
        return at(x, y);
      }),
    );
/** 回る向き。画面の右回りが正 */
const spin = (loop: readonly Point[]) =>
  Math.sign(
    loop.reduce((sum, a, i) => {
      const b = loop[(i + 1) % loop.length] ?? a;
      return sum + a.x * b.y - b.x * a.y;
    }, 0),
  );
const apart = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.y - b.y);

/** 点から、棒の芯までの長さ */
const toRod = (point: Point, { from, to }: { from: Point; to: Point }) => {
  const [x, y] = [to.x - from.x, to.y - from.y];
  const along = ((point.x - from.x) * x + (point.y - from.y) * y) / (x * x + y * y || 1);
  const t = Math.max(0, Math.min(1, along));
  return apart(point, at(from.x + x * t, from.y + y * t));
};

/** 引いた点。まっすぐ・折り返し・交わる線・2 点だけ */
const trails: Record<string, Point[]> = {
  '2 点': [at(100, 100), at(140, 130)],
  折り返し: [at(100, 100), at(300, 100), at(120, 104)],
  交わる線: [at(100, 100), at(200, 200), at(200, 100), at(100, 200)],
  ぎざぎざ: Array.from({ length: 30 }, (_, i) => at(100 + i * 10, i % 2 === 0 ? 100 : 130)),
};

oracleProperty({
  id: 'photo-pen',
  owns: ['lib/image-edit.ts#linePath', 'lib/image-edit.ts#penPath', 'lib/image-edit.ts#penLine'],
  law: {
    statement:
      '手描きの線は、引き始めから引き終わりまで途切れずにつながり、選んだ太さになる。自分と交わっても、交わった所が抜けない。角は、引いた点の近くで丸くなる。',
    authority: 'issue #644（ペンで自由線を描き、色・太さを選べる）',
    limits: '4 通りの引き方と、3 つの太さ。角から離れるのは、隣の点までの長さの半分まで。',
  },
  histories: Object.keys(trails).flatMap((trail) =>
    (['thin', 'medium', 'thick'] as const).map((width) => ({ trail, width })),
  ),
  label: ({ trail, width }) => `${trail}・${width}`,
  // 800×600 の画像の普通の線は 4 画素
  model: ({ width }) => ({
    width: { thin: 2, medium: 4, thick: 8 }[width],
    spins: [1],
    joined: true,
    ends: true,
    near: true,
  }),
  driver: ({ trail, width }, observe) => {
    let result: unknown;
    try {
      const points = trails[trail] as Point[];
      const path = linePath({ tool: 'pen', line: { color: 'red', width }, points }, wide);
      const loops = loopsOf(path);
      // 棒は、始まりの左・終わりの左・終わりの右・始まりの右・始まりの左の順に通る
      const middle = (a?: Point, b?: Point) =>
        at(((a?.x ?? 0) + (b?.x ?? 0)) / 2, ((a?.y ?? 0) + (b?.y ?? 0)) / 2);
      const rods = loops.map((loop) => ({
        from: middle(loop[0], loop[3]),
        to: middle(loop[1], loop[2]),
        width: Math.round(apart(loop[0] as Point, loop[3] as Point)),
      }));
      const [first, last] = [points[0] as Point, points.at(-1) as Point];
      const line = rods.flatMap(({ from, to }) => [from, to]);
      result = {
        width: [...new Set(rods.map((rod) => rod.width))].join(),
        spins: [...new Set(loops.map(spin))],
        joined: rods.every(({ from }, i) => i === 0 || apart(from, rods[i - 1]?.to ?? from) < 0.1),
        ends: apart(line[0] as Point, first) < 0.1 && apart(line.at(-1) as Point, last) < 0.1,
        near: points.every((point, i) => {
          const steps = [points[i - 1], points[i + 1]].map((next) =>
            next ? apart(point, next) : 0,
          );
          return Math.min(...rods.map((rod) => toRod(point, rod))) <= Math.max(...steps) / 2 + 0.1;
        }),
      };
      result = { ...(result as object), width: Number((result as { width: string }).width) };
    } catch (error) {
      result = String(error);
    }
    observe('線', result);
  },
  check: (_, trace, expected) =>
    differs('線', '途切れも抜けもない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '交わった所が抜ける',
      history: { enumerated: '交わる線・medium' },
      law: '途切れも抜けもない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), spins: [1, -1] } })),
    },
  ],
});

const speeches: Record<string, string> = {
  短い: 'ここ',
  ちょうど1行: 'あいうえおかきくけこさしす'.padEnd(14, 'せ'),
  日本語の長い文: 'このボタンを押すと、選んだノートがまとめて公開されます。',
  英語の長い文: 'Press this button to publish every selected note',
  切れ目のない長い語: 'https://knowledge.example.com/notes/1234567890',
  いちばん長い文: 'あ'.repeat(60),
  空白の続く文: `${'あ'.repeat(14)}${' '.repeat(40)}いう`,
};
const tips = [0, 0.1, 0.5, 0.9, 1];
const pages = ['横長', '縦長', '大きな写真', '小さな画像'];

oracleProperty({
  id: 'photo-callout',
  owns: [
    'lib/image-edit.ts#besideTip',
    'lib/image-edit.ts#labelPath',
    'lib/image-edit.ts#linesOf',
    'lib/image-edit.ts#labelBox',
  ],
  law: {
    statement:
      'どこを指しても、吹き出しの文字は残る範囲の中に、指す点を隠さずに出て、先は指す点に届く。全角 14 文字を超える文だけを折り返し、どの行も 14 文字までで、字と、行の途中の空白は欠けず、空白だけの行もない。上下か左右のどちらかでは、前後に字 1 つ分の間をあけても、画像の半分に収まる大きさにする。先と地の重なりは抜けない。',
    authority: 'issue #644（文字入りの吹き出しを追加し、画像の内容を隠さずに補足する）',
    limits: '4 種類の大きさの画像と、7 つの文と、縦横 5 つずつの指す点。',
  },
  histories: pages.flatMap((page) =>
    Object.keys(speeches).flatMap((text) =>
      tips.flatMap((x) => tips.map((y) => ({ page, text, x, y }))),
    ),
  ),
  label: ({ page, text, x, y }) => `${page}・${text}・${x}・${y}`,
  model: ({ text }) => ({
    inside: true,
    clear: true,
    reaches: true,
    spins: [1],
    text: (speeches[text] ?? '').replaceAll(' ', ''),
    folded: text !== '短い' && text !== 'ちょうど1行',
    wrapped: true,
    rows: true,
    room: true,
    spaced: text === '英語の長い文',
  }),
  driver: ({ page, text: name, x, y }, observe) => {
    let result: unknown;
    try {
      const area = areas[page] as View;
      const text = speeches[name] ?? '';
      const tip = at(Math.round(area.x + area.width * x), Math.round(area.y + area.height * y));
      const label = { text, tip, at: besideTip(text, tip, area) };
      const box = labelBox(label, area);
      const loops = loopsOf(labelPath(label, area));
      const lengths = box.lines.map(({ text: line }) =>
        [...line].reduce((sum, char) => sum + (char > '\u007e' ? 1 : 0.6), 0),
      );
      const rows = box.lines.map(({ baseline }) => baseline);
      result = {
        inside:
          box.x >= area.x - 1 &&
          box.y >= area.y - 1 &&
          box.x + box.width <= area.x + area.width + 1 &&
          box.y + box.height <= area.y + area.height + 1,
        clear: !(
          tip.x > box.x &&
          tip.x < box.x + box.width &&
          tip.y > box.y &&
          tip.y < box.y + box.height
        ),
        reaches: loops.length === 2 && (loops[1] ?? []).some((point) => apart(point, tip) < 0.01),
        spins: [...new Set(loops.map(spin))],
        text: box.lines
          .map(({ text: line }) => line)
          .join('')
          .replaceAll(' ', ''),
        folded: box.lines.length > 1,
        wrapped: Math.max(...lengths) <= 14 && box.width >= Math.max(...lengths) * box.font,
        // 行は上から順に、字の大きさより広い間で、地の中に並ぶ
        rows:
          rows.every(
            (row, i) =>
              (i === 0 ? row - box.font * 0.8 > box.y : row - (rows[i - 1] ?? 0) > box.font) &&
              row < box.y + box.height,
          ) && box.lines.every(({ text: line }) => line !== ''),
        spaced:
          box.lines.some(({ text: line }) => line.includes(' ')) &&
          box.lines.every(({ text: line }) => text.includes(line)),
        room:
          box.width + box.font * 2 <= area.width / 2 + 0.01 ||
          box.height + box.font * 2 <= area.height / 2 + 0.01,
      };
    } catch (error) {
      result = String(error);
    }
    observe('吹き出し', result);
  },
  check: (_, trace, expected) =>
    differs('吹き出し', '指す点を隠さず、字が欠けない', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '上の端を指すと、点を隠す',
      history: { enumerated: '横長・短い・0.5・0' },
      law: '指す点を隠さず、字が欠けない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), clear: false } })),
    },
  ],
});
