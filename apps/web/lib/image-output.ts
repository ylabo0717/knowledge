import type { Size } from './figure-zoom';
import type { EditHistory } from './image-edit';

/** 編集した画像を書き出すときの大きさと形式 */

interface Format {
  /** 画面に出す名前 */
  label: string;
  /** ファイルの拡張子。初めのものを付ける */
  extensions: readonly [string, ...string[]];
  /** 画面に出す説明（BodyEditor.photo.output.about） */
  about: 'png' | 'jpeg' | 'other';
  /** ノートに入れて、あとから編集し直せるか。API が画像として受け取らないものは、ファイルに保存するだけにする */
  forNotes: boolean;
}

/** 選べる形式 */
export const FORMATS = {
  'image/png': { label: 'PNG', extensions: ['png'], about: 'png', forNotes: true },
  'image/jpeg': {
    label: 'JPEG',
    extensions: ['jpg', 'jpeg', 'jfif', 'jpe', 'pjpeg', 'pjp'],
    about: 'jpeg',
    forNotes: true,
  },
  'image/webp': { label: 'WebP', extensions: ['webp'], about: 'other', forNotes: true },
  'image/avif': { label: 'AVIF', extensions: ['avif'], about: 'other', forNotes: false },
} as const satisfies Record<string, Format>;
export type OutputType = keyof typeof FORMATS;
export const outputTypes = Object.keys(FORMATS) as OutputType[];

/** 編集を始められる種類か */
export const isEditable = (type: string) =>
  outputTypes.some((one) => one === type && FORMATS[one].forNotes);

/** もとの画像の名前を引き継ぐ。画像の拡張子が書き出す形式のものでなければ替える。名前の途中の「.」から後ろは残す */
export function editedFilename(name: string, type: OutputType): string {
  const extension = /\.([^.]*)$/.exec(name)?.[1]?.toLowerCase() ?? '';
  const has = (one: OutputType) =>
    (FORMATS[one].extensions as readonly string[]).includes(extension);
  if (has(type)) return name;
  const base = outputTypes.some(has) ? name.slice(0, -extension.length - 1) : name;
  return `${base}.${FORMATS[type].extensions[0]}`;
}

/** 選べる縮尺（%）。拡大しても細かくはならず、容量だけが増えるので、縮めるものだけにする */
export const SCALES = ['100', '75', '50', '25'] as const;
export type Scale = (typeof SCALES)[number];

export interface Output {
  scale: Scale;
  type: OutputType;
}

/** 確定していない編集と、書き出す大きさと形式。編集は sourceId の画像に重ねたもので、ほかの画像には重ねられない */
export interface PhotoDraft extends EditHistory {
  sourceId: string;
  output: Output;
}

/** 縮めたあとの大きさ。細長い画像でも、なくならないようにする */
export function scaledSize({ width, height }: Size, scale: Scale): Size {
  const part = (length: number) => Math.max(1, Math.round((length * Number(scale)) / 100));
  return { width: part(width), height: part(height) };
}
