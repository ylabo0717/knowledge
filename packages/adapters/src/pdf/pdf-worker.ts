import { readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { parentPort } from 'node:worker_threads';
import { createCanvas, GlobalFonts } from '@napi-rs/canvas';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/**
 * worker スレッドで動く、PDF を読む本体。WorkerContentReader（pdf.ts）が 1 件ごとに起動し、PDF の中身を送ると
 * ページ数・すべてのページのテキスト・1 ページ目を描いた WebP を返す。読めなければ null を返す。
 * PDF の中のスクリプトは pdfjs-dist が動かさない（ビューアのスクリプトの仕組みを使わない）。
 * Node が型を取り除いてそのまま読むので、TypeScript だけの書き方（enum など）は使わない
 */

/** 表紙の幅（ピクセル）。読む画面のカードに出す大きさの 2 倍 */
const COVER_WIDTH = 480;
/** 表紙の高さの上限（幅の 2 倍） */
const COVER_MAX_HEIGHT = COVER_WIDTH * 2;
/** 表紙の WebP の質 */
const COVER_QUALITY = 80;
/**
 * 表紙に描く画像 1 枚の画素数の上限。A4 を 600dpi で読み取った画像（約 3500 万画素）までを描く。
 * 超えた画像は展開せず、そこを白く残してほかを読む（読むのをすべてやめない）
 */
const MAX_IMAGE_PIXELS = 50_000_000;

const { resolve } = createRequire(import.meta.url);
const pdfjsDir = dirname(resolve('pdfjs-dist/package.json'));

/**
 * PDF に埋め込まれていない文字を表紙に描くフォント。本番のイメージにはフォントがなく、同梱しないと文字が白く抜ける。
 * 画面と同じ Noto Sans JP で、字の範囲ごとに分かれたファイルを 1 つの名前に登録する
 */
const FALLBACK_FONT = 'Noto Sans JP';
// 登録はプロセスで共有され、次のスレッドにも残る
if (!GlobalFonts.has(FALLBACK_FONT)) {
  const dir = join(dirname(resolve('@fontsource-variable/noto-sans-jp/package.json')), 'files');
  for (const file of readdirSync(dir)) {
    GlobalFonts.registerFromPath(join(dir, file), FALLBACK_FONT);
  }
}

// PDF.js は埋め込まれていない文字を、総称のフォント（sans-serif など）で描く。総称には登録したフォントを割り当てられない
// （別名にできるのは分かれたファイルの 1 つだけ）ので、font に入れるときに読み替える。PDF.js が中で作るキャンバスにも効くよう、元の型で替える
const contextType = Object.getPrototypeOf(createCanvas(1, 1).getContext('2d'));
const font = Object.getOwnPropertyDescriptor(contextType, 'font');
Object.defineProperty(contextType, 'font', {
  ...font,
  set(value: string) {
    font?.set?.call(this, value.replace(/(sans-serif|serif|monospace)$/, `"${FALLBACK_FONT}"`));
  },
});

const port = parentPort;
if (port === null) throw new Error('worker スレッドとして起動してください');
port.on('message', async (bytes: Uint8Array) => {
  try {
    const task = getDocument({
      data: bytes,
      // 埋め込んでいない日本語のフォントと標準のフォントを、pdfjs-dist に入っている表で読む
      cMapUrl: `${join(pdfjsDir, 'cmaps')}/`,
      cMapPacked: true,
      standardFontDataUrl: `${join(pdfjsDir, 'standard_fonts')}/`,
      wasmUrl: `${join(pdfjsDir, 'wasm')}/`,
      maxImageSize: MAX_IMAGE_PIXELS,
      verbosity: 0,
    });
    const doc = await task.promise;
    const pages: string[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const content = await page.getTextContent();
      pages.push(
        content.items
          .map((item) => ('str' in item ? item.str + (item.hasEOL ? '\n' : '') : ''))
          .join('')
          // NUL（U+0000）は文字ではなく、PostgreSQL の text にも入らない（入れると保存が失敗する）ので除く
          .replaceAll('\u0000', '')
          .trim(),
      );
      page.cleanup();
    }
    const first = await doc.getPage(1);
    const viewport = first.getViewport({
      scale: COVER_WIDTH / first.getViewport({ scale: 1 }).width,
    });
    // 縦長のページ（レシート、1 枚の長い図など）は上から COVER_MAX_HEIGHT までを表紙にする。
    // WebP の高さには上限（16383）があり、カードにも長すぎる表紙は要らない
    const canvas = createCanvas(
      Math.round(viewport.width),
      Math.max(1, Math.min(Math.round(viewport.height), COVER_MAX_HEIGHT)),
    );
    const context = canvas.getContext('2d');
    // 透明な所は紙の白にする
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await first.render({
      canvas: canvas as unknown as HTMLCanvasElement,
      canvasContext: context as never,
      viewport,
    }).promise;
    const cover = new Uint8Array(await canvas.encode('webp', COVER_QUALITY));
    await task.destroy();
    port.postMessage({
      text: pages.join('\n\n'),
      pdf: {
        pageCount: pages.length,
        cover: { bytes: cover, width: canvas.width, height: canvas.height },
      },
    });
  } catch {
    // 壊れている・暗号化されている PDF は読めない
    port.postMessage(null);
  }
});
port.postMessage('ready');
