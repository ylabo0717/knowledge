import { timeZones } from '@knowledge/contract';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../i18n/client-messages';
import { forAdminPage, serverApi } from '../../../lib/api-server';
import { getNoteWords } from '../../../lib/get-note-words';
import { headingTitle } from '../../../lib/page-title';
import { addParaphrase, canParaphrase, isParaphrased } from '../../../lib/search-paraphrases';
import { zoneLabel } from '../../../lib/site-time';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { SettingsForm } from './settings-form';
import { SettingsHeader } from './settings-header';

type SearchParams = Promise<{ same?: string | string[] }>;

export const generateMetadata = headingTitle('GlobalSettings');

/** 全体設定。管理者だけが開ける（ほかの人には 404 の画面を出す）。変えた記録は監査ログに残る */
export default function SettingsPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main>
      <SettingsHeader page="general" />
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
  const [settings, words] = await Promise.all([
    forAdminPage('/admin/settings', api.admin.settings.get()),
    getNoteWords(),
  ]);
  const shared = {
    initial: settings,
    zones: timeZones().map((value) => ({ value, label: zoneLabel(value, words.locale, words.t) })),
  };
  // 利用状況の「言い換えに足す」から来たら、その 2 つを欄に足しておく。保存は人が押す
  const [first, second] = Array.isArray(same) ? same : [];
  if (first === undefined || second === undefined || !canParaphrase([first, second])) {
    return <SettingsForm {...shared} />;
  }
  if (isParaphrased(settings.searchParaphrases, [first, second])) {
    return <SettingsForm {...shared} notice={{ status: t('registered', { first, second }) }} />;
  }
  const added = addParaphrase(
    settings.searchParaphrases,
    [first, second],
    await getTranslations('SearchParaphrases'),
  );
  if ('error' in added) {
    return (
      <SettingsForm
        {...shared}
        notice={{ error: t('cannotAdd', { first, second, error: added.error }) }}
      />
    );
  }
  return (
    <SettingsForm
      {...shared}
      draft={{ ...settings, searchParaphrases: added.groups }}
      notice={{ status: t('added', { first, second }) }}
    />
  );
}
