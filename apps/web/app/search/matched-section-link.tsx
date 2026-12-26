'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { MouseEvent } from 'react';
import { opensInThisTab } from '../../lib/same-tab-click';
import { SEARCH_ORIGIN_KEY, type SearchOrigin, sectionLinkPath } from '../../lib/section-link';

/**
 * 検索の結果の「該当箇所へ」。一致したところを含む節への最新のこの節のリンク（/notes/{ID}?revision=&heading=）で、
 * 題のリンク（記事の先頭へ）とは別に置く。見出しからコピーしたリンクと同じく、着いた画面が版を比べてから節へ移る（SectionLinkLanding）。
 * 同じタブで移るときは、検索した言葉と検索の結果のページをタブに残し（URL には入れない）、版が変わっていれば読む画面が
 * 一致を確かめ直せるようにする。新しいタブで開いたときは、ふつうの最新のこの節のリンクとして開く
 */
export function MatchedSectionLink({
  origin,
  text,
}: {
  origin: SearchOrigin;
  /** 節の見出しの文字 */
  text: string;
}) {
  const t = useTranslations('MatchedSection');
  const remember = (event: MouseEvent<HTMLAnchorElement>) => {
    if (!opensInThisTab(event)) return;
    try {
      sessionStorage.setItem(SEARCH_ORIGIN_KEY, JSON.stringify(origin));
    } catch {
      // 残せなければ、ふつうの最新のこの節のリンクとして移る
    }
  };
  return (
    <Link href={sectionLinkPath(origin.id, origin)} onClick={remember}>
      {text.trim() === '' ? t('go') : t('goTo', { text })}
    </Link>
  );
}
