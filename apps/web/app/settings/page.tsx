import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Fragment, type ReactNode } from 'react';
import { ClientMessages } from '../../i18n/client-messages';
import { forPage, serverApi } from '../../lib/api-server';
import { editorModeOf } from '../../lib/editor-mode';
import { sectionData } from '../../lib/page-failure';
import { headingTitle } from '../../lib/page-title';
import { keepMailMark } from '../../lib/visit';
import { DownloadNotes } from '../me/download-notes';
import { PageHeader } from '../page-header';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { actionLink, linkButton } from '../styles';
import { AvatarForm } from './avatar-form';
import { DeviceReading } from './device-reading';
import { EditorModeForm } from './editor-mode-form';
import { FollowsSection } from './follows-section';
import { LanguageForm } from './language-form';
import { MailForm } from './mail-form';
import { ProfileForm } from './profile-form';
import { SettingRow } from './setting-row';

export const generateMetadata = headingTitle('Settings');

type SearchParams = Promise<{ follows?: string | string[]; via?: string | string[] }>;

/**
 * 設定。変えるものを、プロフィール・表示・通知・連携とデータの 4 つに分けて並べる。AI とのつなぎ方と API トークンは別の画面（/settings/tokens）へ案内する。
 * マイページ（/me）は数字を見る画面にし、変えるものはここにまとめる。ログインが要る
 */
export default function SettingsPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('Settings');
  return (
    <main>
      <PageHeader title={t('title')} />
      <SkeletonWhenSlow kind="page" content={Settings(searchParams)} />
    </main>
  );
}

async function Settings(searchParams: SearchParams) {
  const here = keepMailMark('/settings', (await searchParams).via);
  const api = await serverApi();
  const [t, tAvatar, { follows: shown }, me, follows] = await Promise.all([
    getTranslations('Settings'),
    getTranslations('Avatar'),
    searchParams,
    forPage(here, api.me.get()),
    forPage(here, sectionData(api.me.follows.list())),
  ]);
  return (
    <ClientMessages
      names={[
        'Avatar',
        'DeviceReading',
        'DownloadNotes',
        'OwnNotes',
        'DisplayName',
        'InputErrors',
        'EditorMode',
        'Follow',
        'Follows',
        'Introduction',
        'Language',
        'MailSettings',
        'ProfileForm',
      ]}
    >
      <Group id="profile" title={t('group.profile')}>
        {/* 別の人として描き直したら作り直し、前の人の書きかけを引き継がない */}
        <Fragment key={me.id}>
          <SettingRow id="avatar" label={tAvatar('title')} help={tAvatar('guide')}>
            <AvatarForm me={me} />
          </SettingRow>
          <ProfileForm me={me} />
        </Fragment>
      </Group>
      <Group id="view" title={t('group.view')}>
        <LanguageForm saved={me.locale} />
        <EditorModeForm initial={editorModeOf(me)} />
      </Group>
      <Group id="notifications" title={t('group.notifications')}>
        <MailForm initial={me.notificationMails} />
        {/* トップの「ミュートを見る」からは、ミュート中の一覧を開く */}
        <FollowsSection follows={follows} initialTab={shown === 'muted' ? 'mute' : 'follow'} />
      </Group>
      <Group id="data" title={t('group.data')}>
        <SettingRow id="connect-ai" label={t('connectAi')}>
          <Link href="/settings/tokens" className={linkButton('default', 'small')}>
            {t('howToConnect')}
          </Link>
        </SettingRow>
        <SettingRow id="export-notes" label={t('export')}>
          <DownloadNotes key={me.id} />
        </SettingRow>
        <DeviceReading userId={me.id} />
        <SettingRow id="usage-records" label={t('usage')}>
          <Link href="/usage-records" className={actionLink}>
            {t('aboutUsage')}
          </Link>
        </SettingRow>
      </Group>
    </ClientMessages>
  );
}

/** 設定の欄のまとまり */
function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section
      aria-labelledby={id}
      className="mt-10 border-border border-t pt-8 first-of-type:mt-0 first-of-type:border-t-0 first-of-type:pt-0"
    >
      <h2 id={id} className="mt-0 mb-5">
        {title}
      </h2>
      <div className="grid grid-cols-1 gap-5">{children}</div>
    </section>
  );
}
