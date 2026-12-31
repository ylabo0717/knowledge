import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../lib/api-server';
import { headingTitle } from '../../../lib/page-title';
import { addParaphrase, canParaphrase, isParaphrased } from '../../../lib/search-paraphrases';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { textLink } from '../../styles';
import { AdminHeader } from '../admin-header';
import { SettingsForm } from './settings-form';
import { SettingsTabs } from './settings-tabs';

type SearchParams = Promise<{ same?: string | string[] }>;

export const generateMetadata = headingTitle('GlobalSettings');

/** 全体設定。管理者だけが開ける（ほかの人には 404 の画面を出す）。変えた記録は監査ログに残る */
export default async function SettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('GlobalSettings');
  return (
    <main>
      <AdminHeader title={t('title')} />
      <SettingsTabs page="general" />
      <p>
        {t.rich('guide', {
          a: (label) => (
            <Link href="/admin/audit-logs" className={textLink}>
              {label}
            </Link>
          ),
        })}
      </p>
      <ClientMessages
        names={['GlobalSettingsForm', 'SettingsFrame', 'SearchParaphrases', 'EditorMode']}
      >
        <SkeletonWhenSlow kind="page" content={Settings({ searchParams })} />
      </ClientMessages>
    </main>
  );
}

async function Settings({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('GlobalSettings');
  const { same } = await searchParams;
  const api = await serverApi();
  const settings = await forAdminPage('/admin/settings', api.admin.settings.get());
  // 利用状況の「言い換えに足す」から来たら、その 2 つを欄に足しておく。保存は人が押す
  const [first, second] = Array.isArray(same) ? same : [];
  if (first === undefined || second === undefined || !canParaphrase([first, second])) {
    return <SettingsForm initial={settings} />;
  }
  if (isParaphrased(settings.searchParaphrases, [first, second])) {
    return (
      <SettingsForm initial={settings} notice={{ status: t('registered', { first, second }) }} />
    );
  }
  const added = addParaphrase(
    settings.searchParaphrases,
    [first, second],
    await getTranslations('SearchParaphrases'),
  );
  if ('error' in added) {
    return (
      <SettingsForm
        initial={settings}
        notice={{ error: t('cannotAdd', { first, second, error: added.error }) }}
      />
    );
  }
  return (
    <SettingsForm
      initial={settings}
      draft={{ ...settings, searchParaphrases: added.groups }}
      notice={{ status: t('added', { first, second }) }}
    />
  );
}
