import { redirect } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { ClientMessages } from '../../i18n/client-messages';
import { forPage, serverApi } from '../../lib/api-server';
import { localeNames } from '../../lib/locale';
import { safeNextPath } from '../../lib/next-path';
import { headingTitle } from '../../lib/page-title';
import { PageHeader } from '../page-header';
import { hint } from '../styles';
import { WelcomeForm } from './welcome-form';

type SearchParams = Promise<{ next?: string | string[] }>;

export const generateMetadata = headingTitle('Welcome');

/**
 * 初回の画面。ログインしたときに表示名をまだ決めていなければ、戻り先の前にここへ来る。
 * 表示名は必須（ログインで決まった最初の値を入れておく）、アイコンは任意
 */
export default function WelcomePage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('Welcome');
  return (
    <main>
      <PageHeader title={t('title')} />
      <Suspense fallback={null}>
        <WelcomeBody searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function WelcomeBody({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Welcome');
  const { next } = await searchParams;
  const target = safeNextPath(typeof next === 'string' ? next : null);
  // セッションが切れてログインし直しても、戻り先（?next=）を失わないよう、クエリごとログインの戻り先にする
  const me = await forPage(
    `/welcome?${new URLSearchParams({ next: target })}`,
    (await serverApi()).me.get(),
  );
  // もう決めた人（ログインし直して寄った人など）は、そのまま戻り先へ送る
  if (me.profileConfirmed) redirect(target);
  return (
    <>
      <p>{t('guide')}</p>
      <ClientMessages names={['Avatar', 'DisplayName', 'InputErrors', 'WelcomeForm']}>
        <WelcomeForm key={me.id} me={me} next={target} />
      </ClientMessages>
      <div className={`${hint} mt-6 wrap-anywhere`}>
        <p>{t('mail', { language: localeNames[me.locale ?? 'ja'] })}</p>
        <p>{t('profileVisibility', { handle: me.handle })}</p>
      </div>
    </>
  );
}
