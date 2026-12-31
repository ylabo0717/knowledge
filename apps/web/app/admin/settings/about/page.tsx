import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { editorModeOf } from '../../../../lib/editor-mode';
import { settingsTitle } from '../../../../lib/page-title';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { textLink } from '../../../styles';
import { AdminHeader } from '../../admin-header';
import { SettingsDraft } from '../settings-draft';
import { SettingsTabs } from '../settings-tabs';
import { SiteGuideForm } from './site-guide-form';

export const generateMetadata = settingsTitle('siteGuide');

/** 全体設定の「このサイトについて」。/about に出す案内を書く。管理者だけが開ける（ほかの人には 404 の画面を出す） */
export default async function SiteGuideSettingsPage() {
  const t = await getTranslations('GlobalSettings');
  return (
    <main>
      <AdminHeader title={t('title')} />
      <SettingsTabs page="siteGuide" />
      <p>
        {t.rich('siteGuideGuide', {
          about: (label) => (
            <Link href="/about" className={textLink}>
              {label}
            </Link>
          ),
          a: (label) => (
            <Link href="/admin/audit-logs" className={textLink}>
              {label}
            </Link>
          ),
        })}
      </p>
      <ClientMessages
        names={[
          'SiteGuideForm',
          'SettingsFrame',
          'BodyCards',
          'BodyEditor',
          'BodyWords',
          'UnavailableFiles',
        ]}
      >
        <SkeletonWhenSlow kind="page" keepsInput content={Settings()} />
      </ClientMessages>
    </main>
  );
}

async function Settings() {
  const api = await serverApi();
  const path = '/admin/settings/about';
  const [guide, me] = await Promise.all([
    forAdminPage(path, api.admin.siteGuide.get()),
    forAdminPage(path, api.me.get()),
  ]);
  return (
    <SettingsDraft key={me.id}>
      <SiteGuideForm
        initial={guide}
        writer={{ userId: me.id, editorMode: editorModeOf(me), fileMaxMib: me.fileMaxMib }}
      />
    </SettingsDraft>
  );
}
