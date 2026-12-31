import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { settingsTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { textLink } from '../../../styles';
import { AdminHeader } from '../../admin-header';
import { SettingsDraft } from '../settings-draft';
import { SettingsTabs } from '../settings-tabs';
import { AnnouncementForm } from './announcement-form';

export const generateMetadata = settingsTitle('announcement');

/** 全体設定の「お知らせ」。全員に見せる文を決める。管理者だけが開ける（ほかの人には 404 の画面を出す） */
export default async function AnnouncementPage() {
  const t = await getTranslations('GlobalSettings');
  return (
    <main>
      <AdminHeader title={t('title')} />
      <SettingsTabs page="announcement" />
      <p>
        {t.rich('announcementGuide', {
          a: (label) => (
            <Link href="/admin/audit-logs" className={textLink}>
              {label}
            </Link>
          ),
        })}
      </p>
      <ClientMessages names={['AnnouncementForm', 'SettingsFrame']}>
        <SkeletonWhenSlow kind="page" keepsInput content={Settings()} />
      </ClientMessages>
    </main>
  );
}

async function Settings() {
  const api = await serverApi();
  const path = '/admin/settings/announcement';
  const [settings, me] = await Promise.all([
    forAdminPage(path, api.admin.announcement.get()),
    forAdminPage(path, api.me.get()),
  ]);
  return (
    <SettingsDraft key={me.id}>
      <AnnouncementForm initial={settings} />
    </SettingsDraft>
  );
}
