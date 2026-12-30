import type { EditorState } from '@codemirror/state';
import { treeIfReady } from './syntax-tree';

/** 本文にある画像の URL の場所。from〜to が URL の文字 */
export interface BodyImage {
  from: number;
  to: number;
  url: string;
}

/** 本文の from〜to にある画像のうち、URL が pattern に合うもの。at は画像の記法の終わり（編集のボタンを置く場所） */
export function bodyImages(state: EditorState, from: number, to: number, pattern: RegExp) {
  const found: (BodyImage & { at: number })[] = [];
  treeIfReady(state, to)?.iterate({
    from,
    to,
    enter(node) {
      if (node.name !== 'Image') return;
      const link = node.node.getChild('URL');
      if (link === null) return;
      const url = state.sliceDoc(link.from, link.to);
      if (pattern.test(url)) found.push({ at: node.to, from: link.from, to: link.to, url });
    },
  });
  return found;
}

/** 本文の画像の URL のうち、編集できるもの。GIF は動きが失われ、SVG は図なので対象にしない */
const PHOTO_URL = /^\/files\/[^/]+\/[^/?#]+\.(?:png|jpe?g|webp)$/i;

/** 本文の from〜to にある、編集できる画像 */
export const photoImages = (state: EditorState, from: number, to: number) =>
  bodyImages(state, from, to, PHOTO_URL);

/** 保存時の attachmentIdsIn と同じく、リンクやコード中でも /files/{ID}/ があれば元画像を参照する。 */
export function originalPhotoLocations(doc: string, originals: readonly string[]): number[] {
  const paths = new Set(originals.map((url) => url.slice(0, url.lastIndexOf('/')).toLowerCase()));
  const found: number[] = [];
  for (const match of doc.matchAll(/\/files\/[0-9a-f-]+(?=\/)/gi)) {
    if (paths.has(match[0].toLowerCase())) found.push(match.index);
  }
  return found;
}

export const nextPhotoLocation = (locations: readonly number[], caret: number): number | null =>
  locations.find((at) => at > caret) ?? locations[0] ?? null;
