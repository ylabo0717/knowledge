import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import {
  dragMark,
  handleAt,
  handlesOf,
  type ImageEdit,
  type Mark,
  markAt,
  type Picture,
  type Point,
  pictureOf,
} from './image-edit';
import { at, clear, image, pointText, red, wide } from './testing/image-edit';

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
  ぼかし: {
    tool: 'blur',
    area: { x: 20, y: 20, width: 60, height: 60 },
    strength: 'normal',
  },
  番号: { tool: 'number', color: 'red', at: at(400, 250) },
  文字: { tool: 'text', color: 'red', at: at(300, 500), text: 'ここ' },
  吹き出し: { tool: 'callout', color: 'red', at: at(150, 540), text: 'ここ', tip: at(40, 490) },
  ペン: { tool: 'pen', line: red, points: [at(600, 520), at(640, 560), at(700, 520)] },
};
/** 下の端にあるので、切り抜くとなくなるもの */
const lost = ['文字', '吹き出し', 'ペン'];
const names = Object.keys(drawings);
const changes: Record<string, (id: number) => ImageEdit> = {
  色: (id) => ({ tool: 'style', id, style: { color: 'blue' } }),
  太さ: (id) => ({ tool: 'style', id, style: { width: 'thick' } }),
  強さ: (id) => ({ tool: 'style', id, style: { strength: 'strong' } }),
};
/** 直したあとに変わるはずの所。線のないものの太さのように、合わない直し方では何も変わらない */
const altered = (name: string, change: string): object => {
  if (name === 'ぼかし') return change === '強さ' ? { strength: 'strong' } : {};
  if (change === '強さ') return {};
  if (name === '番号' || name === '文字' || name === '吹き出し')
    return change === '色' ? { color: 'blue' } : {};
  return { line: change === '色' ? { ...red, color: 'blue' } : { ...red, width: 'thick' } };
};
/** 描いたものを、id の順に並べる */
const drawnIn = ({ shapes, labels }: Picture) => [...shapes, ...labels].sort((a, b) => a.id - b.id);

