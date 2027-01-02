import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { serverApi } from '../../lib/api-server';
import { headingTitle } from '../../lib/page-title';
import { PageHeader } from '../page-header';
import { actionLink } from '../styles';

/** いまの設定が分かるまで待ってから、画面をまとめて出す（ログインの画面と同じ） */
export const instant = false;

export const generateMetadata = headingTitle('UsageRecords');

/**
 * 残している利用の記録の説明。ログインの画面からも読めるよう、ログインは要らない。残し方は、いまの設定のとおりに書く。
 * 記録するものか見せる相手を変えたら、ここと要点（usage-notice.tsx）も同じ変更で直す
 */
export default async function UsageRecordsPage() {
  const api = await serverApi();
  const [t, tForm, { keepSearchWords, retentionDays }] = await Promise.all([
    getTranslations('UsageRecords'),
    getTranslations('UsageRecordsForm'),
    api.usageRecordSettings(),
  ]);
  return (
    <main>
      <PageHeader title={t('title')} guide={t('lead')} />
      <h2>{t('items')}</h2>
      <ul>
        <li>{t('days')}</li>
        <li>{t('visits')}</li>
        <li>{t('notes')}</li>
        <li>{t(keepSearchWords ? 'searches' : 'searchesWithoutWords')}</li>
        <li>{t('reactions')}</li>
        <li>{t('failures')}</li>
      </ul>
      <p>{t('notRecorded')}</p>
      <h2>{t('readers')}</h2>
      <p>{t('readersGuide')}</p>
      {keepSearchWords && <p>{t('wordsReaders')}</p>}
      <p>{t('aiReaders')}</p>
      <p>{t('lastLogin')}</p>
      <h2>{t('period')}</h2>
      <p>{t('storage')}</p>
      <p>
        {retentionDays === null
          ? t('unlimited')
          : t('limited', { period: tForm(`periods.${retentionDays}`) })}
      </p>
      {retentionDays !== null && <p>{t('remaining')}</p>}
      <p>
        <Link href="/" className={actionLink}>
          {t('home')}
        </Link>
      </p>
    </main>
  );
}
