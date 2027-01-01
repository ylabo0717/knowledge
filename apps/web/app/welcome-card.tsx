'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { Button } from '../components/ui/button';
import { InfoIcon, XIcon } from '../components/ui/icons';
import { HELP_PATH } from '../lib/help';
import { markSiteGuideSeen, siteGuideSeen } from '../lib/site-guide-seen';
import { linkButton, noticeBox, textLink } from './styles';

/**
 * 初めて使う人を「このサイトについて」へ案内する、トップのカード。案内を開くか、閉じると消え、そのあとはメニューから開ける。
 * まだ見ていない人にだけ描く（page.tsx）
 */
export function WelcomeCard() {
  const t = useTranslations('WelcomeCard');
  const seen = useSyncExternalStore(siteGuideSeen.subscribe, siteGuideSeen.get, () => false);
  if (seen) return null;
  return (
    <section aria-labelledby="welcome-card" className={`${noticeBox} mb-4`}>
      <div className="flex items-start justify-between gap-2">
        <h2 id="welcome-card" className="m-0 text-lead">
          {t('title')}
        </h2>
        <Button
          tone="ghost"
          size="icon"
          aria-label={t('close')}
          className="-my-1 -mr-2"
          onClick={({ currentTarget }) => {
            // 押したボタンごと消えるので、フォーカスをすぐ上の切り替えへ移す
            currentTarget
              .closest('main')
              ?.querySelector<HTMLElement>('nav [aria-current="page"]')
              ?.focus({ preventScroll: true });
            markSiteGuideSeen();
          }}
        >
          <XIcon />
        </Button>
      </div>
      <p className="mt-1 mb-3 text-balance">{t('body')}</p>
      <p className="m-0 flex flex-wrap items-center gap-x-4 gap-y-2">
        <Link href="/about" className={linkButton('primary', 'small')}>
          <InfoIcon />
          {t('read')}
        </Link>
        <Link href={HELP_PATH} className={textLink}>
          {t('help')}
        </Link>
      </p>
    </section>
  );
}
