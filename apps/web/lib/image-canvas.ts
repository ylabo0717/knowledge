import type { Size } from './figure-zoom';
import { animatedImage } from './image-animation';
import {
  type Area,
  arrowPath,
  averageColor,
  framePath,
  LABEL_BASELINE,
  labelBox,
  labelsOf,
  mosaicBlocks,
  type Picture,
  pillPath,
  strokeWidth,
  visibleArea,
} from './image-edit';

/** 画像を編集して書き出す canvas の処理。編集の並びと座標の計算は lib/image-edit.ts */

/** 編集できる種類。書き出しも同じ種類にする */
const EDITABLE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];

/** JPEG と WebP の書き出しの品質。画面の写真の細い文字がにじまない高さにする */
const QUALITY = 0.92;

/** 開いた画像 */
export interface OpenedImage extends Size {
  source: HTMLImageElement;
  type: string;
}

/** 編集できないわけ。ブラウザーの canvas に載らない大きさなら、その縦横も返す */
export type OpenFailure =
  | { reason: 'unreadable' }
  | { reason: 'unsupported' }
  | { reason: 'animated' }
  | ({ reason: 'tooLarge' } & Size);

/** 添付の画像を開く。種類は URL の拡張子ではなく、API が中身で見分けたもので決める */
export async function openImage(
  url: string,
  signal: AbortSignal,
): Promise<OpenedImage | OpenFailure> {
  try {
    const response = await fetch(url, { signal });
    if (!response.ok) return { reason: 'unreadable' };
    const blob = await response.blob();
    if (!EDITABLE_TYPES.includes(blob.type)) return { reason: 'unsupported' };
    if (
      blob.type !== 'image/jpeg' &&
      animatedImage(blob.type, new Uint8Array(await blob.arrayBuffer()))
    )
      return { reason: 'animated' };
    const source = await loadImage(blob);
    // JPEG の向き（Orientation）は、縦横にも描いた結果にも効いている
    const size = { width: source.naturalWidth, height: source.naturalHeight };
    if (!fitsCanvas(size)) return { reason: 'tooLarge', ...size };
    return { source, type: blob.type, ...size };
  } catch {
    return { reason: 'unreadable' };
  }
}

/** 画素に広げる前の（縦横だけが分かった）画像。大きすぎる画像を、広げる前に断れるようにする */
async function loadImage(blob: Blob): Promise<HTMLImageElement> {
  const url = URL.createObjectURL(blob);
  try {
    return await new Promise((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = reject;
      image.src = url;
    });
  } finally {
    URL.revokeObjectURL(url);
  }
}

/**
 * この大きさの canvas に描けるか。上限はブラウザーと端末で違い、超えると誤りにならずに空のままになるので、
 * 右下の端に描いて読み戻せるかで確かめる
 */
function fitsCanvas({ width, height }: Size): boolean {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  try {
    const context = canvas.getContext('2d', { willReadFrequently: true });
    context?.fillRect(width - 1, height - 1, 1, 1);
    return context?.getImageData(width - 1, height - 1, 1, 1).data[3] === 255;
  } catch {
    return false;
  } finally {
    // 確かめるだけの大きなメモリーをすぐに手放す
    canvas.width = 0;
  }
}

/** 画像と編集を、元の解像度で canvas（回したあとの画像と同じ大きさ）に描き直す。切り抜きは描かず、見せる側と書き出しで行う */
export function drawEdits(
  canvas: HTMLCanvasElement,
  image: OpenedImage,
  picture: Picture,
  colors: { line: string; text: string },
): void {
  // モザイクで画素を何度も読むので、読みやすい置き場にする
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (context === null) return;
  const { width, height, turns, marks } = picture;
  const visible = visibleArea(picture);
  const stroke = strokeWidth(visible);
  const fillPath = (path: string) => {
    context.fillStyle = colors.line;
    context.fill(new Path2D(path), 'evenodd');
  };
  context.clearRect(0, 0, width, height);
  context.save();
  context.translate(turns === 1 || turns === 2 ? width : 0, turns >= 2 ? height : 0);
  context.rotate((turns * Math.PI) / 2);
  context.drawImage(image.source, 0, 0);
  context.restore();
  for (const mark of marks) {
    switch (mark.tool) {
      case 'crop':
        break;
      case 'mosaic':
        for (const block of mosaicBlocks(picture, mark.area)) fillAverage(context, block);
        break;
      case 'rect':
        fillPath(framePath(mark.area, stroke));
        break;
      case 'arrow':
        fillPath(arrowPath(mark.from, mark.to, stroke));
        break;
      case 'label': {
        const box = labelBox(mark, visible);
        fillPath(pillPath(box));
        context.fillStyle = colors.text;
        context.font = labelFont(canvas, box.font);
        context.textAlign = 'center';
        context.fillText(
          mark.text,
          mark.at.x,
          mark.at.y + box.font * LABEL_BASELINE,
          box.width - box.font * 0.6,
        );
      }
    }
  }
}

const labelFont = (canvas: HTMLCanvasElement, size: number) =>
  `700 ${size}px ${getComputedStyle(canvas).fontFamily}`;

/** 印の文字のフォントを読み、描き直すものがあれば true。画面のフォントは使う文字の分だけを読むので、描いたあとに届くことがある */
export async function loadLabelFont(
  canvas: HTMLCanvasElement,
  marks: Picture['marks'],
): Promise<boolean> {
  const text = labelsOf(marks)
    .map((label) => label.text)
    .join('');
  if (text === '') return false;
  try {
    return (await document.fonts.load(labelFont(canvas, 16), text)).length > 0;
  } catch {
    // 読めなければ、端末のフォントで描いたままにする
    return false;
  }
}

function fillAverage(context: CanvasRenderingContext2D, { x, y, width, height }: Area): void {
  const { red, green, blue, alpha } = averageColor(context.getImageData(x, y, width, height).data);
  // 透けた色を重ねると元の画素が下に残るので、先に消す
  context.clearRect(x, y, width, height);
  context.fillStyle = `rgb(${red} ${green} ${blue} / ${alpha})`;
  context.fillRect(x, y, width, height);
}

/**
 * 描き終えた canvas から area を切り抜いて、元と同じ種類の画像にする。描き直した画素だけなので、元の画素もメタデータも入らない。
 * ブラウザーがその種類を書き出せなければ（Safari の WebP）PNG になる。できなければ null
 */
export async function exportImage(
  canvas: HTMLCanvasElement,
  area: Area,
  type: string,
): Promise<Blob | null> {
  const output = document.createElement('canvas');
  output.width = area.width;
  output.height = area.height;
  output
    .getContext('2d')
    ?.drawImage(canvas, area.x, area.y, area.width, area.height, 0, 0, area.width, area.height);
  return new Promise((resolve) => output.toBlob(resolve, type, QUALITY));
}