oracleProperty({
  id: 'photo-mark-change',
  owns: ['lib/image-edit.ts#pictureOf'],
  law: {
    statement:
      '描いてあるものを 1 つ直すと、その選んだ所だけが変わり、ほかのものは変わらない。間に切り抜いて別のものがなくなっても、同じものを直す。',
    authority: 'issue #643（移動・形状・色・太さを変えても、ほかの注釈は変わらない）',
    limits:
      '9 種類を 1 つずつ描いた画像で、1 つの色か太さを直す。間に切り抜くかどうか。場所と形は photo-mark-drag で確かめる。',
  },
  histories: names.flatMap((name) =>
    Object.keys(changes).flatMap((change) => [false, true].map((crop) => ({ name, change, crop }))),
  ),
  label: ({ name, change, crop }) => `${name}・${change}${crop ? '・切り抜いてから' : ''}`,
  model: ({ name, change, crop }) =>
    names.flatMap((other, id) => {
      if (crop && lost.includes(other)) return [];
      const label = other === '番号' ? { text: '1' } : {};
      return [
        {
          ...(drawings[other] as ImageEdit),
          ...label,
          id,
          ...(other === name ? altered(name, change) : {}),
        },
      ];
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

/** 描いたものの、選べる形。製品のコードで作ると、誤りを入れたときに検査を始める前に落ちるので、ここで組み立てる */
const marks = Object.fromEntries(
  names.map((name, id) => [
    name,
    { ...drawings[name], ...(name === '番号' ? { text: '1' } : {}), id },
  ]),
) as Record<string, Mark>;
const markNames = names.filter((name) => name !== 'ぼかし');
/** 引く長さ。端で止まる長さと、形が裏返る長さを入れる */
const pulled = [-900, -130, -3, 0, 40, 260, 900];
const pointsOf = (mark: Mark): Point[] => {
  if ('text' in mark) return [mark.at];
  if (mark.tool === 'arrow') return [mark.from, mark.to, mark.bend ?? mark.from];
  if (mark.tool === 'pen') return [...mark.points];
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
      '全体を引くと、形を保ったまま、引いた分だけ動き、画像の端で止まる。つかんだ所を引くと、そこだけが引いた所へ動き、矢印ではほかの 2 点、枠と丸では向かいの角、吹き出しでは文字が動かない。吹き出しの全体を引くと、文字だけが動き、指す点は動かない。色と太さはどれでも変わらない。',
    authority:
      'issue #643（両端で位置を、曲げ点で曲がり具合を変える。移動・形状を調整できる）と issue #644（文字と指点・配置を後から調整できる）',
    limits:
      '矢印 2 種類・枠・番号・文字・吹き出し・手描きの線を、全体と、つかめる所ごとに、縦横 7 通りずつ引く。丸の角は円に寄せるので photo-drawn で確かめる。4 画素より小さくする引き方と、ほぼまっすぐに戻す引き方は、変えないか、まっすぐにする。',
  },
  histories: markNames.flatMap((name) =>
    [null, 0, 1, 2, 3].flatMap((grip) => {
      const count = { 矢印: 3, 曲がった矢印: 3, 枠: 4, 吹き出し: 1 }[name] ?? 0;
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
      // 吹き出しの字は 24 画素で、2 文字の地は 67.2×38.4 画素
      if (mark.tool === 'callout') {
        const x = Math.round(clamp(mark.at.x + by.x, 33.6, 800 - 33.6));
        return { ...mark, at: at(x, Math.round(clamp(mark.at.y + by.y, 19.2, 600 - 19.2))) };
      }
      if ('text' in mark)
        return { ...mark, at: clear(at(mark.at.x + by.x, mark.at.y + by.y), mark.text, image) };
      const all = pointsOf(mark);
      const [xs, ys] = [all.map((p) => p.x), all.map((p) => p.y)];
      const x = clamp(by.x, -Math.min(...xs), 800 - Math.max(...xs));
      const y = clamp(by.y, -Math.min(...ys), 600 - Math.max(...ys));
      const go = (p: Point) => at(p.x + x, p.y + y);
      if (mark.tool === 'pen') return { ...mark, points: mark.points.map(go) };
      return mark.tool === 'arrow'
        ? { ...mark, from: go(mark.from), to: go(mark.to), bend: mark.bend && go(mark.bend) }
        : { ...mark, area: { ...mark.area, ...go(mark.area) } };
    }
    const reached = (p: Point) => at(clamp(p.x + by.x, 0, 800), clamp(p.y + by.y, 0, 600));
    if (mark.tool === 'callout') return { ...mark, tip: reached(mark.tip) };
    if ('text' in mark || mark.tool === 'pen') return mark;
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
  ['ぼかしの中', at(50, 50), 'ぼかし'],
  ['ぼかしの外 10 画素', at(90, 50), 'ぼかし'],
  ['ぼかしの外 25 画素', at(105, 50), null],
  ['番号', at(400, 250), '番号'],
  ['文字', at(300, 500), '文字'],
  ['何もない所', at(750, 560), null],
  ['吹き出しの文字', at(160, 545), '吹き出し'],
  ['吹き出しの指す点', at(40, 490), null],
  ['手描きの線の曲がった所', at(640, 541), 'ペン'],
  ['手描きの線の端', at(715, 510), 'ペン'],
  ['手描きの線に囲まれた所から 25 画素', at(640, 513), null],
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

/** 枠の中をぼかして、その上に矢印を描く */
const blurred: ImageEdit[] = [
  { tool: 'rect', line: red, area: { x: 100, y: 100, width: 600, height: 400 } },
  { tool: 'blur', area: { x: 300, y: 200, width: 200, height: 100 }, strength: 'normal' },
  { tool: 'arrow', line: red, from: at(350, 250), to: at(450, 250), bend: null },
];
const blurredTaps: [what: string, point: Point, id: number][] = [
  ['枠の中の、ぼかし', at(325, 225), 1],
  ['ぼかしの上の矢印', at(400, 250), 2],
  ['ぼかしの外の、枠の中', at(200, 300), 0],
  ['ぼかしのすぐ外の、枠の中', at(292, 250), 0],
];
/** ぼかしの右の縁のそばに、太い矢印の先を置く。矢じりは線の真ん中より広い */
const besideArrow: ImageEdit[] = [
  { tool: 'blur', area: { x: 300, y: 200, width: 200, height: 100 }, strength: 'normal' },
  {
    tool: 'arrow',
    line: { ...red, width: 'thick' },
    from: at(504, 400),
    to: at(504, 200),
    bend: null,
  },
];
/** 矢印が、ぼかしの右の縁から 20 画素離れている */
const nearArrow: ImageEdit[] = [
  { tool: 'blur', area: { x: 300, y: 200, width: 200, height: 100 }, strength: 'normal' },
  { tool: 'arrow', line: red, from: at(520, 400), to: at(520, 180), bend: null },
];
const sideBySide: ImageEdit[] = [
  { tool: 'arrow', line: red, from: at(500, 400), to: at(500, 180), bend: null },
  { tool: 'arrow', line: red, from: at(520, 400), to: at(520, 180), bend: null },
];
/** ぼかしをすっかり切り落とす。縁までは 10 画素。余白を足しても出てこない */
const gone: ImageEdit[] = [
  { tool: 'blur', area: { x: 20, y: 200, width: 170, height: 100 }, strength: 'normal' },
  { tool: 'crop', area: { x: 200, y: 120, width: 400, height: 360 } },
];
const margined: ImageEdit[] = [...gone, { tool: 'margin', side: 'left', size: 100 }];
/** ぼかした所の中だけを残す */
const covered: ImageEdit[] = [
  { tool: 'blur', area: wide, strength: 'normal' },
  { tool: 'crop', area: { x: 200, y: 120, width: 400, height: 360 } },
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
      '押した所の注釈を選ぶ。番号と文字が先で、次に、線が指の幅の中（太い線は色の付いた所も）でいちばん近い形、次に、囲んだ中にある形かぼかし、最後に、縁が指の幅の中にあるぼかし。切り落として見えない線とぼかしと、何もない所では、何も選ばない。',
    authority: 'issue #643（矢印・枠・円・番号・文字を選べる。ぼかしを壊さない）',
    limits:
      '10 枚の画像の、線の近く・囲んだ中・重なり・切り落とした線とぼかし・何もない所の 44 点。指の幅は 22 画素。',
  },
  histories: [
    ...taps.map(([what, point, name]) => ({
      what,
      point,
      edits: Object.values(drawings),
      id: name === null ? null : names.indexOf(name),
    })),
    ...stackedTaps.map(([what, point, id]) => ({ what, point, edits: stacked, id })),
    ...blurredTaps.map(([what, point, id]) => ({ what, point, edits: blurred, id })),
    { what: '縁をすべて切り落としたぼかし', point: at(400, 300), edits: covered, id: 0 },
    { what: 'ぼかしの縁のそばの、矢じりの端', point: at(495, 225), edits: besideArrow, id: 1 },
    { what: '矢印より縁が近い、ぼかしの外', point: at(508, 280), edits: nearArrow, id: 1 },
    { what: '矢印まで 22 画素の、ぼかしの中', point: at(498, 280), edits: nearArrow, id: 1 },
    { what: '矢印まで 23 画素の、ぼかしの中', point: at(497, 280), edits: nearArrow, id: 0 },
    { what: '並んだ矢印の、先に描いた近いほう', point: at(507, 280), edits: sideBySide, id: 0 },
    { what: 'すっかり切り落としたぼかしのそば', point: at(201, 250), edits: gone, id: null },
    {
      what: '切り落としたぼかしがあった所の、余白',
      point: at(150, 250),
      edits: margined,
      id: null,
    },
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
  ['吹き出し', at(50, 480), 0],
  ['吹き出し', at(150, 540), null],
  ['ペン', at(640, 540), null],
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
      '矢印は両端と真ん中（曲げてあれば曲げた所）、枠と丸は 4 つの角、吹き出しは指す点をつかめる。指の幅の中の、いちばん近い所をつかむ。小さな形では幅を狭めるが、指の幅の 3 分の 1 は残す。番号と文字と手描きの線に、つかむ所はない。',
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
      const handle = handleAt(handlesOf(mark), point, 22);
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
