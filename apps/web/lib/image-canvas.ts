import type { Size } from './figure-zoom';
import { animatedImage } from './image-animation';
import {
  type Area,
  averageColor,
  type Blur,
  blurBlocks,
  LABEL_INK,
  type Label,
  labelBox,
  labelPath,
  linePath,
  type Picture,
  ring,
} from './image-edit';
import { isEditable, type OutputType, outputTypes } from './image-output';

/** 画像を編集して書き出す canvas の処理。編集の並びと座標の計算は lib/image-edit.ts */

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
    if (!isEditable(blob.type)) return { reason: 'unsupported' };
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
export function fitsCanvas({ width, height }: Size): boolean {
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
export function drawEdits(canvas: HTMLCanvasElement, image: OpenedImage, picture: Picture): void {
  // ぼかしで画素を何度も読むので、読みやすい置き場にする
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (context === null) return;
  const { width, height, turns, mirrored, visible, frame, photo, shapes, labels } = picture;
  // 色は globals.css の @theme の値を使う
  const style = getComputedStyle(canvas);
  const color = (name: string) => style.getPropertyValue(`--color-${name}`).trim();
  const fillPath = (path: string, name: string) => {
    context.fillStyle = color(name);
    context.fill(new Path2D(path));
  };
  context.clearRect(0, 0, width, height);
  context.save();
  // 中心で回すと、どの向きでも画像の左上が (0, 0) に来る
  context.translate(frame.x + frame.width / 2, frame.y + frame.height / 2);
  context.rotate((turns * Math.PI) / 2);
  if (mirrored) context.scale(-1, 1);
  context.drawImage(image.source, -image.width / 2, -image.height / 2);
  context.restore();
  // 画像の外を塗る。切り抜いた所に余白を足しても、切り落とした画素は出さない。ぼかしに混ざらないよう、先に塗る
  if (photo.width < visible.width || photo.height < visible.height) {
    fillPath(ring(visible, photo), 'mark-white');
  }
  // ぼかすのは画像だけにする。描いた順に重ねると、ぼかした所を指すように動かした矢印が、離したとたんに消える
  for (const shape of shapes) if (shape.tool === 'blur') blurArea(context, picture, shape);
  for (const shape of shapes) {
    if (shape.tool !== 'blur') fillPath(linePath(shape, visible), `mark-${shape.line.color}`);
  }
  context.textAlign = 'center';
  for (const label of labels) {
    const box = labelBox(label, visible);
    fillPath(labelPath(label, visible), `mark-${label.color}`);
    context.fillStyle = color(`mark-${LABEL_INK[label.color]}`);
    context.font = labelFont(canvas, box.font);
    for (const { text, baseline } of box.lines) {
      context.fillText(text, label.at.x, baseline, box.textWidth);
    }
  }
}

const labelFont = (canvas: HTMLCanvasElement, size: number) =>
  `700 ${size}px ${getComputedStyle(canvas).fontFamily}`;

/** 印の文字のフォントがまだなければ読み、描き直すものがあれば true。画面のフォントは使う文字の分だけを読むので、描いたあとに届くことがある */
export async function loadLabelFont(
  canvas: HTMLCanvasElement,
  labels: readonly Label[],
): Promise<boolean> {
  const text = labels.map((label) => label.text).join('');
  if (text === '') return false;
  const font = labelFont(canvas, 16);
  try {
    if (document.fonts.check(font, text)) return false;
    return (await document.fonts.load(font, text)).length > 0;
  } catch {
    // 読めなければ、端末のフォントで描いたままにする
    return false;
  }
}

/**
 * 範囲をぼかす。区切りごとの平均の色だけを 1 画素ずつ小さな canvas に写し、範囲いっぱいに拡大してなめらかにつなぐ。
 * 元の画素を半径で混ぜるふつうのぼかし（ctx.filter の blur など）は、混ぜ方が分かれば逆算して文字を読み戻せるので使わない。
 * ここで残るのは区切りごとの平均だけで、どう拡大しても、1 色ずつ塗るモザイクより多くのことは分からない
 */
function blurArea(context: CanvasRenderingContext2D, image: Size, { area, strength }: Blur): void {
  const { columns, rows, blocks } = blurBlocks(image, area, strength);
  const averages = document.createElement('canvas');
  averages.width = columns;
  averages.height = rows;
  // 描く先と同じく、読みやすい置き場にする
  const small = averages.getContext('2d', { willReadFrequently: true });
  blocks.forEach(({ x, y, width, height }, i) => {
    // 小さな canvas を作れなくても、元の画素は下で消えて残らない
    if (small === null) return;
    const pixels = context.getImageData(x, y, width, height).data;
    const { red, green, blue, alpha } = averageColor(pixels);
    small.fillStyle = `rgb(${red} ${green} ${blue} / ${alpha})`;
    small.fillRect(i % columns, Math.floor(i / columns), 1, 1);
  });
  const { x, y, width, height } = area;
  // 透けた色を重ねると元の画素が下に残るので、平均をすべて読んでから消す
  context.clearRect(x, y, width, height);
  context.save();
  context.imageSmoothingQuality = 'high';
  context.drawImage(averages, x, y, width, height);
  context.restore();
}

/** できなければ null。ブラウザーは、書き出せない形式や、その形式には大きすぎる画像を頼まれると、誤りにせずに PNG を返す */
const encode = (canvas: HTMLCanvasElement, type: string) =>
  new Promise<Blob | null>((resolve) =>
    canvas.toBlob((blob) => resolve(blob?.type === type ? blob : null), type, QUALITY),
  );

/** このブラウザーが書き出せる形式。小さな画像で確かめる */
export async function writableTypes(): Promise<OutputType[]> {
  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const blobs = await Promise.all(outputTypes.map((type) => encode(canvas, type)));
  return outputTypes.filter((type, i) => blobs[i] !== null);
}

/**
 * 描き終えた canvas から area を切り抜いて、size に縮めた画像にする。描き直した画素だけなので、元の画素もメタデータも入らない。
 * できなければ null
 */
export async function exportImage(
  canvas: HTMLCanvasElement,
  area: Area,
  { width, height }: Size,
  type: OutputType,
): Promise<Blob | null> {
  const output = document.createElement('canvas');
  output.width = width;
  output.height = height;
  const context = output.getContext('2d');
  if (context === null) return null;
  if (type === 'image/jpeg') {
    // JPEG には透明がなく、塗らないと黒くなる
    context.fillStyle = '#fff';
    context.fillRect(0, 0, width, height);
  }
  context.imageSmoothingQuality = 'high';
  context.drawImage(canvas, area.x, area.y, area.width, area.height, 0, 0, width, height);
  return encode(output, type);
}
