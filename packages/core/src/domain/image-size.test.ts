import { describe, expect, it } from 'vitest';
import { imageSize } from './image-size.js';

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0));
const u16be = (n: number) => [n >> 8, n & 0xff];
const u16le = (n: number) => u16be(n).reverse();
const u32be = (n: number) => [n >>> 24, (n >> 16) & 0xff, (n >> 8) & 0xff, n & 0xff];
const u32le = (n: number) => u32be(n).reverse();
const u24le = (n: number) => u32le(n).slice(0, 3);
const bytes = (...parts: number[][]) => Uint8Array.from(parts.flat());

const png = (width: number, height: number) =>
  bytes(
    [0x89, ...ascii('PNG'), 0x0d, 0x0a, 0x1a, 0x0a],
    [...u32be(13), ...ascii('IHDR'), ...u32be(width), ...u32be(height), 8, 6, 0, 0, 0],
    u32be(0),
  );

const segment = (marker: number, body: number[]) => [
  0xff,
  marker,
  ...u16be(body.length + 2),
  ...body,
];
/** 幅 640・高さ 480 のフレーム。marker は SOF の印 */
const frame = (marker = 0xc0) => segment(marker, [8, ...u16be(480), ...u16be(640), 1, 1, 0x11, 0]);
/** stripImageMetadata が残す、Orientation だけの Exif */
const orientation = (value: number) =>
  segment(0xe1, [
    ...ascii('Exif\0\0'),
    ...[0x4d, 0x4d, 0, 42, 0, 0, 0, 8, 0, 1],
    ...[0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, value, 0, 0, 0, 0, 0, 0],
  ]);
const jpeg = (...segments: number[][]) => bytes([0xff, 0xd8], ...segments, [0xff, 0xd9]);

const webp = (type: string, body: number[]) =>
  bytes(
    ascii('RIFF'),
    u32le(12 + body.length),
    ascii('WEBP'),
    ascii(type),
    u32le(body.length),
    body,
  );

const svg = (text: string) => bytes(ascii(text));

describe('imageSize', () => {
  it('PNG は IHDR の縦横を返す', () => {
    expect(imageSize(png(1200, 800), 'image/png')).toEqual({ width: 1200, height: 800 });
  });

  it('GIF は論理画面の縦横を返す', () => {
    const gif = bytes(ascii('GIF89a'), u16le(320), u16le(200), [0, 0, 0]);
    expect(imageSize(gif, 'image/gif')).toEqual({ width: 320, height: 200 });
  });

  it('JPEG はフレームの縦横を返す。プログレッシブと、前にほかのセグメントがあるものも読む', () => {
    const table = segment(0xc4, [1, 2, 3]);
    expect(imageSize(jpeg(frame()), 'image/jpeg')).toEqual({ width: 640, height: 480 });
    expect(imageSize(jpeg(table, [0xff], frame(0xc2)), 'image/jpeg')).toEqual({
      width: 640,
      height: 480,
    });
  });

  it.each([
    [3, { width: 640, height: 480 }],
    [5, { width: 480, height: 640 }],
    [6, { width: 480, height: 640 }],
    [8, { width: 480, height: 640 }],
  ])('JPEG の Orientation が %i なら、表示される向きの縦横にする', (value, size) => {
    expect(imageSize(jpeg(orientation(value), frame()), 'image/jpeg')).toEqual(size);
  });

  it('WebP は、VP8・VP8L・VP8X のどの形でも縦横を返す', () => {
    const size = { width: 640, height: 480 };
    const lossy = [0, 0, 0, 0x9d, 0x01, 0x2a, ...u16le(640), ...u16le(480)];
    const lossless = [0x2f, ...u32le((640 - 1) | ((480 - 1) << 14))];
    const extended = [0, 0, 0, 0, ...u24le(640 - 1), ...u24le(480 - 1)];
    expect(imageSize(webp('VP8 ', lossy), 'image/webp')).toEqual(size);
    expect(imageSize(webp('VP8L', lossless), 'image/webp')).toEqual(size);
    expect(imageSize(webp('VP8X', extended), 'image/webp')).toEqual(size);
  });

  it('描いた図は、svg の width と height を整数にして返す', () => {
    const diagram = svg(
      '<!-- <svg width="1px"> --><svg xmlns="http://www.w3.org/2000/svg" stroke-width="9" width="120.6px" height="60px" viewBox="0 0 121 60" content="&lt;mxfile width=&quot;5&quot;"><g/></svg>',
    );
    expect(imageSize(diagram, 'image/svg+xml')).toEqual({ width: 121, height: 60 });
  });

  it.each([
    ['途中で切れた PNG', png(10, 10).subarray(0, 18), 'image/png'],
    ['幅が 0 の PNG', png(0, 10), 'image/png'],
    ['DB の整数に入らない PNG', png(0x80000000, 10), 'image/png'],
    ['途中で切れた GIF', bytes(ascii('GIF89a'), [1]), 'image/gif'],
    ['フレームのない JPEG', jpeg(), 'image/jpeg'],
    ['途中で切れた JPEG', jpeg(frame()).subarray(0, 8), 'image/jpeg'],
    ['知らないチャンクで始まる WebP', webp('ANIM', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 'image/webp'],
    ['途中で切れた WebP', webp('VP8 ', [0, 0, 0]), 'image/webp'],
    ['割合で書いた図', svg('<svg width="100%" height="50%" content="<mxfile">'), 'image/svg+xml'],
    ['縦横のない図', svg('<svg content="<mxfile">'), 'image/svg+xml'],
    ['画像でないファイル', svg('<svg width="1" height="1">'), 'text/plain'],
  ] as const)('%s は null', (_, file, contentType) => {
    expect(imageSize(file, contentType)).toBeNull();
  });
});
