'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { Button } from '../components/ui/button';
import { BookOpenIcon, InfoIcon, XIcon } from '../components/ui/icons';
import { HELP_PATH } from '../lib/help';
import { markSiteGuideSeen, siteGuideSeen } from '../lib/site-guide-seen';
import { type StartHere, startHerePath } from '../lib/start-here';
import { useNoteWords } from '../lib/use-note-words';
import { linkButton, noticeBox, textLink } from './styles';

/**
 * 初めて使う人を「このサイトについて」へ案内する、トップのカード。案内を開くか、閉じると消え、そのあとはメニューから開ける。
 * 管理者が選んだノートか本（startHere）があれば、先にそちらへ案内する。メニューからは開けないので、案内を開いても残し、閉じると消える。
 * まだ見ていない人にだけ描く（page.tsx）
 */
export function WelcomeCard({ startHere }: { startHere: (StartHere & { title: string }) | null }) {
  const t = useTranslations('WelcomeCard');
  const { displayTitle } = useNoteWords();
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
      <p className="mt-1 mb-3 text-balance">{t(startHere ? `start.${startHere.kind}` : 'body')}</p>
      <p className="m-0 flex flex-wrap items-center gap-x-4 gap-y-2">
        {startHere && (
          <Link href={startHerePath(startHere)} className={linkButton('primary', 'small')}>
            <BookOpenIcon />
            <span className="wrap-anywhere">{displayTitle(startHere.title)}</span>
          </Link>
        )}
        <Link href="/about" className={startHere ? textLink : linkButton('primary', 'small')}>
          {!startHere && <InfoIcon />}
          {t('read')}
        </Link>
        <Link href={HELP_PATH} className={textLink}>
          {t('help')}
        </Link>
      </p>
    </section>
  );
}
