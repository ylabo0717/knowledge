import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { settingsTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { textLink } from '../../../styles';
import { AdminHeader } from '../../admin-header';
import { SettingsTabs } from '../settings-tabs';
import { MailSettingsForm } from './mail-settings-form';

export const generateMetadata = settingsTitle('mail');

/** 全体設定の「メール」。メールを渡すサーバーと差出人を決める。管理者だけが開ける（ほかの人には 404 の画面を出す） */
export default async function MailSettingsPage() {
  const t = await getTranslations('GlobalSettings');
  return (
    <main>
      <AdminHeader title={t('title')} />
      <SettingsTabs page="mail" />
      <p>
        {t.rich('mailGuide', {
          a: (label) => (
            <Link href="/admin/audit-logs" className={textLink}>
              {label}
            </Link>
          ),
        })}
      </p>
      <ClientMessages names={['MailSettingsForm', 'SettingsFrame']}>
        <SkeletonWhenSlow kind="page" content={Settings()} />
      </ClientMessages>
    </main>
  );
}

async function Settings() {
  const api = await serverApi();
  const settings = await forAdminPage('/admin/settings/mail', api.admin.mailSettings.get());
  return <MailSettingsForm initial={settings} />;
}
