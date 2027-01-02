import { IMAGE_EDITING_MAX_LENGTH, type ImageEditing } from '@knowledge/contract';
import { browserApi } from './api';
import { type OpenedImage, type OpenFailure, openImage } from './image-canvas';
import type { ImageEdit } from './image-edit';
import type { Output } from './image-output';

/** 編集を開いた画像。saved は、前に編集して保存したときの編集で、なければ null（ふつうの画像として編集する） */
export interface OpenedPhoto {
  image: OpenedImage;
  sourceId: string;
  saved: ImageEditing | null;
}

const fileId = (url: string) => url.split('/')[2] ?? '';

/**
 * 本文の画像を編集のために開く。自分が編集して保存した画像なら、もとの画像と編集を開き、注釈を 1 つずつ直せるようにする。
 * 編集を読めないか、もとの画像を開けなければ、見えているとおりの画像を開く。
 * draftOn は、確定していない編集を重ねた画像の ID で、なければ null。あれば、必ずその画像を開く。見えているとおりの画像に
 * 重ねた編集をもとの画像に重ねると、ぼかしや切り抜きが外れ、逆なら二重にかかるので、開けなければ開けないわけを返す
 */
export async function openPhoto(
  url: string,
  draftOn: string | null,
  signal: AbortSignal,
): Promise<OpenedPhoto | OpenFailure> {
  const read = browserApi.attachments.editing({ id: fileId(url) }, { signal }).then(
    (found) => found.editing,
    () => null,
  );
  const [flat, editing] = await Promise.all([openImage(url, signal), read]);
  const onFlat = draftOn === fileId(url);
  if (editing !== null && !onFlat) {
    const { sourceUrl, ...saved } = editing;
    const source = await openImage(sourceUrl, signal);
    if ('source' in source) return { image: source, sourceId: fileId(sourceUrl), saved };
  }
  if (draftOn !== null && !onFlat) return { reason: 'unreadable' };
  return 'source' in flat ? { image: flat, sourceId: fileId(url), saved: null } : flat;
}

/**
 * アップロードに添える、もとの画像と編集。長すぎれば添えず、次からは見えているとおりの画像を編集する。
 * 契約にない編集を送ると画像ごと断られるので、編集の型は契約から導く（image-edit.ts の ImageEdit）
 */
export function editingOf(
  sourceId: string,
  edits: readonly ImageEdit[],
  { scale, type }: Output,
): string | undefined {
  // ノートに入れられない形式
  if (type === 'image/avif') return undefined;
  const attached: ImageEditing & { sourceId: string } = {
    sourceId,
    edits: [...edits],
    scale,
    type,
  };
  const editing = JSON.stringify(attached);
  return editing.length > IMAGE_EDITING_MAX_LENGTH ? undefined : editing;
}
