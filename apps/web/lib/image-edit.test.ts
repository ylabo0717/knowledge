import { describe, expect, it } from 'vitest';
import {
  addEdit,
  averageColor,
  blurBlocks,
  dragMark,
  drawnEdit,
  handlesOf,
  type ImageEdit,
  type LineStyle,
  labelBox,
  linePath,
  noEdits,
  type Point,
  pictureOf,
  redoEdit,
  toImagePoint,
  undoEdit,
  viewOf,
} from './image-edit';

const area = (x: number, y: number, width: number, height: number) => ({ x, y, width, height });
/** 線の幅が 5 画素になる範囲 */
const view = (...at: Parameters<typeof area>) => ({ ...area(...at), stroke: 5 });
const crop = (...rect: Parameters<typeof area>) => ({
  tool: 'crop' as const,
  area: area(...rect),
});
const line: LineStyle = { color: 'red', width: 'medium' };
const blur = { tool: 'blur' as const, area: area(0, 0, 50, 50), strength: 'normal' as const };

describe('編集の並び', () => {
  it('元に戻すと最後の編集が外れ、やり直すと戻る', () => {
    const two = addEdit(addEdit(noEdits, blur), crop(0, 0, 10, 10));
    expect(undoEdit(two).edits).toEqual([blur]);
    expect(redoEdit(undoEdit(two))).toEqual(two);
  });

  it('元に戻したあとに編集を足すと、戻した編集はやり直せない', () => {
    const next = addEdit(undoEdit(addEdit(noEdits, blur)), crop(0, 0, 10, 10));
    expect(redoEdit(next)).toEqual(next);
    expect(next.edits).toEqual([crop(0, 0, 10, 10)]);
  });

  it('戻すものもやり直すものもなければ、変わらない', () => {
    expect(undoEdit(noEdits)).toEqual(noEdits);
    expect(redoEdit(noEdits)).toEqual(noEdits);
  });
});

describe('visibleArea（切り抜いて残る範囲）', () => {
  const size = { width: 100, height: 80 };

  it('切り抜きがなければ、画像の全体', () => {
    expect(pictureOf(size, [blur]).visible).toMatchObject(area(0, 0, 100, 80));
  });

  it('切り抜きを重ねると、すべてに入る範囲だけが残る', () => {
    expect(
      pictureOf(size, [crop(10, 10, 60, 60), blur, crop(40, 0, 60, 30)]).visible,
    ).toMatchObject(area(40, 10, 30, 20));
  });
});

describe('toImagePoint（画面の座標から画像の座標へ）', () => {
  // 画像の (100, 50) から 400×200 を、画面の (20, 30) に半分の大きさで見せている
  const box = { left: 20, top: 30, width: 200, height: 100 };
  const visible = view(100, 50, 400, 200);

  it('見せている倍率と切り抜きのずれを戻し、画素の位置に丸める', () => {
    expect(toImagePoint({ clientX: 70.2, clientY: 40 }, box, visible)).toEqual({ x: 200, y: 70 });
  });

  it('画像の外の位置は、見えている範囲の端に寄せる', () => {
    expect(toImagePoint({ clientX: -50, clientY: 999 }, box, visible)).toEqual({ x: 100, y: 250 });
  });
});

describe('drawnEdit（引いた線から作る編集）', () => {
  it('どの向きに引いても、囲んだ範囲になる', () => {
    expect(
      drawnEdit(
        { tool: 'blur', strength: 'strong', from: { x: 60, y: 10 }, to: { x: 20, y: 40 } },
        4,
      ),
    ).toEqual({
      tool: 'blur',
      area: area(20, 10, 40, 30),
      strength: 'strong',
    });
  });

  it('矢印は、引き始めから引き終わりへ向き、選んだ色と太さを持つ', () => {
    const line: LineStyle = { color: 'blue', width: 'thick' };
    const drag = { tool: 'arrow' as const, line, from: { x: 60, y: 10 }, to: { x: 20, y: 10 } };
    expect(drawnEdit(drag, 4)).toEqual({
      tool: 'arrow',
      line,
      from: { x: 60, y: 10 },
      to: { x: 20, y: 10 },
      bend: null,
    });
  });

  const ellipse = (to: { x: number; y: number }) =>
    drawnEdit({ tool: 'ellipse', line, from: { x: 200, y: 200 }, to }, 4);

  it('丸は、縦と横の長さが違えば、囲んだ範囲いっぱいの楕円になる', () => {
    expect(ellipse({ x: 300, y: 240 })).toEqual({
      tool: 'ellipse',
      line,
      area: area(200, 200, 100, 40),
    });
  });

  it('丸は、縦と横がほぼ同じ長さなら円になり、引き始めの角に付いて、囲んだ範囲の外に出ない', () => {
    const circle = (x: number, y: number) => ({ tool: 'ellipse', line, area: area(x, y, 90, 90) });
    expect(ellipse({ x: 300, y: 290 })).toEqual(circle(200, 200));
    expect(ellipse({ x: 110, y: 100 })).toEqual(circle(110, 110));
  });

  it('押しただけの小さなずれでは、何も作らない', () => {
    const from = { x: 10, y: 10 };
    expect(
      drawnEdit({ tool: 'blur', strength: 'strong', from, to: { x: 40, y: 13 } }, 4),
    ).toBeNull();
    expect(drawnEdit({ tool: 'rect', line, from, to: from }, 4)).toBeNull();
    expect(drawnEdit({ tool: 'arrow', line, from, to: { x: 12, y: 12 } }, 4)).toBeNull();
  });
});

