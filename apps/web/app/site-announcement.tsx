'use client';

import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useId, useSyncExternalStore } from 'react';
import { Button } from '../components/ui/button';
import { XIcon } from '../components/ui/icons';
import { type ReaderAnnouncement, siteAnnouncement, splitUrls } from '../lib/announcement';
import { useAnnouncementExpired } from '../lib/use-announcement-expired';
import { whileVisible } from '../lib/visible-time';
import { WITHOUT_LOGIN } from '../lib/without-login';
import { cornerNotice } from './corner-alert';
import { noticeBox, textLink } from './styles';

/** 画面が見えている間、お知らせを読み直す間隔 */
export const REREAD_MS = 5 * 60_000;

/**
 * 管理者が全員に出すお知らせを、どの画面でも右下に出す。閉じると、文の変更か再掲載まで、閉じた人にはこの端末では出さない。
 * あとから届くので、本文をずらさないよう、画面の上に差し込まずに浮かべる
 */
export function SiteAnnouncement() {
  const announcement = useSyncExternalStore(
    siteAnnouncement.subscribe,
    siteAnnouncement.get,
    () => null,
  );
  useEffect(() => whileVisible(document, REREAD_MS, siteAnnouncement.reread), []);
  const expired = useAnnouncementExpired(announcement?.expiresAt);
  return announcement === null || expired ? null : <Notice announcement={announcement} />;
}

/** お知らせがあるとき（ブラウザーの中）だけ描く。レイアウトの事前描画で usePathname を読むと、事前描画が止まるため */
function Notice({ announcement }: { announcement: ReaderAnnouncement }) {
  const t = useTranslations('SiteAnnouncement');
  const scope = useId();
  // 停止の予定などを、ログインしていない人に見せない
  if (WITHOUT_LOGIN.includes(usePathname())) return null;
  return (
    <section
      aria-label={t('label')}
      className={`${cornerNotice} ${noticeBox} flex max-h-[50dvh] gap-2`}
    >
      <div className="min-w-0 flex-1 overflow-y-auto">
        <p role="status" className="wrap-anywhere m-0 whitespace-pre-wrap">
          {splitUrls(announcement.message).map((part, i) =>
            i % 2 === 1 ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: 文が変わらない限り、並びは変わらない
              <a key={i} href={part} className={textLink}>
                {part}
              </a>
            ) : (
              part
            ),
          )}
        </p>
        <p id={scope} className="m-0 mt-1 text-muted">
          {t('scope')}
        </p>
      </div>
      <Button
        tone="ghost"
        size="icon"
        aria-label={t('close')}
        aria-describedby={scope}
        className="-my-2 -mr-3 shrink-0 self-start"
        onClick={() => siteAnnouncement.close(announcement)}
      >
        <XIcon />
      </Button>
    </section>
  );
}
