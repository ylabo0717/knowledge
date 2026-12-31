import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { settingsTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { textLink } from '../../../styles';
import { SettingsHeader } from '../settings-header';
import { SsoSettingsForm } from './sso-settings-form';

export const generateMetadata = settingsTitle('sso');

/** 全体設定の「SSO」。ログインに使う ID プロバイダーを決める。管理者だけが開ける（ほかの人には 404 の画面を出す） */
export default async function SsoSettingsPage() {
  const t = await getTranslations('GlobalSettings');
  return (
    <main>
      <SettingsHeader page="sso" />
      <p className="mt-0">
        {t.rich('ssoGuide', {
          a: (label) => (
            <Link href="/admin/settings/login" className={textLink}>
              {label}
            </Link>
          ),
        })}
      </p>
      <ClientMessages names={['SsoSettingsForm', 'SettingsFrame', 'CopyButton']}>
        <SkeletonWhenSlow kind="page" content={Settings()} />
      </ClientMessages>
    </main>
  );
}

async function Settings() {
  const api = await serverApi();
  const settings = await forAdminPage('/admin/settings/sso', api.admin.ssoSettings.get());
  return <SsoSettingsForm initial={settings} />;
}