describe('ぼかし', () => {
  const screen = { width: 1280, height: 800 };

  it('範囲を、隙間も重なりもはみ出しもなく分ける', () => {
    const target = area(7, 11, 333, 95);
    const covered = new Set<string>();
    let count = 0;
    for (const { x, y, width, height } of blurBlocks(screen, target, 'normal').blocks) {
      for (let px = x; px < x + width; px++) {
        for (let py = y; py < y + height; py++) {
          covered.add(`${px},${py}`);
          count++;
        }
      }
    }
    expect(count).toBe(333 * 95);
    expect(covered.size).toBe(count);
    expect(covered.has('7,11')).toBe(true);
    expect(covered.has('339,105')).toBe(true);
  });

  const smallest = (size: typeof screen, target: ReturnType<typeof area>) =>
    Math.min(
      ...blurBlocks(size, target, 'normal').blocks.flatMap(({ width, height }) => [width, height]),
    );

  it('1 つの区切りは、画面の写真のふつうの文字（高さが短い辺の 50 分の 1 ほど）の 2 倍より小さくしない', () => {
    expect(smallest(screen, area(0, 0, 640, 100))).toBeGreaterThanOrEqual(32);
    // 高解像度の画面の写真は文字の画素も増えるので、区切りも大きくする
    expect(smallest({ width: 2560, height: 1600 }, area(0, 0, 1280, 200))).toBeGreaterThanOrEqual(
      64,
    );
  });

  it('小さな画像でも、読める細かさにしない', () => {
    expect(smallest({ width: 300, height: 60 }, area(0, 0, 200, 50))).toBeGreaterThanOrEqual(24);
  });

  it('大きな文字を囲んでも、短い辺を 4 つより細かく分けない', () => {
    expect(blurBlocks(screen, area(0, 0, 900, 400), 'normal').rows).toBeLessThanOrEqual(4);
  });

  it('強くするほど粗く分け、最も強くすると、短い辺はいつも分けない', () => {
    const counts = (['normal', 'strong', 'strongest'] as const).map((strength) => {
      const { columns, rows } = blurBlocks(screen, area(0, 0, 900, 400), strength);
      return [columns, rows];
    });
    expect(counts).toEqual([
      [8, 3],
      [4, 1],
      [2, 1],
    ]);
  });

  it('区切りより小さな範囲は、1 色にする', () => {
    expect(blurBlocks(screen, area(5, 6, 20, 9), 'normal').blocks).toEqual([area(5, 6, 20, 9)]);
  });

  it('区切りは、上の行から左から順に並べる', () => {
    expect(blurBlocks({ width: 400, height: 300 }, area(10, 20, 75, 50), 'normal')).toEqual({
      columns: 3,
      rows: 2,
      blocks: [
        area(10, 20, 25, 25),
        area(35, 20, 25, 25),
        area(60, 20, 25, 25),
        area(10, 45, 25, 25),
        area(35, 45, 25, 25),
        area(60, 45, 25, 25),
      ],
    });
  });

  it('区切りの色は、画素の平均にする', () => {
    const pixels = Uint8ClampedArray.of(0, 0, 0, 255, 100, 200, 40, 255);
    expect(averageColor(pixels)).toEqual({ red: 50, green: 100, blue: 20, alpha: 1 });
  });

  it('透けた画素の色は、透けた分だけ軽く数える', () => {
    const pixels = Uint8ClampedArray.of(200, 0, 0, 255, 0, 200, 0, 0);
    expect(averageColor(pixels)).toEqual({ red: 200, green: 0, blue: 0, alpha: 0.5 });
    expect(averageColor(Uint8ClampedArray.of(9, 9, 9, 0))).toEqual({
      red: 0,
      green: 0,
      blue: 0,
      alpha: 0,
    });
  });
});

