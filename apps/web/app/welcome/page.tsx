import { redirect } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { ClientMessages } from '../../i18n/client-messages';
import { forPage, serverApi } from '../../lib/api-server';
import { localeNames } from '../../lib/locale';
import { safeNextPath } from '../../lib/next-path';
import { sectionData } from '../../lib/page-failure';
import { headingTitle } from '../../lib/page-title';
import { Entrance } from '../entrance';
import { hint } from '../styles';
import { UsageNotice } from '../usage-notice';
import { LogOutButton } from './log-out-button';
import { WelcomeForm } from './welcome-form';

type SearchParams = Promise<{ next?: string | string[] }>;

export const generateMetadata = headingTitle('Welcome');

/**
 * 初回の画面。ログインしたときに表示名をまだ決めていなければ、戻り先の前にここへ来る。
 * 表示名は必須（ログインで決まった最初の値を入れておく）、アイコンは任意。
 * 利用状況の記録は、使い始める前に誰もが一度は目にするよう、「はじめる」のすぐ上に要点を出す
 */
export default function WelcomePage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('Welcome');
  return (
    <Entrance title={t('title')} below={<LogOutButton />}>
      <Suspense fallback={null}>
        <WelcomeBody searchParams={searchParams} />
      </Suspense>
    </Entrance>
  );
}

async function WelcomeBody({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Welcome');
  const { next } = await searchParams;
  const target = safeNextPath(typeof next === 'string' ? next : null);
  // セッションが切れてログインし直しても、戻り先（?next=）を失わないよう、クエリごとログインの戻り先にする
  const here = `/welcome?${new URLSearchParams({ next: target })}`;
  const api = await serverApi();
  const [me, usageRecords] = await Promise.all([
    forPage(here, api.me.get()),
    forPage(here, sectionData(api.usageRecordSettings())),
  ]);
  // もう決めた人（ログインし直して寄った人など）は、そのまま戻り先へ送る
  if (me.profileConfirmed) redirect(target);
  return (
    <>
      <p className="mt-0">{t('guide')}</p>
      <ClientMessages names={['Avatar', 'DisplayName', 'InputErrors', 'WelcomeForm']}>
        <WelcomeForm key={me.id} me={me} next={target}>
          <UsageNotice settings={usageRecords} place="welcome" />
        </WelcomeForm>
      </ClientMessages>
      <div className={`${hint} mt-6 wrap-anywhere`}>
        <p>{t('profileVisibility', { handle: me.handle })}</p>
        <p>{t('mail', { language: localeNames[me.locale ?? 'ja'] })}</p>
      </div>
    </>
  );
}
