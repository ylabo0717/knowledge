'use client';

import { useTranslations } from 'next-intl';
import { isPlainClick, showOnHeadingLink } from '../../../lib/copy-feedback';
import { sectionLinkPath } from '../../../lib/section-link';
import { CopyOnClick } from '../../copy-on-click';

/**
 * 本文の見出しの左のリンクのアイコン（公開するときの変換が付けた a.heading-anchor）を押すと、その節のリンクを 1 回でクリップボードに写す。
 * 写すのは最新のこの節のリンクで、いつも最新の公開版のその節を開き、あとで書き直されたら開いた人に知らせる（版の番号を添える）。
 * 結果は押したアイコンの右に少しの間出す（data-copied）
 */
export function HeadingLinks({
  id,
  revision,
}: {
  id: string;
  /** いま出している公開中の版の番号 */
  revision: number;
}) {
  const t = useTranslations('HeadingLinks');
  const pressed = (event: MouseEvent) => {
    const link =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>('.note-body[data-heading-links] a.heading-anchor')
        : null;
    const anchor = link?.getAttribute('href')?.replace(/^#/, '');
    if (!link || !anchor || !isPlainClick(event)) return null;
    event.preventDefault();
    const url = `${window.location.origin}${sectionLinkPath(id, { revision, heading: anchor })}`;
    return { target: link, copy: () => navigator.clipboard.writeText(url) };
  };
  return (
    <CopyOnClick
      pressed={pressed}
      show={showOnHeadingLink}
      copied={t('copied')}
      failed={t('failed')}
    />
  );
}
