import { isDefinedError, safe } from '@orpc/client';
import type { Words } from '../../i18n/words';
import { browserApi, type NoteDraft } from '../../lib/api';
import type { ApiErrorMessage } from '../../lib/api-error-message';
import { sharingFiles, withCards } from '../../lib/body-cards';
import { findLinkCards } from '../../lib/link-cards';
import type { BodyWords } from '../../lib/note-display';
import { previewFailure, type Rendered } from '../../lib/preview-updates';
import {
  markUnavailableImages,
  type UnavailableFile,
  unavailableFiles,
} from '../../lib/unavailable-files';

/**
 * プレビューに出すもの。公開するときと同じ変換で作った HTML を、読む画面と同じ見た目（.note-body）で出す。
 * unavailable は本文が使っているのに書いている人が読めない添付（差し替えか削除を案内する）。converted は変換の結果のまま（カードを埋める前）の HTML。
 * mentions は本文で呼んだ人（持ち主を除く）
 */
export interface Shown {
  html: string;
  converted: string;
  mentions: NoteDraft['readers'];
  unavailable: UnavailableFile[];
}

/**
 * 書いている本文を API で変換する（POST /preview）。変換も無害化も API が公開時と同じやり方でする。options はそのまま送る（契約の preview）
 */
export async function renderPreview(
  markdown: string,
  words: BodyWords,
  t: Words<'BodyEditor'>,
  errorMessage: ApiErrorMessage,
  options: Omit<Parameters<typeof browserApi.preview>[0], 'markdown'> = {},
): Promise<Rendered<Shown>> {
  const result = await safe(browserApi.preview({ markdown, ...options }));
  if (result.error === null) {
    const cardApi = sharingFiles(browserApi);
    // ノートとファイルのカードは読む画面と同じく、書いている人に読めるものだけを埋める。
    // 外のサイトのリンクは、書いているノートに公開してあるものだけがカードになる。書きかけの URL は、公開するまで相手のページを読まない
    const [html, unavailable] = await Promise.all([
      withCards(
        result.data.html,
        cardApi,
        words,
        options.sourceId === undefined
          ? undefined
          : findLinkCards(result.data.html, browserApi.notes, options.sourceId),
      ),
      unavailableFiles(result.data.html, (id) => cardApi.attachments.get({ id })),
    ]);
    return {
      kind: 'shown',
      value: {
        html: markUnavailableImages(html, unavailable, words.cards, words.locale),
        converted: result.data.html,
        mentions: result.data.mentions,
        unavailable,
      },
    };
  }
  return previewFailure(
    errorMessage(result.error, t('offline')),
    isDefinedError(result.error) && result.error.code === 'BODY_TOO_COMPLEX',
    t,
  );
}
