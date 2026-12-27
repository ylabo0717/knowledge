import { useTranslations } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../i18n/client-messages';
import { forPage, serverApi } from '../../lib/api-server';
import { fillBodyWords } from '../../lib/body-words';
import { headingTitle } from '../../lib/page-title';
import { ReadingBody } from '../notes/[id]/reading-body';
import { SkeletonWhenSlow } from '../skeleton-when-slow';

export const generateMetadata = headingTitle('SiteGuide');

/** 「このサイトについて」。目的と、書いてほしいこと・書かないことの案内 */
export default function SiteGuidePage() {
  const t = useTranslations('SiteGuide');
  return (
    <main>
      <h1>{t('title')}</h1>
      <SkeletonWhenSlow kind="page" content={SiteGuideBody()} />
    </main>
  );
}

async function SiteGuideBody() {
  const [words, locale, api] = await Promise.all([
    getTranslations('BodyWords'),
    getLocale(),
    serverApi(),
  ]);
  const { html } = await forPage('/about', api.siteGuide({ locale }));
  return (
    <ClientMessages names={['BodyCards', 'Figure', 'LinkPreview']}>
      <ReadingBody html={fillBodyWords(html, words, locale)} lang={locale} />
    </ClientMessages>
  );
}
