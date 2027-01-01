import type { Metadata } from 'next';
import { getLocale, getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../i18n/client-messages';
import { forPage, serverApi } from '../../../lib/api-server';
import { fillBodyWords } from '../../../lib/body-words';
import { HELP_PATH, helpPath } from '../../../lib/help';
import { dataTitle, helpTitle } from '../../../lib/page-title';
import { ReadingBody } from '../../notes/[id]/reading-body';
import { PageHeader } from '../../page-header';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';

type Params = Promise<{ slug: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return dataTitle(helpTitle((await params).slug));
}

/** 「使い方」の 1 ページ。中身は Git で管理し、API が起動のときに変換して入れる（packages/manual） */
export default function HelpArticlePage({ params }: { params: Params }) {
  return (
    <main>
      <SkeletonWhenSlow kind="page" content={HelpArticle({ params })} />
    </main>
  );
}

async function HelpArticle({ params }: { params: Params }) {
  const { slug } = await params;
  const [t, words, locale, api] = await Promise.all([
    getTranslations('Help'),
    getTranslations('BodyWords'),
    getLocale(),
    serverApi(),
  ]);
  const page = await forPage(helpPath(slug), api.manual.get({ slug, locale }));
  return (
    <>
      <article className="[&_.note-body_img]:rounded-control [&_.note-body_img]:border [&_.note-body_img]:border-border">
        <PageHeader title={page.title} back={{ href: HELP_PATH, label: t('all') }} />
        <ClientMessages names={['BodyCards', 'Figure', 'LinkPreview', 'TaskMarks']}>
          <ReadingBody html={fillBodyWords(page.html, words, locale)} lang={locale} />
        </ClientMessages>
      </article>
    </>
  );
}
