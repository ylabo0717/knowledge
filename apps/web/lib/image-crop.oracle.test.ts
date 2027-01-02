import { differs, oracleProperty, pass } from '@tanstack/oracles';
import {
  CROP_RATIOS,
  type CropDraft,
  type CropRatio,
  croppedArea,
  drawCrop,
  fitCrop,
  moveCrop,
  noCrop,
  placeCrop,
  ratioOf,
} from './image-crop';
import type { Area, Point } from './image-edit';

const at = (x: number, y: number): Point => ({ x, y });
/** 見えている範囲。横長・縦長・左上が 0 でない正方形 */
const rooms: Record<string, Area> = {
  横長: { x: 0, y: 0, width: 800, height: 600 },
  縦長: { x: 100, y: 40, width: 300, height: 900 },
  正方形: { x: 50, y: 20, width: 400, height: 400 },
};
const inRoom = (area: Area, room: Area) =>
  area.x >= room.x &&
  area.y >= room.y &&
  area.x + area.width <= room.x + room.width &&
  area.y + area.height <= room.y + room.height;
/** 画素に丸めた分だけの違いか */
const keeps = ({ width, height }: Area, ratio: number) =>
  Math.abs(width - height * ratio) <= 0.5 + ratio / 2 + 1e-9;
const guarded = (run: () => unknown) => {
  try {
    return run();
  } catch (error) {
    return String(error);
  }
};

/* ---------- 比 ---------- */

/** 横を縦で割った比。600×400 の画像 */
const expected: Record<CropRatio, number | null> = {
  free: null,
  original: 1.5,
  '1:1': 1,
  '4:3': 4 / 3,
  '3:2': 1.5,
  '16:9': 16 / 9,
  '3:4': 0.75,
  '2:3': 2 / 3,
  '9:16': 0.5625,
  custom: 1.25,
};
const numbers: [width: string, height: string, ratio: number | null][] = [
  ['5', '4', 1.25],
  ['1.91', '1', 1.91],
  ['', '4', null],
  ['5', '', null],
  ['0', '4', null],
  ['5', '0', null],
  ['-5', '4', null],
  ['-5', '-4', null],
  ['e', '4', null],
  ['1e-200', '1e200', null],
  ['1e308', '1e-1', null],
];

oracleProperty({
  id: 'photo-crop-ratio',
  owns: ['lib/image-crop.ts#ratioOf'],
  law: {
    statement:
      '選んだ名前のとおりの比になる。「元の画像と同じ」は、切り抜く前の画像の比。数で決めるときは、どちらも 0 より大きく、割って 0 や無限大にならない数のときだけ比になり、そうでなければ比を決めない。',
    authority: 'issue #647（1:1・4:3・16:9 などのプリセットと任意の比率を選べる）',
    limits: '10 種類の比と、数で決めるときの 11 通りの入れ方。',
  },
  histories: [
    ...CROP_RATIOS.map((ratio) => ({ ratio, width: '5', height: '4', value: expected[ratio] })),
    ...numbers.map(([width, height, value]) => ({
      ratio: 'custom' as CropRatio,
      width,
      height,
      value,
    })),
  ],
  label: ({ ratio, width, height }) => `${ratio}・${width}・${height}`,
  model: ({ value }) => value,
  driver: ({ ratio, width, height }, observe) =>
    observe(
      '比',
      guarded(() => {
        const draft: CropDraft = { ratio, custom: { width, height }, area: null, drawn: null };
        return ratioOf(draft, { width: 600, height: 400 });
      }),
    ),
  check: (_, trace, want) => {
    const seen = trace[0]?.value;
    const same =
      typeof seen === 'number' && want !== null ? Math.abs(seen - want) < 1e-9 : seen === want;
    return same ? pass : (differs('比', '選んだとおりの比', seen, want) ?? pass);
  },
  calibrations: [
    {
      name: '横と縦が逆になる',
      history: { enumerated: '16:9・5・4' },
      law: '選んだとおりの比',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: 9 / 16 })),
    },
  ],
});

/* ---------- 比を選ぶ ---------- */

