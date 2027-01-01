import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { PenIcon } from '../../components/ui/icons';
import { ClientMessages } from '../../i18n/client-messages';
import { forPage, serverApi } from '../../lib/api-server';
import { sharingFiles, withCardsAndPreviews } from '../../lib/body-cards';
import { bodyLang } from '../../lib/body-words';
import { getBodyWords } from '../../lib/get-note-words';
import { headingTitle } from '../../lib/page-title';
import { ReadingBody } from '../notes/[id]/reading-body';
import { PageHeader } from '../page-header';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { actionLink, noteMeta } from '../styles';
import { SeenRecorder } from './seen-recorder';

export const generateMetadata = headingTitle('SiteGuide');

/** 「このサイトについて」。目的と、書いてほしいこと・書かないことの案内。管理者には、書き換える画面へのリンクも出す */
export default function SiteGuidePage() {
  const t = useTranslations('SiteGuide');
  return (
    <main>
      <PageHeader title={t('title')} />
      <SkeletonWhenSlow kind="page" content={SiteGuideBody()} />
    </main>
  );
}

async function SiteGuideBody() {
  const [t, words, locale, api] = await Promise.all([
    getTranslations('SiteGuide'),
    getBodyWords(),
    getLocale(),
    serverApi(),
  ]);
  const [guide, me] = await Promise.all([
    forPage('/about', api.siteGuide({ locale })),
    forPage('/about', api.me.get()),
  ]);
  // カードと内部リンクの下見は、ノートと同じく、読む人に読めるものだけを埋める
  const { html, previews } = await withCardsAndPreviews(guide.html, sharingFiles(api), words);
  const isAdmin = me.role === 'admin';
  return (
    <>
      {/* 管理者が選んだノートか本は、トップのカードからしか開けない。カードは、閉じるまで残す */}
      {(me.siteGuideSeen || guide.startHere === null) && (
        <SeenRecorder recorded={me.siteGuideSeen} />
      )}
      {(guide.updatedAt !== null || isAdmin) && (
        <p className={noteMeta}>
          {guide.updatedAt !== null && (
            <time dateTime={guide.updatedAt}>
              {t('updated', { at: words.note.formatDateTime(guide.updatedAt) })}
            </time>
          )}
          {isAdmin && (
            <Link href="/admin/settings/about" className={actionLink}>
              <PenIcon />
              {t('edit')}
            </Link>
          )}
        </p>
      )}
      <ClientMessages names={['BodyCards', 'Figure', 'LinkPreview', 'TaskMarks']}>
        <ReadingBody html={html} lang={bodyLang(guide.html)} previews={previews} />
      </ClientMessages>
    </>
  );
}
