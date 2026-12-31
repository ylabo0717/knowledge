import { ClientMessages } from '../../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { settingsTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { SettingsHeader } from '../settings-header';
import { MailSettingsForm } from './mail-settings-form';

export const generateMetadata = settingsTitle('mail');

/** 全体設定の「メール」。メールを渡すサーバーと差出人を決める。管理者だけが開ける（ほかの人には 404 の画面を出す） */
export default function MailSettingsPage() {
  return (
    <main>
      <SettingsHeader page="mail" />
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
