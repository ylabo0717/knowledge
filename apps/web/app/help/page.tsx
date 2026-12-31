import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { labeledRow } from '../../components/ui/field';
import { HelpIcon } from '../../components/ui/icons';
import { forPage, serverApi } from '../../lib/api-server';
import { HELP_PATH, helpPath, helpSectionId, helpSections } from '../../lib/help';
import { headingTitle } from '../../lib/page-title';
import { EmptyState } from '../empty-state';
import { PageHeader } from '../page-header';
import { SkeletonWhenSlow } from '../skeleton-when-slow';

export const generateMetadata = headingTitle('Help');

/** 「使い方」の一覧。やりたいことから探せるように、分類ごとに題を並べる。管理者のページは管理者にだけ届く */
export default function HelpPage() {
  const t = useTranslations('Help');
  return (
    <main>
      <PageHeader title={t('title')} />
      <SkeletonWhenSlow kind="list" content={HelpIndex()} />
    </main>
  );
}

async function HelpIndex() {
  const [t, locale, api] = await Promise.all([getTranslations('Help'), getLocale(), serverApi()]);
  const { pages } = await forPage(HELP_PATH, api.manual.list({ locale }));
  if (pages.length === 0) return <EmptyState icon={<HelpIcon />}>{t('none')}</EmptyState>;
  return (
    <div className="grid gap-10">
      {helpSections(pages).map(([section, entries]) => (
        <section key={section} aria-labelledby={helpSectionId(section)} className={labeledRow}>
          <h2 id={helpSectionId(section)} className="m-0 text-lead">
            {t(`section.${section}`)}
          </h2>
          <ul className="m-0 grid list-none gap-x-6 gap-y-3 p-0 [word-break:auto-phrase] md:grid-cols-2">
            {entries.map(({ slug, title }) => (
              <li key={slug}>
                <Link href={helpPath(slug)} className="wrap-anywhere">
                  {title}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
