import { differs, oracleProperty, pass } from '@tanstack/oracles';
import { nextPhotoLocation, originalPhotoLocations } from './body-images';
import { inspectionCenter, type Picture } from './image-edit';

const original = '/files/01998fd4-4093-754e-8ac6-d08bd1541ac9/';
const other = '/files/01998fd4-4093-754e-8ac6-d08bd1541ace/';
const uses = [
  { text: `![再掲](${original}a.png)`, start: 6, source: 1 },
  { text: `[別紙](${original.toUpperCase()}b.jpg)`, start: 5, source: 1 },
  { text: `\`${other}a.png\``, start: 1, source: 2 },
  { text: 'なし', start: 0, source: 3 },
];
const histories = [];
for (const first of uses) {
  for (const second of uses) {
    for (const count of [0, 1, 2]) {
      const doc = `📝${first.text} と ${second.text}`;
      const expected: number[] = [];
      if (first.source <= count) expected.push(2 + first.start);
      if (second.source <= count) expected.push(2 + first.text.length + 3 + second.start);
      histories.push({ doc, count, expected });
    }
  }
}
oracleProperty({
  id: 'photo-originals',
  owns: ['lib/body-images.ts#originalPhotoLocations', 'lib/body-images.ts#nextPhotoLocation'],
  law: {
    statement: '同じ添付IDを指すパスだけ数え、現在の位置の次へ、末尾からは先頭へ戻る。',
    authority: 'GitHub #341 N02 と attachmentIdsIn',
    limits: '2か所、画像・リンク・コード・記載なし。編集元は0〜2枚。',
  },
  histories,
  label: ({ doc, count }) => `${doc}・${count}`,
  model: ({ expected }) => ({ positions: expected, steps: [...expected, expected[0] ?? null] }),
  driver: ({ doc, count, expected }, observe) => {
    let result: unknown;
    try {
      const originals = [`${original}a.png`, `${other}b.png`].slice(0, count);
      const positions = originalPhotoLocations(doc, originals);
      const steps = [0, ...expected].map((caret) => nextPhotoLocation(positions, caret));
      result = { positions, steps };
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('残る場所', result);
  },
  check: (_, trace, expected) =>
    differs('残る場所', '元画像への移動', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '2か所目を取り落とす',
      history: { enumerated: `📝![再掲](${original}a.png) と ![再掲](${original}a.png)・2` },
      law: '元画像への移動',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { positions: [], steps: [null] } })),
    },
  ],
});

const visible = { x: 12, y: 20, width: 80, height: 60 };
const masks = [
  { x: 0, y: 0, w: 2, h: 4, point: null },
  { x: 8, y: 24, w: 20, h: 10, point: { x: 8, y: 9 } },
  { x: 70, y: 76, w: 30, h: 26, point: { x: 69, y: 58 } },
  { x: 20, y: 32, w: 10, h: 10, point: { x: 13, y: 17 } },
  { x: 92, y: 30, w: 10, h: 15, point: null },
  { x: 20, y: 80, w: 20, h: 10, point: null },
];
oracleProperty({
  id: 'photo-inspection',
  owns: ['lib/image-edit.ts#inspectionCenter'],
  law: {
    statement:
      '原寸表示は切り抜きの内側に最後にぼかした範囲のうち残る部分の中心へ移動する。なければ画像の中央。',
    authority: 'GitHub #341 N03',
    limits: '切り抜きの内・外・境界と一部が残る場合を組み合わせ、最後に枠を付ける。',
  },
  histories: masks.flatMap((first) => masks.map((second) => ({ first, second }))),
  label: ({ first, second }) => `${first.x},${first.y}/${second.x},${second.y}`,
  model: ({ first, second }) => second.point ?? first.point ?? { x: 40, y: 30 },
  driver: ({ first, second }, observe) => {
    const shapes: Picture['shapes'][number][] = [first, second].map(({ x, y, w, h }, id) => ({
      id,
      tool: 'blur',
      strength: 'normal',
      area: { x, y, width: w, height: h },
    }));
    shapes.push({ id: 2, tool: 'rect', line: { color: 'red', width: 'medium' }, area: visible });
    let result: unknown;
    try {
      result = inspectionCenter({ visible, shapes });
    } catch (error) {
      result = { 例外: String(error) };
    }
    observe('原寸', result);
  },
  check: (_, trace, expected) => differs('原寸', '原寸の中心', trace[0]?.value, expected) ?? pass,
  calibrations: [
    {
      name: '切り抜く前の中心に移る',
      history: { enumerated: '0,0/8,24' },
      law: '原寸の中心',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { x: 18, y: 29 } })),
    },
  ],
});
