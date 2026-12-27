import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Fragment, type ReactNode } from 'react';
import { ClientMessages } from '../../i18n/client-messages';
import { API_PREFIX } from '../../lib/api';
import { forPage, serverApi } from '../../lib/api-server';
import { editorModeOf } from '../../lib/editor-mode';
import { sectionData } from '../../lib/page-failure';
import { headingTitle } from '../../lib/page-title';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { actionLink, hint } from '../styles';
import { AvatarForm } from './avatar-form';
import { DeviceReading } from './device-reading';
import { EditorModeForm } from './editor-mode-form';
import { FollowsSection } from './follows-section';
import { IntroductionForm } from './introduction-form';
import { LanguageForm } from './language-form';
import { MailForm } from './mail-form';
import { MyDisplayName } from './my-display-name';
import { ConfirmLeavingProfile } from './profile-drafts';

export const generateMetadata = headingTitle('Settings');

/**
 * 設定。変えるものを、プロフィール・表示・通知・連携とデータの 4 つに分けて並べる。AI とのつなぎ方と API トークンは別の画面（/settings/tokens）へ案内する。
 * マイページ（/me）は数字を見る画面にし、変えるものはここにまとめる。ログインが要る
 */
export default function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ follows?: string | string[] }>;
}) {
  const t = useTranslations('Settings');
  return (
    <main>
      <h1>{t('title')}</h1>
      <SkeletonWhenSlow kind="page" content={Settings(searchParams)} />
    </main>
  );
}

async function Settings(searchParams: Promise<{ follows?: string | string[] }>) {
  const api = await serverApi();
  const [t, { follows: shown }, me, follows] = await Promise.all([
    getTranslations('Settings'),
    searchParams,
    forPage('/settings', api.me.get()),
    forPage('/settings', sectionData(api.me.follows.list())),
  ]);
  return (
    <ClientMessages
      names={[
        'Avatar',
        'DeviceReading',
        'DisplayName',
        'InputErrors',
        'EditorMode',
        'Follow',
        'Follows',
        'Introduction',
        'Language',
        'MailSettings',
      ]}
    >
      <Group id="profile" title={t('group.profile')}>
        {/* 別の人として描き直したら作り直し、前の人の書きかけを引き継がない */}
        <Fragment key={me.id}>
          <ConfirmLeavingProfile />
          <MyDisplayName me={me} />
          <AvatarForm me={me} />
          <IntroductionForm userId={me.id} initial={me.introduction} />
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
        <section aria-labelledby="connect-ai">
          <h3 id="connect-ai">{t('connectAi')}</h3>
          <p className={`${hint} mt-0`}>{t('connectAiGuide')}</p>
          <Link href="/settings/tokens" className={actionLink}>
            {t('howToConnect')}
          </Link>
        </section>
        <section aria-labelledby="export-notes">
          <h3 id="export-notes">{t('export')}</h3>
          <p className={`${hint} mt-0`}>{t('exportGuide')}</p>
          {/* API が返すファイル（GET /api/v1/notes.zip）なので、画面の移動（Link）にしない。download がないと、書きかけがあるとき、ページを離れてよいかをブラウザーが確かめる */}
          <a href={`${API_PREFIX}/notes.zip`} download className={actionLink}>
            {t('downloadNotes')}
          </a>
        </section>
        <DeviceReading userId={me.id} />
        <section aria-labelledby="usage-records">
          <h3 id="usage-records">{t('usage')}</h3>
          <Link href="/usage-records" className={actionLink}>
            {t('aboutUsage')}
          </Link>
        </section>
      </Group>
    </ClientMessages>
  );
}

/** 設定の欄のまとまり */
function Group({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section
      aria-labelledby={id}
      className="mt-10 border-border border-t pt-2 first-of-type:mt-0 first-of-type:border-t-0 first-of-type:pt-0"
    >
      <h2 id={id}>{title}</h2>
      {children}
    </section>
  );
}
