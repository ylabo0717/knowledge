// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openImage } from './image-canvas';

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
