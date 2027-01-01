import { deflateSync } from 'node:zlib';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { describe, expect, it } from 'vitest';
import { ManualTimers } from '../testing/manual-timers.js';
import { describeContentReader, describeImageShrinker } from './contract.js';
import { WorkerContentReader } from './pdf.js';

describeContentReader('worker スレッド', async () => new WorkerContentReader());
describeImageShrinker('worker スレッド', async () => new WorkerContentReader());

const blockingWorker = new URL('../testing/blocking-worker.ts', import.meta.url);
const ascii = (text: string) => Uint8Array.from(text, (c) => c.charCodeAt(0));

/** オブジェクト（番号は 1 から）を並べた PDF。相互参照表の位置も正しく書く。1 文字を 1 バイトとして書く */
function pdfOf(objects: string[]): Uint8Array {
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (let id = 1; id < objects.length; id++) {
    offsets[id] = out.length;
    out += `${id} 0 obj\n${objects[id]}\nendobj\n`;
  }
  const xref = out.length;
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let id = 1; id < objects.length; id++)
    out += `${String(offsets[id]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return ascii(out);
}

/** ページの全面に side × side の黒い画像（1 画素 1 ビット）を敷き、文字を書いた 1 ページの PDF */
function pdfWithBlackImage(side: number, text: string): Uint8Array {
  const pixels = deflateSync(Buffer.alloc(Math.ceil(side / 8) * side)).toString('latin1');
  const content = `q 600 0 0 600 0 0 cm /I1 Do Q BT /F1 24 Tf 72 300 Td (${text}) Tj ET`;
  const objects: string[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
  objects[3] =
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 600] /Resources << /Font << /F1 4 0 R >> /XObject << /I1 6 0 R >> >> /Contents 5 0 R >>';
  objects[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  objects[5] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  objects[6] = `<< /Type /XObject /Subtype /Image /Width ${side} /Height ${side} /ColorSpace /DeviceGray /BitsPerComponent 1 /Filter /FlateDecode /Length ${pixels.length} >>\nstream\n${pixels}\nendstream`;
  return pdfOf(objects);
}

/** 表紙の左上の画素の明るさ（0 が黒、255 が白） */
async function cornerBrightness(webp: Uint8Array): Promise<number | undefined> {
  const context = createCanvas(1, 1).getContext('2d');
  context.drawImage(await loadImage(webp), 0, 0);
  return context.getImageData(0, 0, 1, 1).data[0];
}

/** pages の文字を 1 ページずつ Helvetica で書いた PDF */
function pdf(pages: string[], mediaBox = '0 0 612 792'): Uint8Array {
  const objects: string[] = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  pages.forEach((text, i) => {
    const stream = `BT /F1 24 Tf 72 720 Td (${text}) Tj ET`;
    objects[4 + i * 2] =
      `<< /Type /Page /Parent 2 0 R /MediaBox [${mediaBox}] /Resources << /Font << /F1 3 0 R >> >> /Contents ${5 + i * 2} 0 R >>`;
    objects[5 + i * 2] = `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`;
  });
  return pdfOf(objects);
}

/** text を、埋め込まない MS ゴシックで 1 ページに書いた PDF（480 × 480、1 文字が 240 × 240） */
function pdfWithoutFont(text: string): Uint8Array {
  const codes = [...text].map((c) => c.charCodeAt(0).toString(16).padStart(4, '0')).join('');
  const content = `BT /F1 240 Tf 0 120 Td <${codes}> Tj ET`;
  const objects: string[] = [];
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = '<< /Type /Pages /Kids [3 0 R] /Count 1 >>';
  objects[3] =
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 480 480] /Resources << /Font << /F1 4 0 R >> >> /Contents 7 0 R >>';
  objects[4] =
    '<< /Type /Font /Subtype /Type0 /BaseFont /MS-Gothic /Encoding /UniJIS-UCS2-H /DescendantFonts [5 0 R] >>';
  objects[5] =
    '<< /Type /Font /Subtype /CIDFontType2 /BaseFont /MS-Gothic /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >> /DW 1000 /FontDescriptor 6 0 R >>';
  objects[6] =
    '<< /Type /FontDescriptor /FontName /MS-Gothic /Flags 5 /FontBBox [0 -137 1000 859] /ItalicAngle 0 /Ascent 859 /Descent -140 /StemV 80 /CapHeight 700 >>';
  objects[7] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  return pdfOf(objects);
}

/** 表紙（480 × 480）の左から index 番目の 240 画素の幅で、画素ごとに字を描いたか */
async function inkIn(webp: Uint8Array, index: number): Promise<boolean[]> {
  const context = createCanvas(240, 480).getContext('2d');
  context.drawImage(await loadImage(webp), -240 * index, 0);
  const { data } = context.getImageData(0, 0, 240, 480);
  return Array.from({ length: 240 * 480 }, (_, i) => (data[i * 4] ?? 255) < 128);
}

describe('WorkerContentReader', () => {
  const reader = new WorkerContentReader();

  it('ページ数とすべてのページのテキスト（ページの間は空行）を返し、1 ページ目を幅 480 の WebP に描く', async () => {
    const reading = await reader.read(pdf(['Hello knowledge', 'Second page']), 'application/pdf');
    expect(reading?.pdf?.pageCount).toBe(2);
    expect(reading?.text).toBe('Hello knowledge\n\nSecond page');
    expect(reading?.pdf?.cover.width).toBe(480);
    // US Letter の縦横比（612 × 792）
    expect(reading?.pdf?.cover.height).toBe(Math.round((792 * 480) / 612));
    const webp = reading?.pdf?.cover.bytes ?? new Uint8Array();
    expect(String.fromCharCode(...webp.subarray(0, 4), ...webp.subarray(8, 12))).toBe('RIFFWEBP');
  });

  it('テキストの NUL（U+0000）は除く（PostgreSQL の text に入らないため）', async () => {
    const reading = await reader.read(pdf(['x\\000y']), 'application/pdf');
    expect(reading?.text).toBe('xy');
  });

  it('縦長の 1 ページ目は、上から幅の 2 倍の高さまでを表紙にし、テキストは読む', async () => {
    const reading = await reader.read(pdf(['Long receipt'], '0 0 400 14400'), 'application/pdf');
    expect(reading?.text).toBe('Long receipt');
    expect(reading?.pdf?.cover.width).toBe(480);
    expect(reading?.pdf?.cover.height).toBe(960);
  });

  it('画素の多すぎる画像は表紙に描かず（メモリーを使い切らないため）、文字とほかの画像は読む', async () => {
    const small = await reader.read(pdfWithBlackImage(80, 'Small'), 'application/pdf');
    expect(small?.text).toBe('Small');
    expect(await cornerBrightness(small?.pdf?.cover.bytes ?? new Uint8Array())).toBeLessThan(10);
    const huge = await reader.read(pdfWithBlackImage(8000, 'Huge'), 'application/pdf');
    expect(huge?.text).toBe('Huge');
    expect(await cornerBrightness(huge?.pdf?.cover.bytes ?? new Uint8Array())).toBeGreaterThan(245);
  });

  it('フォントを埋め込んでいない日本語の PDF も、表紙に文字を描く（本番のイメージにはフォントがない）', async () => {
    const reading = await reader.read(pdfWithoutFont('漢字'), 'application/pdf');
    expect(reading?.text).toBe('漢字');
    const cover = reading?.pdf?.cover.bytes ?? new Uint8Array();
    const [kan, ji] = await Promise.all([inkIn(cover, 0), inkIn(cover, 1)]);
    // 2 文字とも描く。フォントがなければ白く残り、字がなければどちらも同じ四角になる
    expect(kan.filter(Boolean).length).toBeGreaterThan(100);
    expect(ji.filter(Boolean).length).toBeGreaterThan(100);
    expect(kan).not.toEqual(ji);
  });

  it('壊れた PDF は null', async () => {
    expect(await reader.read(ascii('%PDF-1.7\nこわれた'), 'application/pdf')).toBeNull();
    expect(await reader.read(pdf(['a']).subarray(0, 40), 'application/pdf')).toBeNull();
  });
});

describe('WorkerContentReader の起動の失敗', () => {
  it('読むスレッドを起動できなければ、読めない PDF（null）ではなく失敗として知らせる', async () => {
    const reader = new WorkerContentReader({
      workerUrl: new URL('./no-such-worker.ts', import.meta.url),
    });
    await expect(reader.read(pdf(['a']), 'application/pdf')).rejects.toThrow(
      '起動できませんでした',
    );
  });
});

describe('WorkerContentReader の時間の上限', () => {
  const timers = new ManualTimers();

  it('時間の上限までに読みきれなければスレッドを止めて null を返し、次の PDF はふつうに読む', async () => {
    const reader = new WorkerContentReader({ timeoutMs: 1000, timers, workerUrl: blockingWorker });
    const heavy = reader.read(ascii('BLOCK'), 'application/pdf');
    await timers.armed();
    timers.advance(1000);
    expect(await heavy).toBeNull();
    // 代わりのスレッドはほかの中身に null を返す。新しいスレッドで読んだことが分かる
    const next = reader.read(ascii('%PDF-'), 'application/pdf');
    expect(await next).toBeNull();
  });
});

describe('WorkerContentReader のメモリーの上限', () => {
  it('読み始めてから増えたメモリーが上限を超えたら、時間の上限を待たずにスレッドを止めて null を返す', async () => {
    const timers = new ManualTimers();
    let memory = 500;
    const reader = new WorkerContentReader({
      timeoutMs: 60_000,
      maxMemoryGrowth: 1000,
      memoryUsed: () => memory,
      timers,
      workerUrl: blockingWorker,
    });
    let result: unknown = 'reading';
    const heavy = reader.read(ascii('BLOCK'), 'application/pdf').then((r) => {
      result = r;
    });
    await timers.armed();
    // 上限ちょうどまでは読み続ける
    memory = 1500;
    timers.advance(1000);
    await Promise.resolve();
    expect(result).toBe('reading');
    memory = 1501;
    timers.advance(1000);
    await heavy;
    expect(result).toBeNull();
  });
});
