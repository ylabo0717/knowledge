import type { PDFDocumentProxy, PDFPageProxy, PDFWorker, RenderTask } from 'pdfjs-dist';

/**
 * ブラウザーで PDF を開いて描く（PDF.js。ジョブ処理の読み取りと同じ pdfjs-dist）。ビューア（/attachments/{ID}）と、本文の中でめくる資料で使う。
 * PDF.js は大きいので、開くときに初めて読み込む。PDF の中の JavaScript は動かさない
 */

/**
 * PDF.js が PDF に足りないものを読みに来る先（public/pdfjs/、scripts/copy-pdfjs-assets.mjs が写す）。
 * 埋め込まれていない文字の対応表と標準のフォント、画像の復号器、色の定義。
 * wasm は CSP（'wasm-unsafe-eval' を許していない）で動かせないので、PDF.js は同じ場所の JavaScript の代わりを読む
 */
const ASSETS = {
  cMapUrl: '/pdfjs/cmaps/',
  standardFontDataUrl: '/pdfjs/standard_fonts/',
  wasmUrl: '/pdfjs/wasm/',
  iccUrl: '/pdfjs/iccs/',
};

let thread: PDFWorker | null = null;

/**
 * 開いている PDF のすべてで 1 つのスレッドを使う。getDocument に渡さずに GlobalWorkerOptions.workerPort で共有すると、
 * PDF.js は 1 つを閉じたときにスレッドとのやり取りまで片付け、開いているほかの PDF が描けなくなる
 */
function sharedThread({ PDFWorker }: typeof import('pdfjs-dist')): PDFWorker {
  if (thread !== null) return thread;
  const port = new Worker(new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url), {
    type: 'module',
  });
  thread = PDFWorker.create({ port });
  // 動き出すと、まず知らせ（ready）を送ってくる。それより前のエラーは、プログラムを読み込めなかったもの。次に開くときに作り直す
  const started = new AbortController();
  port.addEventListener('message', () => started.abort(), { signal: started.signal });
  port.addEventListener(
    'error',
    () => {
      thread = null;
    },
    { signal: started.signal },
  );
  return thread;
}

/** url の PDF を開く。signal で、開くのも描くのもやめて片付ける */
export async function openPdf(url: string, signal: AbortSignal): Promise<PDFDocumentProxy> {
  const pdfjs = await import('pdfjs-dist');
  signal.throwIfAborted();
  const worker = sharedThread(pdfjs);
  const task = pdfjs.getDocument({ url, ...ASSETS, worker });
  signal.addEventListener('abort', () => void task.destroy());
  return new Promise((resolve, reject) => {
    task.promise.then(resolve, reject);
    // スレッドのプログラムを読み込めないと、PDF.js は返事を待ち続ける
    worker.port.addEventListener('error', reject, { signal });
  });
}

/**
 * page を、幅 width と高さ height（画面の画素。height を渡さなければ幅だけ）に収まる大きさで描く canvas。
 * 中身は draw を呼んだときに描く。呼ぶ側は画面の画素の細かさに合わせた大きさを渡し、CSS で枠に縮める（高精細の画面でもにじませない）
 */
export function pageCanvas(
  page: PDFPageProxy,
  { width, height = Number.POSITIVE_INFINITY }: { width: number; height?: number },
): { canvas: HTMLCanvasElement; draw: () => RenderTask } {
  const natural = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({
    scale: Math.min(width / natural.width, height / natural.height),
  });
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(viewport.width);
  canvas.height = Math.round(viewport.height);
  return { canvas, draw: () => page.render({ canvas, viewport }) };
}
