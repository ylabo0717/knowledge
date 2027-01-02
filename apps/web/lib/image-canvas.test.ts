// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { drawEdits, exportImage, type OpenedImage, openImage, writableTypes } from './image-canvas';
import { type ImageEdit, pictureOf } from './image-edit';

/** 画像の応答。type は、API が中身で見分けた種類 */
const respond = (type: string, status = 200) =>
  vi.stubGlobal('fetch', async () => ({
    ok: status === 200,
    blob: async () => new Blob(['image'], { type }),
  }));
/** この幅までの canvas に描けるブラウザー。超えると、誤りにならずに空のままになる */
const canvasUpTo = (limit: number) =>
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
    this: HTMLCanvasElement,
  ) {
    const alpha = this.width <= limit ? 255 : 0;
    return {
      fillRect: () => {},
      getImageData: () => ({ data: [0, 0, 0, alpha] }),
    } as unknown as RenderingContext;
  } as HTMLCanvasElement['getContext']);

const open = () => openImage('/files/01/a.png', new AbortController().signal);

beforeEach(() => {
  // jsdom は画像を読み込まない。400×300 の画像が読めたことにする
  vi.stubGlobal(
    'Image',
    class {
      naturalWidth = 400;
      naturalHeight = 300;
      onload = () => {};
      set src(_: string) {
        queueMicrotask(() => this.onload());
      }
    },
  );
  URL.createObjectURL ??= () => '';
  URL.revokeObjectURL ??= () => {};
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:a');
  vi.spyOn(URL, 'revokeObjectURL').mockReturnValue();
  canvasUpTo(400);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('編集する画像を開く', () => {
  it.each(['image/png', 'image/jpeg', 'image/webp'])('%s は、大きさと種類を返す', async (type) => {
    respond(type);
    expect(await open()).toMatchObject({ type, width: 400, height: 300 });
  });

  it('URL の拡張子が .png でも、中身がほかの種類なら断る', async () => {
    respond('image/gif');
    expect(await open()).toEqual({ reason: 'unsupported' });
  });

  it('canvas に載らない大きさなら、縦横を添えて断る', async () => {
    canvasUpTo(399);
    respond('image/png');
    expect(await open()).toEqual({ reason: 'tooLarge', width: 400, height: 300 });
  });

  it('読めなければ、そのわけを返す', async () => {
    respond('image/png', 404);
    expect(await open()).toEqual({ reason: 'unreadable' });
  });
});

it.each([
  ['image/png', 8, 'acTL'],
  ['image/webp', 12, 'ANIM'],
] as const)('動く %s は画像を開く前に編集を止める', async (type, start, tag) => {
  const data = new Uint8Array(start + 20);
  data.set(new TextEncoder().encode(tag), start + (type === 'image/png' ? 4 : 0));
  vi.stubGlobal('fetch', async () => new Response(data, { headers: { 'Content-Type': type } }));
  expect(await open()).toEqual({ reason: 'animated' });
  expect(URL.createObjectURL).not.toHaveBeenCalled();
});

describe('ぼかし', () => {
  type Pixel = [number, number, number, number];
  const size = { width: 120, height: 90 };
  /** 26 画素ずつの 2 列 × 1 行に分かれる範囲 */
  const blur = {
    tool: 'blur',
    area: { x: 10, y: 20, width: 52, height: 26 },
    strength: 'normal',
  } as const;
  const inside = (x: number, y: number) => x >= 10 && x < 62 && y >= 20 && y < 46;

  /**
   * original の画像をぼかして、できあがりの画素を返す。jsdom には canvas がないので、画素の並びだけを持つ偽物に描く。
   * 拡大は、いちばん近い画素を写す（なめらかにつなぐのはブラウザー）
   */
  function blurred(original: (x: number, y: number) => Pixel) {
    const papers = new Map<HTMLCanvasElement, Map<string, Pixel>>();
    const over = ([r, g, b, a]: Pixel, [r0, g0, b0, a0]: Pixel): Pixel => {
      const alpha = a + a0 * (1 - a / 255);
      const mix = (top: number, below: number) =>
        alpha === 0 ? 0 : (top * a + below * a0 * (1 - a / 255)) / alpha;
      return [mix(r, r0), mix(g, g0), mix(b, b0), alpha];
    };
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (
      this: HTMLCanvasElement,
    ) {
      const pixels = papers.get(this) ?? new Map<string, Pixel>();
      papers.set(this, pixels);
      const at = (x: number, y: number): Pixel => pixels.get(`${x},${y}`) ?? [0, 0, 0, 0];
      const each = (x: number, y: number, w: number, h: number, paint: typeof original) => {
        for (let row = y; row < y + h; row++)
          for (let column = x; column < x + w; column++)
            pixels.set(`${column},${row}`, paint(column, row));
      };
      const context = {
        fillStyle: '',
        save() {},
        restore() {},
        translate() {},
        rotate() {},
        clearRect: (x: number, y: number, w: number, h: number) =>
          each(x, y, w, h, () => [0, 0, 0, 0]),
        fillRect(x: number, y: number, w: number, h: number) {
          const [r = 0, g = 0, b = 0, a = 1] = this.fillStyle.match(/[\d.]+/g)?.map(Number) ?? [];
          each(x, y, w, h, (column, row) => over([r, g, b, a * 255], at(column, row)));
        },
        getImageData: (x: number, y: number, w: number, h: number) => ({
          data: Uint8ClampedArray.from(
            Array.from({ length: w * h }, (_, i) => at(x + (i % w), y + Math.floor(i / w))).flat(),
          ),
        }),
        drawImage(source: HTMLElement, x: number, y: number, w: number, h: number) {
          if (!(source instanceof HTMLCanvasElement)) {
            each(0, 0, size.width, size.height, original);
            return;
          }
          const from = papers.get(source);
          each(x, y, w, h, (column, row) => {
            const nearest = `${Math.floor(((column - x) * source.width) / w)},${Math.floor(((row - y) * source.height) / h)}`;
            return over(from?.get(nearest) ?? [0, 0, 0, 0], at(column, row));
          });
        },
      };
      return context as unknown as RenderingContext;
    } as HTMLCanvasElement['getContext']);
    const canvas = document.createElement('canvas');
    const image = { ...size, type: 'image/png', source: document.createElement('img') };
    drawEdits(canvas, image satisfies OpenedImage, pictureOf(size, [blur]));
    return [...(papers.get(canvas) ?? [])].map(([key, pixel]) => {
      const [x = 0, y = 0] = key.split(',').map(Number);
      return { x, y, pixel };
    });
  }
  const colors = (pixels: ReturnType<typeof blurred>) =>
    new Set(pixels.filter(({ x, y }) => inside(x, y)).map(({ pixel }) => pixel.join()));

  /** 左の区切りは平均が赤、右の区切りは平均が青になる、縞の模様 */
  const stripes = (x: number, y: number): Pixel => {
    const light = (x + y) % 2 === 0 ? 100 : 0;
    return x < 36 ? [100 + light, 0, 0, 255] : [0, 0, 100 + light, 255];
  };

  it('残るのは区切りごとの平均の色だけで、平均が同じなら、何が写っていても同じ見た目になる', () => {
    const striped = blurred(stripes);
    expect(colors(striped)).toEqual(new Set(['150,0,0,255', '0,0,150,255']));
    const plain = blurred((x, y) => {
      if (!inside(x, y)) return stripes(x, y);
      return x < 36 ? [150, 0, 0, 255] : [0, 0, 150, 255];
    });
    expect(striped).toEqual(plain);
  });

  it('範囲の外は変えない', () => {
    const outside = blurred(stripes).filter(({ x, y }) => !inside(x, y));
    expect(outside).toHaveLength(120 * 90 - 52 * 26);
    for (const { x, y, pixel } of outside) expect(pixel).toEqual(stripes(x, y));
  });

  it('透けた画素をぼかしても、下に元の画素を残さない', () => {
    const half = blurred((x, y) => ((x + y) % 2 === 0 ? [200, 0, 0, 255] : [0, 0, 0, 0]));
    expect(colors(half)).toEqual(new Set(['200,0,0,127.5']));
  });
});

it('線は、あとからぼかした所でも上に残し、1 本ずつ描いたときの色で塗り、番号と文字は置いたときの色を地にして、読める色の字で描く', () => {
  const fills: string[] = [];
  const context = {
    fillStyle: '',
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    clearRect: (x: number) => x === 11 && fills.push('ぼかし'),
    getImageData: () => ({ data: new Uint8ClampedArray(4) }),
    fillRect() {},
    drawImage() {},
    fill() {
      fills.push(this.fillStyle);
    },
    fillText(text: string) {
      fills.push(`${text} ${this.fillStyle}`);
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal('Path2D', class {});
  const canvas = document.createElement('canvas');
  for (const name of ['mark-blue', 'mark-white', 'mark-yellow', 'mark-black'])
    canvas.style.setProperty(`--color-${name}`, `<${name}>`);
  document.body.append(canvas);
  const size = { width: 400, height: 300 };
  const area = { x: 10, y: 20, width: 100, height: 60 };
  drawEdits(
    canvas,
    { ...size, type: 'image/png', source: document.createElement('img') },
    pictureOf(size, [
      { tool: 'rect', line: { color: 'blue', width: 'thick' }, area },
      { tool: 'number', color: 'blue', at: { x: 200, y: 100 } },
      { tool: 'text', color: 'yellow', at: { x: 300, y: 200 }, text: 'ここ' },
      {
        tool: 'arrow',
        line: { color: 'white', width: 'thin' },
        from: { x: 0, y: 0 },
        to: { x: 90, y: 90 },
        bend: null,
      },
      { tool: 'blur', area: { x: 11, y: 20, width: 52, height: 26 }, strength: 'normal' },
    ]),
  );
  canvas.remove();
  expect(fills).toEqual([
    'ぼかし',
    '<mark-blue>',
    '<mark-white>',
    '<mark-blue>',
    '1 <mark-white>',
    '<mark-yellow>',
    'ここ <mark-black>',
  ]);
});

it.each([
  [
    '回さない',
    [],
    [
      [0, 0],
      [80, 0],
    ],
  ],
  [
    '左右反転',
    ['flip'],
    [
      [80, 0],
      [0, 0],
    ],
  ],
  [
    '回してから反転',
    ['rotate', 'flip'],
    [
      [0, 0],
      [0, 80],
    ],
  ],
  [
    '反転してから回す',
    ['flip', 'rotate'],
    [
      [60, 80],
      [60, 0],
    ],
  ],
  [
    '回してから反転し、さらに回す',
    ['rotate', 'flip', 'rotate'],
    [
      [80, 0],
      [0, 0],
    ],
  ],
] as const)('%s: もとの画像の左上と右上の角が、見た目どおりの所に来る', (_, tools, corners) => {
  // 平行移動・回転・拡大を、canvas と同じ順に掛けた行列
  let [a, b, c, d, e, f] = [1, 0, 0, 1, 0, 0];
  const at = (x: number, y: number) => [a * x + c * y + e, b * x + d * y + f];
  let drawnAt: number[][] = [];
  const context = {
    save() {},
    restore() {},
    clearRect() {},
    translate(x: number, y: number) {
      [e, f] = at(x, y) as [number, number];
    },
    rotate(angle: number) {
      const [cos, sin] = [Math.cos(angle), Math.sin(angle)];
      [a, b, c, d] = [a * cos + c * sin, b * cos + d * sin, c * cos - a * sin, d * cos - b * sin];
    },
    scale(x: number, y: number) {
      [a, b, c, d] = [a * x, b * x, c * y, d * y];
    },
    drawImage(_source: unknown, x: number, y: number) {
      drawnAt = [at(x, y), at(x + 80, y)];
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  const size = { width: 80, height: 60 };
  drawEdits(
    document.createElement('canvas'),
    { ...size, type: 'image/png', source: document.createElement('img') },
    pictureOf(
      size,
      tools.map((tool) => ({ tool })),
    ),
  );
  expect(drawnAt.map((corner) => corner.map((n) => Math.round(n) + 0))).toEqual(corners);
});

it('切り抜いてから余白を足すと、切り落とした所を白で塗りつぶす。余白がなければ塗らない。余白にまたがるぼかしは、塗ったあとの画素を読む', () => {
  const paths: string[] = [];
  const context = {
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    clearRect() {},
    drawImage() {},
    fillRect() {},
    fill: () => undefined,
    getImageData() {
      paths.push('ぼかす画素を読む');
      return { data: new Uint8ClampedArray(4) };
    },
  };
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.stubGlobal(
    'Path2D',
    class {
      constructor(path: string) {
        paths.push(path);
      }
    },
  );
  const size = { width: 400, height: 300 };
  const crop = { tool: 'crop', area: { x: 100, y: 0, width: 300, height: 300 } } as const;
  const draw = (edits: ImageEdit[]) =>
    drawEdits(
      document.createElement('canvas'),
      { ...size, type: 'image/png', source: document.createElement('img') },
      pictureOf(size, edits),
    );
  draw([crop]);
  expect(paths).toEqual([]);
  draw([crop, { tool: 'margin', side: 'left', size: 50 }]);
  // 外側は左から、内側は右から回るので、残した画像の所だけが抜ける
  expect(paths).toEqual(['M50 0L400 0L400 300L50 300ZM400 0L100 0L100 300L400 300Z']);
  paths.length = 0;
  const area = { x: 80, y: 0, width: 10, height: 10 };
  draw([
    crop,
    { tool: 'margin', side: 'left', size: 50 },
    { tool: 'blur', area, strength: 'normal' },
  ]);
  expect(paths.slice(0, 2)).toEqual([expect.stringMatching(/^M/), 'ぼかす画素を読む']);
});

describe('書き出し', () => {
  /** 描いた手順と、頼まれた形式を残す canvas。writes の形式だけを書き出せる */
  function record(writes: string[]) {
    const steps: string[] = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
      set fillStyle(color: string) {
        steps.push(color);
      },
      fillRect: (...area: number[]) => steps.push(`塗る ${area}`),
      drawImage: (_: unknown, ...area: number[]) => steps.push(`写す ${area}`),
    } as unknown as CanvasRenderingContext2D);
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob').mockImplementation(function (
      this: HTMLCanvasElement,
      done,
      type = '',
    ) {
      steps.push(`${this.width}×${this.height} ${type}`);
      done(new Blob([], { type: writes.includes(type) ? type : 'image/png' }));
    });
    return steps;
  }
  const area = { x: 10, y: 20, width: 100, height: 60 };

  it('範囲を選んだ大きさに縮めて書き出す。透明のない JPEG だけは、先に白で塗る', async () => {
    const steps = record(['image/webp', 'image/jpeg']);
    const canvas = document.createElement('canvas');
    const half = { width: 50, height: 30 };
    const webp = await exportImage(canvas, area, half, 'image/webp');
    expect(webp?.type).toBe('image/webp');
    expect(steps.splice(0)).toEqual(['写す 10,20,100,60,0,0,50,30', '50×30 image/webp']);
    await exportImage(canvas, area, half, 'image/jpeg');
    expect(steps).toEqual([
      '#fff',
      '塗る 0,0,50,30',
      '写す 10,20,100,60,0,0,50,30',
      '50×30 image/jpeg',
    ]);
  });

  it('頼んだ形式のまま返ってきたものだけを、書き出せる形式とする', async () => {
    record(['image/jpeg']);
    expect(await writableTypes()).toEqual(['image/png', 'image/jpeg']);
    // 1 画素なら書き出せても、大きすぎると PNG が返ることがある。中身と違う形式の名前を付けない
    const size = { width: 50, height: 30 };
    const canvas = document.createElement('canvas');
    expect(await exportImage(canvas, area, size, 'image/webp')).toBeNull();
  });
});
