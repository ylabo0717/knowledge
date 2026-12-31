import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../i18n/client-messages';
import { headingTitle } from '../../../lib/page-title';
import { PageHeader } from '../../page-header';
import { LoginLinkForm } from './login-link-form';

export const instant = false;

export const generateMetadata = headingTitle('LoginLink');

/** サーバーで発行した 1 回限りのリンク（/login/link#<秘密の値>）を開いたときの画面。配布の構成の死活の確認（deploy/compose.yaml）でも開くので、API は呼ばない */
export default async function LoginLinkPage() {
  const t = await getTranslations('LoginLink');
  return (
    <main>
      <PageHeader title={t('title')} />
      <ClientMessages names={['LoginLinkForm']}>
        <LoginLinkForm />
      </ClientMessages>
    </main>
  );
}
