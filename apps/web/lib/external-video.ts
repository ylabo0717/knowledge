import { type ExternalVideo, externalVideo } from '@knowledge/contract';
import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import { embedAttributes, escapedAttribute, escapeHtml, unescapeAttribute } from './file-cards';

/**
 * 本文の中で再生する外部の動画（YouTube、SharePoint）。公開時の変換（packages/markdown の rehypeBareLinkSlots）は
 * 印 <p class="external-video-slot"><a href="{動画のページ}">{名前か URL}</a></p> だけを書き、画面が読むときに枠を作る。
 * 枠には再生のボタンだけを置く。外のサイトを読み込むと、誰がいつ読んだかがそのサイトに伝わるので、押すまで読み込まない（app/external-video.tsx）
 */
const SLOT = /<p class="external-video-slot"><a href="([^"]*)">([^<]*)<\/a><\/p>/g;

/** サイトの名前。製品の名前なので訳さない */
const SITE_NAMES: Record<ExternalVideo['site'], string> = {
  youtube: 'YouTube',
  sharepoint: 'SharePoint',
};

/** 印を、再生のボタンの枠にする。枠に入れる URL は、印の URL から externalVideo が組み立てたものだけにする */
export function fillExternalVideos(html: string, t: Words<'BodyCards'>, locale: Locale): string {
  return html.replace(SLOT, (slot, href: string, label: string) => {
    const video = externalVideo(unescapeAttribute(href));
    if (video === undefined) return slot;
    const site = SITE_NAMES[video.site];
    const named = label !== href;
    const name = named ? escapedAttribute(label) : escapeHtml(t('video.title', { site }));
    return (
      `<div ${embedAttributes('external-video', null)}><div class="external-video-stage">` +
      `<button type="button" class="external-video-play" lang="${locale}" data-frame-url="${escapeHtml(video.frameUrl)}" data-title="${name}">` +
      `${escapeHtml(t(`video.${video.site}`))}</button></div>` +
      `<p class="embed-meta">${named ? `<span class="embed-name">${label}</span>` : ''}` +
      `<a href="${escapeHtml(video.pageUrl)}" target="_blank" rel="noopener" lang="${locale}">${escapeHtml(t('video.open', { site }))}</a></p></div>`
    );
  });
}
