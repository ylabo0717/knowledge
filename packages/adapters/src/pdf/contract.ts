import { readFile } from 'node:fs/promises';
import type { ContentReader, ImageShrinker } from '@knowledge/core';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

/** 1 ページに Hello knowledge と書いた PDF。相互参照表は省く（読む側が作り直す） */
const pdf = new TextEncoder().encode(`%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 600 600] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >> endobj
4 0 obj << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> endobj
5 0 obj << /Length 46 >>
stream
BT /F1 24 Tf 72 300 Td (Hello knowledge) Tj ET
endstream endobj
trailer << /Size 6 /Root 1 0 R >>
%%EOF
`);

/** 接続口 ContentReader の約束。どこで読んでも同じ結果になる */
export function describeContentReader(name: string, open: () => Promise<ContentReader>): void {
  describe(`ContentReader: ${name}`, () => {
    it('文字だけのファイルは、文字を返し、pdf は null。文字の中の NUL は除く', async () => {
      const reader = await open();
      expect(await reader.read(new TextEncoder().encode('手\u0000順'), 'text/plain')).toEqual({
        text: '手順',
        pdf: null,
      });
    });

    it('PDF は、文字とページ数と WebP の表紙を返す', async () => {
      const reading = await (await open()).read(pdf, 'application/pdf');
      if (reading === null || reading === 'interrupted') throw new Error('読めなかった');
      expect(reading.text).toBe('Hello knowledge');
      expect(reading.pdf).toMatchObject({ pageCount: 1, cover: { width: 480 } });
      const webp = reading.pdf?.cover.bytes ?? new Uint8Array();
      expect(String.fromCharCode(...webp.subarray(0, 4), ...webp.subarray(8, 12))).toBe('RIFFWEBP');
    });

    it('壊れたファイルは null', async () => {
      const docx = new Uint8Array(
        await readFile(new URL('./samples/manual.docx', import.meta.url)),
      );
      expect(await (await open()).read(docx.subarray(0, docx.length / 2), DOCX)).toBeNull();
    });
  });
}

/** 幅 400・高さ 300 で、左上の 4 分の 1 だけが赤い JPEG */
async function photo(): Promise<Uint8Array> {
  const canvas = createCanvas(400, 300);
  const context = canvas.getContext('2d');
  context.fillStyle = '#ffffff';
  context.fillRect(0, 0, 400, 300);
  context.fillStyle = '#ff0000';
  context.fillRect(0, 0, 200, 150);
  return new Uint8Array(await canvas.encode('jpeg', 95));
}

/** 「90 度右に回して見せる」（Orientation 6）と書いた Exif を、JPEG の先頭に足す */
const sideways = (jpeg: Uint8Array) => {
  const ifd = [0, 1, 0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0, 0, 0, 0, 0];
  const exif = [...new TextEncoder().encode('Exif\0\0MM'), 0, 42, 0, 0, 0, 8, ...ifd];
  return Uint8Array.from([
    ...jpeg.subarray(0, 2),
    ...[0xff, 0xe1, 0, exif.length + 2],
    ...exif,
    ...jpeg.subarray(2),
  ]);
};

/** 四隅のうち赤い所 */
async function redCorners(webp: Uint8Array): Promise<string[]> {
  const image = await loadImage(webp);
  const context = createCanvas(image.width, image.height).getContext('2d');
  context.drawImage(image, 0, 0);
  const corners = {
    左上: [5, 5],
    右上: [image.width - 5, 5],
    左下: [5, image.height - 5],
    右下: [image.width - 5, image.height - 5],
  } as const;
  return Object.entries(corners)
    .filter(([, [x, y]]) => (context.getImageData(x, y, 1, 1).data[1] ?? 255) < 60)
    .map(([name]) => name);
}

/** 接続口 ImageShrinker の約束。どこで描いても同じ結果になる */
export function describeImageShrinker(name: string, open: () => Promise<ImageShrinker>): void {
  describe(`ImageShrinker: ${name}`, () => {
    const shrink = async (bytes: Uint8Array, width: number) => {
      const image = await (await open()).shrink(bytes, 'image/jpeg', width);
      if (image === null || image === 'interrupted') throw new Error('描けなかった');
      const { bytes: webp, ...size } = image;
      expect(new TextDecoder('latin1').decode(webp.subarray(8, 12))).toBe('WEBP');
      return { size, red: await redCorners(webp) };
    };

    it('縦横の比を変えずに、決めた幅の WebP に描く', async () => {
      expect(await shrink(await photo(), 200)).toEqual({
        size: { width: 200, height: 150 },
        red: ['左上'],
      });
    });

    it('横倒しに撮った写真は、画面に出す向きに起こして描く', async () => {
      expect(await shrink(sideways(await photo()), 150)).toEqual({
        size: { width: 150, height: 200 },
        red: ['右上'],
      });
    });

    it('壊れた画像と、WebP の高さに収まらない縦長の画像は null', async () => {
      const shrinker = await open();
      expect(await shrinker.shrink(new Uint8Array(100), 'image/jpeg', 200)).toBeNull();
      const tall = new Uint8Array(await createCanvas(1, 9).encode('png'));
      expect(await shrinker.shrink(tall, 'image/png', 2000)).toBeNull();
    });
  });
}
