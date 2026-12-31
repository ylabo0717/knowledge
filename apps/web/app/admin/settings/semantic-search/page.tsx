import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { settingsTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { textLink } from '../../../styles';
import { AdminHeader } from '../../admin-header';
import { SettingsTabs } from '../settings-tabs';
import { SemanticSearchSettingsForm } from './semantic-search-settings-form';

export const generateMetadata = settingsTitle('semanticSearch');

/** 全体設定の「意味検索」。埋め込みを作る推論サーバーを決める。管理者だけが開ける（ほかの人には 404 の画面を出す） */
export default async function SemanticSearchSettingsPage() {
  const t = await getTranslations('GlobalSettings');
  return (
    <main>
      <AdminHeader title={t('title')} />
      <SettingsTabs page="semanticSearch" />
      <p>
        {t.rich('semanticSearchGuide', {
          a: (label) => (
            <Link href="/admin/audit-logs" className={textLink}>
              {label}
            </Link>
          ),
          b: (label) => (
            <Link href="/admin/deliveries" className={textLink}>
              {label}
            </Link>
          ),
        })}
      </p>
      <ClientMessages names={['SemanticSearchSettingsForm', 'SettingsFrame']}>
        <SkeletonWhenSlow kind="page" content={Settings()} />
      </ClientMessages>
    </main>
  );
}

async function Settings() {
  const api = await serverApi();
  const settings = await forAdminPage(
    '/admin/settings/semantic-search',
    api.admin.semanticSearchSettings.get(),
  );
  return <SemanticSearchSettingsForm initial={settings} />;
}