describe('線', () => {
  /** 短い辺が 800 画素の画面の写真。線の太さは 5 画素になる */
  const screen = view(0, 0, 1280, 800);

  /** パスに出てくる点 */
  const points = (path: string) =>
    [...path.matchAll(/(-?[\d.]+) (-?[\d.]+)/g)].map(([, x, y]) => ({
      x: Number(x),
      y: Number(y),
    }));

  it.each([
    [area(0, 0, 1280, 800), 3, 5, 10],
    [area(0, 0, 2560, 1600), 5, 10, 20],
    // 縦に長いページの写真でも、太くしすぎない
    [area(0, 0, 1280, 10_000), 4, 8, 16],
    [area(0, 0, 200, 100), 2, 3, 6],
  ])(
    '太さは、残る範囲（%o）の短い辺に合わせて 3 段から選べ、細くなりすぎない',
    (visible, thin, medium, thick) => {
      for (const [width, expected] of Object.entries({ thin, medium, thick })) {
        const style = { color: 'red', width } as LineStyle;
        const path = linePath(
          { tool: 'rect', line: style, area: area(0, 0, 100, 60) },
          viewOf(visible),
        );
        const edges = new Set(points(path).map(({ x }) => x));
        expect(edges).toEqual(new Set([0, 100, expected, 100 - expected]));
      }
    },
  );

  it('矢印の先は、引き終わりに届いて越えない', () => {
    const arrow = {
      tool: 'arrow' as const,
      line,
      from: { x: 10, y: 50 },
      to: { x: 110, y: 50 },
      bend: null,
    };
    const drawn = points(linePath(arrow, screen));
    expect(Math.max(...drawn.map(({ x }) => x))).toBe(110);
    expect(Math.min(...drawn.map(({ x }) => x))).toBe(10);
    expect(drawn).toContainEqual({ x: 110, y: 50 });
  });

  it('短い矢印でも、引き始めより後ろに出ない', () => {
    const arrow = {
      tool: 'arrow' as const,
      line,
      from: { x: 10, y: 50 },
      to: { x: 18, y: 50 },
      bend: null,
    };
    const drawn = points(linePath(arrow, screen));
    expect(Math.min(...drawn.map(({ x }) => x))).toBe(10);
  });

  it('曲げた矢印は、両端の位置を変えずに bend を通り、先は曲がった向きに付く', () => {
    const arrow = {
      tool: 'arrow' as const,
      line,
      from: { x: 100, y: 300 },
      to: { x: 500, y: 300 },
      bend: { x: 300, y: 100 },
    };
    const drawn = points(linePath(arrow, screen));
    expect(drawn).toContainEqual({ x: 500, y: 300 });
    const near = (x: number, y: number) =>
      Math.min(...drawn.map((point) => Math.hypot(point.x - x, point.y - y)));
    // 太さ 5 の線の縁が、始点と bend をはさむ
    expect(near(100, 300)).toBeCloseTo(2.5, 1);
    expect(near(300, 100)).toBeCloseTo(2.5, 1);
    // 右下へ下りてくるので、先の三角の 2 つの角は、どちらも先より左上にある
    const tip = drawn.findIndex(({ x, y }) => x === 500 && y === 300);
    for (const corner of [drawn[tip - 1], drawn[tip + 1]])
      expect([corner && corner.x < 500, corner && corner.y < 300]).toEqual([true, true]);
  });

  it('端より先へ曲げて折り返しても、壊れた数を出さない', () => {
    const from = { x: 100, y: 100 };
    for (const bend of [{ x: 400, y: 100 }, from, { x: 200, y: 100 }]) {
      const arrow = { tool: 'arrow' as const, line, from, to: { x: 200, y: 100 }, bend };
      expect(linePath(arrow, screen)).not.toMatch(/NaN|Infinity/);
    }
  });

  it('枠は、囲んだ範囲の内側に描く', () => {
    const drawn = points(linePath({ tool: 'rect', line, area: area(10, 20, 100, 60) }, screen));
    expect(new Set(drawn.map(({ x }) => x))).toEqual(new Set([10, 110, 15, 105]));
    expect(new Set(drawn.map(({ y }) => y))).toEqual(new Set([20, 80, 25, 75]));
  });

  /** 丸のパスの、外と内の楕円の、左の端・中心の高さ・横と縦の半径 */
  const rings = (width: number, height: number) =>
    [
      ...linePath({ tool: 'ellipse', line, area: area(10, 20, width, height) }, screen).matchAll(
        /M([\d.]+) ([\d.]+)A([\d.]+) ([\d.]+)/g,
      ),
    ].map(([, ...numbers]) => numbers.map(Number));

  it('丸は、囲んだ範囲の内側に描く', () => {
    expect(rings(100, 60)).toEqual([
      [10, 50, 50, 30],
      [15, 50, 45, 25],
    ]);
  });

  it('線より細い範囲の丸は、中を残さずに塗り、範囲の外に出ない', () => {
    expect(rings(100, 6)).toEqual([
      [10, 23, 50, 3],
      [13, 23, 47, 0],
    ]);
  });

  /** 輪郭が回る向き。向きが同じ輪郭は、重なった所も塗る */
  const turn = (ring: string) => {
    const sweep = ring.match(/A[\d.]+ [\d.]+ 0 0 ([01])/)?.[1];
    if (sweep !== undefined) return sweep === '1';
    const at = points(ring);
    const next = (i: number) => at[(i + 1) % at.length] ?? { x: 0, y: 0 };
    return at.reduce((sum, { x, y }, i) => sum + x * next(i).y - next(i).x * y, 0) > 0;
  };
  it.each(['rect', 'ellipse'] as const)('%s の中は塗らない', (tool) => {
    const path = linePath({ tool, line, area: area(10, 20, 100, 60) }, screen);
    const [outer, inner] = path.match(/M[^M]+/g) ?? [];
    expect(turn(inner ?? '')).toBe(!turn(outer ?? ''));
  });
});

