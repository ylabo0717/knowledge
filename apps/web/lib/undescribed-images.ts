import { decodedFilename, FILE_PATH } from '@knowledge/contract';
import { imageDescription } from './file-paste';
import { bodyParser } from './markdown-syntax';

/** 説明がファイル名のままの画像。from〜to は本文の中の説明の文字、description はその文字 */
export interface UndescribedImage {
  from: number;
  to: number;
  url: string;
  description: string;
}

/** 動画も画像の書き方で入れるが、再生の操作が読み上げられるので数えない */
const IMAGE_NAME = /\.(?:png|jpe?g|gif|webp|svg)$/i;

/**
 * 本文に貼った画像のうち、説明が添付したときのファイル名のままのもの。説明を空にした画像は、読み上げなくてよい飾りなので数えない。
 * 書き手が説明として付けたファイル名（構成図.png など）とは見分けられない。知らせるだけで、公開は止めない
 */
export function undescribedImages(doc: string): UndescribedImage[] {
  if (!doc.includes('/files/')) return [];
  const found: UndescribedImage[] = [];
  bodyParser.parse(doc).iterate({
    enter({ name, node }) {
      if (name !== 'Image') return;
      const link = node.getChild('URL');
      const [open, close] = node.getChildren('LinkMark');
      if (link === null || open === undefined || close === undefined) return;
      const url = doc.slice(link.from, link.to);
      if (!FILE_PATH.test(url)) return;
      const filename = decodedFilename(url.slice(url.lastIndexOf('/') + 1));
      if (!IMAGE_NAME.test(filename)) return;
      const [from, to] = [open.to, close.from];
      const description = doc.slice(from, to).replace(/\\([!-/:-@[-`{-~])/g, '$1');
      if (description === '') return;
      if (description === filename || description === imageDescription(filename))
        found.push({ from, to, url, description });
    },
  });
  return found;
}
