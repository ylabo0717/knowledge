import type { LinkPreview } from './api';
import type { NoteWords } from './note-display';

/**
 * 本文のノートのカード（行に URL だけを書いたノートへのリンク）。
 * 公開時の変換（packages/markdown）は印 <p class="note-card-slot"><a href="/notes/{ID}">URL</a></p> だけを書き、
 * 題・書いた人・日時は、読む人ごとに読めるかが違ってあとから変わるので、画面が読むときに埋める
 */

/** カードに出すノートの中身 */
export type NoteCard = Pick<LinkPreview, 'title' | 'updatedAt' | 'visibility' | 'status'> & {
  author: Pick<LinkPreview['author'], 'displayName' | 'disabled'>;
};

const SLOT = /<p class="note-card-slot"><a href="\/notes\/([0-9a-f-]{36})">[^<]*<\/a><\/p>/g;

/** 1 つの本文で埋めるカードの数の上限。本文にいくら印を並べても、1 回の表示で取るノートの数を抑える */
export const NOTE_CARD_MAX = 30;

/** 本文のカードの印のノート ID（重複なし、出現順）。先頭の NOTE_CARD_MAX 件まで */
export function noteCardIds(html: string): string[] {
  return [...new Set([...html.matchAll(SLOT)].map((m) => m[1] ?? ''))].slice(0, NOTE_CARD_MAX);
}

const escapeHtml = (text: string): string =>
  text.replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c,
  );

/**
 * 読めたノート（cards）の印をカードにする。取れなかった印（読めない・取得の失敗・上限を超えた分）は URL のリンクのまま残し、
 * カード 1 枚のために画面を落とさない。cards にほかの本文のノートがあっても、上限は本文ごとに守る
 */
export function fillNoteCards(
  html: string,
  cards: ReadonlyMap<string, NoteCard>,
  { t, locale, authorName, displayTitle, formatDateTime }: NoteWords,
): string {
  const ids = new Set(noteCardIds(html));
  return html.replace(SLOT, (slot, id: string) => {
    const card = ids.has(id) ? cards.get(id) : undefined;
    if (card === undefined) return slot;
    // 非公開のノートと指定した人だけのノートは、読める人にだけカードになり、ほかの人には URL のまま見えることを、書いた人に知らせる
    const meta = [
      authorName(card.author),
      formatDateTime(card.updatedAt),
      ...(card.visibility !== 'public' ? [t(card.visibility)] : []),
      ...(card.status === 'outdated' ? [t('outdated')] : []),
    ].join(' · ');
    return (
      `<p class="note-card-slot"><a class="note-card" href="/notes/${id}">` +
      `<span class="note-card-title">${escapeHtml(displayTitle(card.title))}</span>` +
      `<span class="note-card-meta" lang="${locale}">${escapeHtml(meta)}</span></a></p>`
    );
  });
}
