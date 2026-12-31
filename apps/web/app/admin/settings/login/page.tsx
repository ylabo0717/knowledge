import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { settingsTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { textLink } from '../../../styles';
import { AdminHeader } from '../../admin-header';
import { SettingsTabs } from '../settings-tabs';
import { LoginSettingsForm } from './login-settings-form';

export const generateMetadata = settingsTitle('login');

/** 全体設定の「ログイン」。だれがログインできるかを決める。管理者だけが開ける（ほかの人には 404 の画面を出す） */
export default async function LoginSettingsPage() {
  const t = await getTranslations('GlobalSettings');
  return (
    <main>
      <AdminHeader title={t('title')} />
      <SettingsTabs page="login" />
      <p>
        {t.rich('loginGuide', {
          a: (label) => (
            <Link href="/admin/audit-logs" className={textLink}>
              {label}
            </Link>
          ),
        })}
      </p>
      <ClientMessages names={['LoginSettingsForm', 'SettingsFrame']}>
        <SkeletonWhenSlow kind="page" content={Settings()} />
      </ClientMessages>
    </main>
  );
}

async function Settings() {
  const api = await serverApi();
  const settings = await forAdminPage('/admin/settings/login', api.admin.loginSettings.get());
  return <LoginSettingsForm initial={settings} />;
}