const ratios = [1, 4 / 3, 16 / 9, 9 / 16, 1.91, 40];
/** いまの範囲。見えている範囲に対する割合 */
const held: Record<string, [x: number, y: number, width: number, height: number] | null> = {
  なし: null,
  真ん中の小さな範囲: [0.4, 0.4, 0.2, 0.2],
  右下の角: [0.7, 0.8, 0.3, 0.2],
  左端の細い範囲: [0, 0.1, 0.1, 0.8],
};
const part = (room: Area, [x, y, width, height]: [number, number, number, number]): Area => ({
  x: room.x + Math.round(room.width * x),
  y: room.y + Math.round(room.height * y),
  width: Math.round(room.width * width),
  height: Math.round(room.height * height),
});
const center = ({ x, y, width, height }: Area) => at(x + width / 2, y + height / 2);

oracleProperty({
  id: 'photo-crop-fit',
  owns: ['lib/image-crop.ts#fitCrop'],
  law: {
    statement:
      '選んだ比の範囲が、見えている範囲の中にできる。囲んでいなければ、中に入るいちばん大きな範囲になる。囲んであれば、広さを保ち、入りきらないときだけ小さくし、中心も保てるときは保つ。',
    authority: 'issue #647（比率を保ったまま範囲の位置と大きさを調整できる）',
    limits: '3 種類の画像と、6 つの比と、いまの範囲 4 通り。違いは画素に丸めた分まで許す。',
  },
  histories: Object.keys(rooms).flatMap((room) =>
    ratios.flatMap((ratio) => Object.keys(held).map((now) => ({ room, ratio, now }))),
  ),
  label: ({ room, ratio, now }) => `${room}・${ratio.toFixed(2)}・${now}`,
  model: () => ({ inside: true, ratio: true, size: true, place: true }),
  driver: ({ room: name, ratio, now }, observe) =>
    observe(
      '範囲',
      guarded(() => {
        const room = rooms[name] as Area;
        const share = held[now];
        const before = share ? part(room, share) : null;
        const area = fitCrop(before, ratio, room);
        // 入る中でいちばん大きな範囲は、縦か横が見えている範囲いっぱいになる
        const full = area.width === room.width || area.height === room.height;
        const spread = before ? Math.sqrt(before.width * before.height) : Infinity;
        const same = Math.abs(Math.sqrt(area.width * area.height) - spread) <= 1;
        const [a, b] = [center(before ?? room), center(area)];
        /** 中心の差。中心のまま置くと端からはみ出す向きは、その端に接していれば 0 とみなす */
        const off = (wanted: number, got: number, length: number, start: number, end: number) =>
          (wanted - length / 2 < start && got - length / 2 === start) ||
          (wanted + length / 2 > end && got + length / 2 === end)
            ? 0
            : Math.abs(wanted - got);
        return {
          inside: inRoom(area, room),
          ratio: keeps(area, ratio),
          size: same || (full && Math.sqrt(area.width * area.height) < spread),
          place:
            off(a.x, b.x, area.width, room.x, room.x + room.width) <= 1 &&
            off(a.y, b.y, area.height, room.y, room.y + room.height) <= 1,
        };
      }),
    ),
  check: (_, trace, want) => differs('範囲', '選んだ比で中に収まる', trace[0]?.value, want) ?? pass,
  calibrations: [
    {
      name: '見えている範囲からはみ出す',
      history: { enumerated: '横長・1.78・右下の角' },
      law: '選んだ比で中に収まる',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), inside: false } })),
    },
    {
      name: '中心を保たずに左上へ寄せる',
      history: { enumerated: '横長・1.00・真ん中の小さな範囲' },
      law: '選んだ比で中に収まる',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { ...(o.value as object), place: false } })),
    },
  ],
});

/* ---------- 引いて囲む・角を引く ---------- */

