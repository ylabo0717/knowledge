'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { copyFeedback, isPlainClick, showOnHeadingLink } from '../../../lib/copy-feedback';
import { sectionLinkPath } from '../../../lib/section-link';

/** 押したリンクに「リンクをコピーしました」（できなければ「コピーできませんでした」）を出しておく時間 */
const COPIED_MS = 2_000;

/**
 * 本文の見出しの左のリンクのアイコン（公開するときの変換が付けた a.heading-anchor）を押すと、その節のリンクを 1 回でクリップボードに写す。
 * 写すのは最新のこの節のリンクで、いつも最新の公開版のその節を開き、あとで書き直されたら開いた人に知らせる（版の番号を添える）。
 * 結果は押したアイコンの右に少しの間出し（data-copied）、見えない live 領域で読み上げる。
 * 本文は変換済みの HTML なので、見出しごとに付けず、ページで押されたリンクを見る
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
  /** 読み上げる文字と、出した回数（同じ文字が続いても読み上げ直すための key） */
  const [message, setMessage] = useState({ text: '', count: 0 });
  useEffect(() => {
    const show = copyFeedback(
      COPIED_MS,
      (text) => setMessage((previous) => ({ text, count: previous.count + 1 })),
      showOnHeadingLink,
      { copied: t('copied'), failed: t('failed') },
    );
    const onClick = async (event: MouseEvent) => {
      const link =
        event.target instanceof Element
          ? event.target.closest<HTMLElement>('.note-body[data-heading-links] a.heading-anchor')
          : null;
      const anchor = link?.getAttribute('href')?.replace(/^#/, '');
      if (!link || !anchor || !isPlainClick(event)) return;
      event.preventDefault();
      const url = `${window.location.origin}${sectionLinkPath(id, { revision, heading: anchor })}`;
      let copied = true;
      try {
        await navigator.clipboard.writeText(url);
      } catch {
        copied = false;
      }
      show(link, copied);
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, [id, revision, t]);
  return (
    <p role="status" className="sr-only">
      <span key={message.count}>{message.text}</span>
    </p>
  );
}
