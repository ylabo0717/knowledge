import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { type Drag, drawnEdit, type LineStyle } from './image-edit';
import { at } from './testing/image-edit';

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