/** 引き始めと、引いた先。400×300 の見えている範囲 (100, 50) から (500, 350) の中と外。area は、比を決めないときと 2:1 のとき */
const room: Area = { x: 100, y: 50, width: 400, height: 300 };
type Box = [x: number, y: number, width: number, height: number] | null;
const pulls: [what: string, from: Point, to: Point, free: Box, wide: Box][] = [
  ['右下へ', at(150, 100), at(250, 150), [150, 100, 100, 50], [150, 100, 100, 50]],
  ['右下へ、横に長く', at(150, 100), at(290, 150), [150, 100, 140, 50], [150, 100, 140, 70]],
  ['右下へ、縦に長く', at(150, 100), at(170, 160), [150, 100, 20, 60], [150, 100, 120, 60]],
  ['左上へ', at(300, 300), at(200, 290), [200, 290, 100, 10], [200, 250, 100, 50]],
  ['右上へ', at(300, 300), at(360, 200), [300, 200, 60, 100], [300, 200, 200, 100]],
  ['左下へ', at(300, 100), at(200, 130), [200, 100, 100, 30], [200, 100, 100, 50]],
  ['右の端まで', at(440, 100), at(500, 300), [440, 100, 60, 200], [440, 100, 60, 30]],
  ['下の端まで', at(150, 320), at(450, 350), [150, 320, 300, 30], [150, 320, 60, 30]],
  ['左の端まで', at(140, 300), at(110, 100), [110, 100, 30, 200], [100, 280, 40, 20]],
  ['上の端まで', at(400, 80), at(200, 60), [200, 60, 200, 20], [340, 50, 60, 30]],
  ['右下の外へ', at(400, 300), at(900, 900), [400, 300, 100, 50], [400, 300, 100, 50]],
  ['左上の外へ', at(200, 100), at(0, 0), [100, 50, 100, 50], [100, 50, 100, 50]],
  ['まっすぐ横へ', at(150, 100), at(250, 100), null, [150, 100, 100, 50]],
  ['右の端に沿ってまっすぐ下へ', at(500, 100), at(500, 200), null, [300, 100, 200, 100]],
  ['下の端に沿ってまっすぐ右へ', at(150, 350), at(250, 350), null, [150, 300, 100, 50]],
  ['左の端に沿ってまっすぐ下へ', at(100, 100), at(100, 200), null, [100, 100, 200, 100]],
  ['ちょうど 4 画素', at(150, 100), at(158, 104), [150, 100, 8, 4], [150, 100, 8, 4]],
  ['4 画素に足りない', at(150, 100), at(156, 103), null, null],
  ['押しただけ', at(150, 100), at(150, 100), null, null],
];
const box = (sides: Box): Area | null => {
  if (sides === null) return null;
  const [x, y, width, height] = sides;
  return { x, y, width, height };
};

oracleProperty({
  id: 'photo-crop-draw',
  owns: ['lib/image-crop.ts#drawCrop'],
  law: {
    statement:
      '引き始めの点を角にして、引いた先までを囲む。比を決めてあれば、まっすぐ引いても空いている側へ広げ、引いた長さをどちらも含むまで広げて比を保ち、見えている範囲の端で止める。4 画素より小さければ、押しただけとみなす。',
    authority: 'issue #647（比率を保ったまま範囲の大きさを調整できる）',
    limits: '4 つの向き・端・外・小さな引き方の 19 通りと、比なし・2:1。',
  },
  histories: pulls.flatMap(([what, from, to, free, wide]) => [
    { what: `${what}・比なし`, from, to, ratio: null, area: box(free) },
    { what: `${what}・2:1`, from, to, ratio: 2, area: box(wide) },
  ]),
  label: ({ what }) => what,
  model: ({ area }) => area,
  driver: ({ from, to, ratio }, observe) =>
    observe(
      '範囲',
      guarded(() => drawCrop(from, to, ratio, room, 4)),
    ),
  check: (_, trace, want) => differs('範囲', '引いたとおりに囲む', trace[0]?.value, want) ?? pass,
  calibrations: [
    {
      name: '比を保たない',
      history: { enumerated: '右下へ、横に長く・2:1' },
      law: '引いたとおりに囲む',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: { x: 150, y: 100, width: 140, height: 50 } })),
    },
  ],
});

/* ---------- 範囲を動かす・切り抜くもの ---------- */

const area: Area = { x: 200, y: 150, width: 100, height: 80 };
const pushes: [by: Point, to: Point][] = [
  [at(10, -20), at(210, 130)],
  [at(0, 0), at(200, 150)],
  [at(-100, -100), at(100, 50)],
  [at(-150, 30), at(100, 180)],
  [at(200, 120), at(400, 270)],
  [at(900, 900), at(400, 270)],
  [at(30, -900), at(230, 50)],
];

oracleProperty({
  id: 'photo-crop-move',
  owns: ['lib/image-crop.ts#moveCrop'],
  law: {
    statement: '大きさを変えずに引いた分だけ動き、見えている範囲の端で止まる。',
    authority: 'issue #647（範囲の位置を調整できる）',
    limits: '中・4 つの端・外への 7 通り。',
  },
  histories: pushes.map(([by, to]) => ({ by, to })),
  label: ({ by }) => `${by.x},${by.y}`,
  model: ({ to }) => ({ ...area, ...to }),
  driver: ({ by }, observe) =>
    observe(
      '範囲',
      guarded(() => moveCrop(area, by, room)),
    ),
  check: (_, trace, want) => differs('範囲', '大きさを変えずに動く', trace[0]?.value, want) ?? pass,
  calibrations: [
    {
      name: '端を越える',
      history: { enumerated: '-150,30' },
      law: '大きさを変えずに動く',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { ...area, x: 50, y: 180 } })),
    },
  ],
});

