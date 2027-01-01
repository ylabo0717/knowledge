import { parentPort, workerData } from 'node:worker_threads';
import { createCanvas, loadImage } from '@napi-rs/canvas';

/**
 * worker スレッドで動く、写真を小さくする本体。WorkerContentReader（pdf.ts）が 1 枚ごとに、描く幅（workerData）を渡して起動し、
 * 中身を送ると、その幅の WebP と縦横を返す。描けなければ null を返す。Exif の向きは、読み込むときに当てて描く。
 * Node が型を取り除いてそのまま読むので、TypeScript だけの書き方（enum など）は使わない
 */

/** WebP の質。写真の傷や目盛りが読めて、本体の 1 割ほどになる */
const QUALITY = 80;
/** WebP の高さの上限（ピクセル）。超える縦長の画像は描けない */
const MAX_HEIGHT = 16383;

const port = parentPort;
if (port === null) throw new Error('worker スレッドとして起動してください');
port.on('message', async (bytes: Uint8Array) => {
  try {
    const image = await loadImage(bytes);
    const width = workerData as number;
    const height = Math.max(1, Math.round((image.height * width) / image.width));
    if (height > MAX_HEIGHT) {
      port.postMessage(null);
      return;
    }
    const canvas = createCanvas(width, height);
    const context = canvas.getContext('2d');
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, width, height);
    port.postMessage({
      bytes: new Uint8Array(await canvas.encode('webp', QUALITY)),
      width,
      height,
    });
  } catch {
    // 壊れている画像は描けない
    port.postMessage(null);
  }
});
port.postMessage('ready');
