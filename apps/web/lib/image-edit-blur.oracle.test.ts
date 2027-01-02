import { differs, oracleProperty, pass, violation } from '@tanstack/oracles';
import { blurBlocks, type Point } from './image-edit';
import { at, pointText } from './testing/image-edit';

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

/** 強さごとの、下限にかける倍率 */
const strengths = { normal: 1, strong: 2, strongest: 4 };

oracleProperty({
  id: 'photo-blur-blocks',
  owns: ['lib/image-edit.ts#blurBlocks'],
  law: {
    statement:
      'ぼかす範囲を、隙間も重なりもなく、左上から行ごとに、同じ大きさ（画素に丸める 1 画素の差まで）の区切りに分ける。分けたときの区切りは、24 画素・画像の短い辺の 25 分の 1・範囲の短い辺の 4 分の 1 のどれよりも（強いぼかしでは 2 倍、最も強いぼかしでは 4 倍より）小さくしない。その 2 倍あまりより粗いままにもしない。',
    authority: '隠した文字を読み戻せないようにする、画像の編集を始めたときからの区切りの決まり',
    limits:
      '3 種類の画像で、下限とその 2 倍の前後を含む 11 種類ずつの縦横と、2 つの位置と、3 つの強さ。',
  },
  histories: photos.flatMap((photo) =>
    sides.flatMap((width) =>
      sides.flatMap((height) =>
        [at(0, 0), at(7, 14)].flatMap((start) =>
          Object.entries(strengths).map(([strength, times]) => ({
            photo,
            area: { ...start, width, height },
            strength: strength as keyof typeof strengths,
            times,
          })),
        ),
      ),
    ),
  ),
  label: ({ photo, area, strength }) =>
    `${photo.width}×${photo.height}・${pointText(area)}・${area.width}×${area.height}・${strength}`,
  model: ({ photo, area, times }) =>
    times * Math.max(photo.smallest, Math.min(area.width, area.height) / 4),
  driver: ({ photo, area, strength }, observe) => {
    let result: unknown;
    try {
      result = measured(blurBlocks(photo, area, strength));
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
      history: { enumerated: '1280×800・0,0・66×130・normal' },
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
      history: { enumerated: '1280×800・0,0・66×66・normal' },
      law: '範囲をちょうど覆う',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: measured(tiled(at(0, 0), [32, 32], [33, 33])) })),
    },
    {
      name: '端に細い余りを残す',
      history: { enumerated: '1280×800・0,0・66×66・normal' },
      law: '同じ大きさに分ける',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: measured(tiled(at(0, 0), [32, 32, 2], [33, 33])) })),
    },
    {
      name: '文字が読める細かさに分ける',
      history: { enumerated: '1280×800・0,0・66×66・normal' },
      law: '下限より小さくしない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: measured(tiled(at(0, 0), [22, 22, 22], [33, 33])) })),
    },
    {
      name: '広い範囲を分けない',
      history: { enumerated: '1280×800・0,0・333×66・normal' },
      law: '粗いままにしない',
      corrupt: (trace) =>
        trace.map((o) => ({ ...o, value: measured(tiled(at(0, 0), [333], [33, 33])) })),
    },
  ],
});