/** 手で囲んだ範囲と、比に合わせたあとの範囲。どちらも中心は (250, 190) */
const byHand: Area = { x: 150, y: 150, width: 200, height: 80 };
const fitted: Area = { x: 200, y: 140, width: 100, height: 100 };
const shifted = (one: Area, x: number, y: number): Area => ({ ...one, x: one.x + x, y: one.y + y });
const places: [what: string, before: [Area | null, Area | null], to: Area, drawn: Area | null][] = [
  ['はじめて囲む', [null, null], fitted, fitted],
  ['押しただけ', [fitted, byHand], fitted, byHand],
  ['横へ動かす', [fitted, byHand], shifted(fitted, 30, 0), shifted(byHand, 30, 0)],
  ['斜めに動かす', [fitted, byHand], shifted(fitted, -20, 15), shifted(byHand, -20, 15)],
  ['縦だけ大きくする', [fitted, byHand], { ...fitted, height: 120 }, { ...fitted, height: 120 }],
  ['横だけ大きくする', [fitted, byHand], { ...fitted, width: 120 }, { ...fitted, width: 120 }],
  ['比でできた範囲を押しただけ', [fitted, null], fitted, null],
  ['比でできた範囲を動かす', [fitted, null], shifted(fitted, 30, 0), shifted(fitted, 30, 0)],
];

oracleProperty({
  id: 'photo-crop-place',
  owns: ['lib/image-crop.ts#placeCrop'],
  law: {
    statement:
      '囲み直すか角を引くと、その範囲が、比を選び直すときのもとになる。動かしただけなら、手で囲んだ範囲も同じだけ動き、広さは変わらない。押しただけでは何も変わらない。',
    authority: 'issue #647（比率を保ったまま範囲の位置と大きさを調整できる）',
    limits: '囲む・押す・動かす・片方の長さだけ変える・比でできた範囲の 8 通り。',
  },
  histories: places.map(([what, before, to, drawn]) => ({ what, before, to, drawn })),
  label: ({ what }) => what,
  model: ({ to, drawn }) => ({ area: to, drawn }),
  driver: ({ before: [area, drawn], to }, observe) =>
    observe(
      '下書き',
      guarded(() => {
        const next = placeCrop({ ...noCrop, area, drawn }, to);
        return { area: next.area, drawn: next.drawn };
      }),
    ),
  check: (_, trace, want) =>
    differs('下書き', '手で囲んだ範囲を失わない', trace[0]?.value, want) ?? pass,
  calibrations: [
    {
      name: '押しただけで、比に合わせた範囲に替わる',
      history: { enumerated: '押しただけ' },
      law: '手で囲んだ範囲を失わない',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: { area: fitted, drawn: fitted } })),
    },
  ],
});

const drafts: [what: string, area: Area | null, cut: boolean][] = [
  ['囲んでいない', null, false],
  ['全体', room, false],
  ['横だけ狭い', { ...room, width: 399 }, true],
  ['縦だけ狭い', { ...room, y: 51, height: 299 }, true],
  ['どちらも狭い', area, true],
];

oracleProperty({
  id: 'photo-crop-changes',
  owns: ['lib/image-crop.ts#croppedArea'],
  law: {
    statement: '囲んだ範囲が見えている全体より狭いときだけ、切り抜く。',
    authority: 'issue #647（切り抜きを元に戻せる。何も変わらない切り抜きを 1 回に数えない）',
    limits: '囲んでいない・全体・横だけ・縦だけ・両方の 5 通り。',
  },
  histories: drafts.map(([what, held, cut]) => ({ what, held, cut })),
  label: ({ what }) => what,
  model: ({ held, cut }) => (cut ? held : null),
  driver: ({ held }, observe) =>
    observe(
      '切り抜くもの',
      guarded(() => croppedArea(held, room)),
    ),
  check: (_, trace, want) =>
    differs('切り抜くもの', '狭くなるときだけ切り抜く', trace[0]?.value, want) ?? pass,
  calibrations: [
    {
      name: '全体のままでも切り抜く',
      history: { enumerated: '全体' },
      law: '狭くなるときだけ切り抜く',
      corrupt: (trace) => trace.map((o) => ({ ...o, value: room })),
    },
  ],
});
