import { decodedFilename } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import { escapeHtml, FILE_CARD_MAX } from './file-cards';

/**
 * 本文の HTML が src・href で使うファイル（/files/{ID}/{名前}）。公開時の変換とプレビューが書く URL の形だけを見る
 */
const FILE_REF = /(?:src|href)="\/files\/([0-9a-f-]{36})\/([^"?#]+)"/g;

/** 本文が使っているのに、読む人が読めないファイル。name は本文に書いた URL のファイル名を戻したもの */
export interface UnavailableFile {
  id: string;
  name: string;
}

/**
 * 本文が使うファイルのうち、読む人が読めないもの（find が ATTACHMENT_NOT_FOUND で断ったもの）を出現順に返す。
 * ほかのノートから使ったファイルの元が非公開・削除になったときなどに、書いた人に差し替えか削除を案内するのに使う。
 * API は読めないファイルとないファイルを区別しないので、ここでも区別しない。通信の失敗などほかのエラーは数えない。
 * カードと同じく、確かめるのは先頭の FILE_CARD_MAX 件まで
 */
export async function unavailableFiles(
  html: string,
  find: (id: string) => Promise<unknown>,
): Promise<UnavailableFile[]> {
  const files = new Map<string, string>();
  for (const [, id = '', name = ''] of html.matchAll(FILE_REF)) {
    if (!files.has(id)) files.set(id, decodedFilename(name));
  }
  const checked = await Promise.all(
    [...files].slice(0, FILE_CARD_MAX).map(async ([id, name]) => {
      try {
        await find(id);
        return null;
      } catch (error) {
        return error instanceof ORPCError && error.code === 'ATTACHMENT_NOT_FOUND'
          ? { id, name }
          : null;
      }
    }),
  );
  return checked.filter((file) => file !== null);
}

/**
 * 本文の画像の要素。公開時の変換が書く形（属性の値はどれも " で囲み、中の " は逃がしてある）だけを見る。
 * 属性の値には > がそのまま入る（alt の「a > b」など）ので、属性ごとに読んで要素の終わりを決める
 */
const IMAGE = /<img((?:\s+[a-z-]+(?:="[^"]*")?)*)\s*\/?>/g;
const FILE_SRC = /\ssrc="(\/files\/([0-9a-f-]{36})\/[^"]*)"/;

/**
 * 読めない添付（unavailableFiles の結果）を使う画像を、「表示できない画像」の印に置き換える。
 * 書いた人の端末は、添付の元が非公開になる前に開いた画像を覚えていて表示できてしまうので、
 * 読む人に見えない画像だと本文の位置で分かるようにし、拡大も出さない（印は画像ではないので拡大のボタンが付かない）
 */
export function markUnavailableImages(
  html: string,
  unavailable: readonly UnavailableFile[],
  t: Words<'BodyCards'>,
  locale: Locale,
): string {
  if (unavailable.length === 0) return html;
  const names = new Map(unavailable.map((file) => [file.id, file.name]));
  return html.replace(IMAGE, (img, attrs: string) => {
    const src = FILE_SRC.exec(attrs);
    const name = names.get(src?.[2] ?? '');
    if (src === null || name === undefined) return img;
    // 元の src（逃がした形のまま）は、横に並べたときに原稿の画像と対応づけるために残す
    return `<span class="unavailable-image" lang="${locale}" data-src="${src[1]}" role="img" aria-label="${escapeHtml(t('unavailableImageLabel', { name }))}">${escapeHtml(t('unavailableImage', { name }))}</span>`;
  });
}
