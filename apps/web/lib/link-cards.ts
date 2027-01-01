import { safe } from '@orpc/client';
import type { ApiClient, LinkCard } from './api';
import { escapeHtml } from './file-cards';

/**
 * 本文の外のサイトのリンクのカード。公開時の変換（packages/markdown）は印 <p class="link-card-slot"><a href="URL">URL</a></p> だけを書き、
 * 題・説明・画像はサーバーが公開のあとに相手のページから読むので、画面が読むときに埋める。画像も自分のサーバーから出し、
 * 読む人のブラウザーを相手のサイトにつながない
 */
const SLOT = /<p class="link-card-slot"><a href="([^"]*)">[^<]*<\/a><\/p>/g;

/** 横に長い画像は右端いっぱいに出し、ほか（正方形のアイコンなど）は切らずに小さく出す */
const isWide = ({ width, height }: { width: number; height: number }) => width >= height * 1.3;

/** 読めたページ（cards）の印をカードにする。ない印（まだ読んでいない・読めなかった・止めてある）は URL のリンクのまま残す */
export function fillLinkCards(html: string, cards: readonly LinkCard[]): string {
  const byUrl = new Map(cards.map((card) => [card.url, card]));
  return html.replace(SLOT, (slot, href: string) => {
    const [url = ''] = href.replaceAll('&#x26;', '&').split('#', 1);
    const card = byUrl.get(url);
    if (card === undefined) return slot;
    const { title, description, image } = card;
    return (
      `<p class="link-card-slot"><a class="link-card" href="${href}"><span class="link-card-text">` +
      `<span class="link-card-title">${escapeHtml(title)}</span>` +
      (description === null
        ? ''
        : `<span class="link-card-description">${escapeHtml(description)}</span>`) +
      `<span class="link-card-site">${escapeHtml(new URL(url).host)}</span></span>` +
      (image === null
        ? ''
        : `<img class="${isWide(image) ? 'link-card-image' : 'link-card-icon'}" src="${escapeHtml(image.url)}" alt="" ` +
          `width="${image.width}" height="${image.height}" loading="lazy">`) +
      '</a></p>'
    );
  });
}

/** ノートの公開中の版の html に、外のサイトのリンクのカードを埋める。印がなければ取りに行かず、取れなければリンクのまま見せる */
export async function withLinkCards(
  html: string,
  notes: Pick<ApiClient['notes'], 'linkCards'>,
  id: string,
): Promise<string> {
  if (html.search(SLOT) === -1) return html;
  const { data } = await safe(notes.linkCards({ id }));
  return fillLinkCards(html, data?.cards ?? []);
}
