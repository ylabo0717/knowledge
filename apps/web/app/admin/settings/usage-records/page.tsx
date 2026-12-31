import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { settingsTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { textLink } from '../../../styles';
import { AdminHeader } from '../../admin-header';
import { SettingsTabs } from '../settings-tabs';
import { UsageRecordsForm } from './usage-records-form';

export const generateMetadata = settingsTitle('usageRecords');

/** 全体設定の「利用状況の記録」。検索した言葉を残すかと、記録の保存期間を決める。管理者だけが開ける（ほかの人には 404 の画面を出す） */
export default async function UsageRecordSettingsPage() {
  const t = await getTranslations('GlobalSettings');
  const link = (href: string) => (label: React.ReactNode) => (
    <Link href={href} className={textLink}>
      {label}
    </Link>
  );
  return (
    <main>
      <AdminHeader title={t('title')} />
      <SettingsTabs page="usageRecords" />
      <p>
        {t.rich('usageRecordsGuide', { a: link('/admin/audit-logs'), b: link('/usage-records') })}
      </p>
      <ClientMessages names={['UsageRecordsForm', 'SettingsFrame']}>
        <SkeletonWhenSlow kind="page" content={Settings()} />
      </ClientMessages>
    </main>
  );
}

async function Settings() {
  const api = await serverApi();
  const settings = await forAdminPage(
    '/admin/settings/usage-records',
    api.admin.usageRecords.get(),
  );
  return <UsageRecordsForm initial={settings} />;
}
