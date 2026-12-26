import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { headingTitle } from '../../lib/page-title';
import { actionLink } from '../styles';

export const generateMetadata = headingTitle('UsageRecords');

/**
 * 残している利用の記録の説明。ログインの画面からも読めるよう、ログインは要らない。
 * 記録するものか見せる相手を変えたら、ここも同じ変更で直す
 */
export default function UsageRecordsPage() {
  const t = useTranslations('UsageRecords');
  return (
    <main>
      <h1>{t('title')}</h1>
      <p>{t('lead')}</p>
      <ul>
        <li>{t('days')}</li>
        <li>{t('notes')}</li>
        <li>{t('searches')}</li>
        <li>{t('reactions')}</li>
        <li>{t('failures')}</li>
      </ul>
      <h2>{t('purpose')}</h2>
      <p>{t('purposeGuide')}</p>
      <h2>{t('readers')}</h2>
      <p>{t('readersGuide')}</p>
      <h2>{t('period')}</h2>
      <p>{t('periodGuide')}</p>
      <p>
        <Link href="/" className={actionLink}>
          {t('home')}
        </Link>
      </p>
    </main>
  );
}