describe('切り抜いて、残る範囲からはみ出したものを動かす', () => {
  // 横は 200 から 600 までが残る
  const visible = view(200, 120, 400, 360);
  const line = { color: 'red', width: 'medium' } as const;
  const arrow = (from: number, to: number) => ({
    id: 0,
    tool: 'arrow' as const,
    line,
    from: { x: from, y: 400 },
    to: { x: to, y: 400 },
    bend: null,
  });
  it.each([
    ['左へはみ出したものは、さらに左へは動かず、右へも跳ばない', arrow(190, 400), -10, 0],
    ['左へはみ出したものも、右へは引いた分だけ動く', arrow(190, 400), 5, 5],
    ['左へはみ出したものも、右の端で止まる', arrow(190, 400), 900, 200],
    ['右へはみ出したものは、さらに右へは動かず、左へも跳ばない', arrow(400, 610), 10, 0],
    ['右へはみ出したものも、左へは引いた分だけ動く', arrow(400, 610), -5, -5],
    ['両側へはみ出したものは、どちらへも動かない', arrow(100, 700), 30, 0],
  ])('%s', (_, mark, by, moved) => {
    expect(dragMark(mark, null, { x: by, y: 0 }, visible, 4)).toEqual({
      ...mark,
      from: { x: mark.from.x + moved, y: 400 },
      to: { x: mark.to.x + moved, y: 400 },
    });
  });
});

describe('丸の角を引いて直す', () => {
  it('縦と横がほぼ同じ長さになれば円にし、色と太さは変えない', () => {
    const mark = { id: 0, tool: 'ellipse' as const, line, area: area(100, 100, 200, 80) };
    const corner = handlesOf(mark)[2] ?? null;
    const pulled = dragMark(mark, corner, { x: 0, y: 114 }, view(0, 0, 800, 600), 4);
    expect(pulled).toEqual({ ...mark, area: area(100, 100, 194, 194) });
  });
});

it('余白を足しても、描いた線と文字の大きさは変わらない。切り抜くと、残る範囲に合わせて小さくなる', () => {
  const size = { width: 1280, height: 800 };
  const text = { tool: 'text', color: 'red', at: { x: 300, y: 300 }, text: 'ここ' } as const;
  const margin = { tool: 'margin', side: 'bottom', size: 400 } as const;
  const looks = (...edits: ImageEdit[]) => {
    const { visible, labels } = pictureOf(size, [text, ...edits]);
    const [label] = labels;
    return [visible.stroke, label && labelBox(label, visible).font];
  };
  expect(looks()).toEqual([5, 40]);
  expect(looks(margin, margin)).toEqual([5, 40]);
  expect(looks(crop(0, 0, 640, 480), margin)).toEqual([3, 24]);
});

it('打っている途中の前後の空白は、吹き出しと文字の大きさと行を変えない。語の間の空白は残る', () => {
  const visible = viewOf({ x: 0, y: 0, width: 1280, height: 800 });
  const looks = (text: string, tip?: Point) =>
    labelBox({ text, at: { x: 600, y: 400 }, ...(tip && { tip }) }, visible);
  const line = 'あ'.repeat(14);
  const tip = { x: 600, y: 700 };
  for (const blank of [' ', '\u3000']) {
    expect(looks(`${blank}${line}${blank}`, tip)).toEqual(looks(line, tip));
    expect(looks(`${blank}ここ${blank}`)).toEqual(looks('ここ'));
  }
  expect(looks('a b').lines.map(({ text }) => text)).toEqual(['a b']);
  // 折り返した所の空白は、次の行の先頭に残さない
  for (const gap of [1, 2, 24, 40]) {
    expect(looks(`${line}${' '.repeat(gap)}い`, tip).lines.map(({ text }) => text)).toEqual([
      line,
      'い',
    ]);
  }
});
