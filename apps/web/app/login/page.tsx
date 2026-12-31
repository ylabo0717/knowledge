import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../i18n/client-messages';
import { headingTitle } from '../../lib/page-title';
import { PageHeader } from '../page-header';
import { hint, textLink } from '../styles';
import { LanguageSwitch } from './language-switch';
import { LoginMethods, type LoginSearchParams } from './login-methods';

/**
 * 出す方式が決まるまで待ってから、画面をまとめて出す。待つ間の形を <Suspense> で先に出すと、
 * React が中身を最大 300ms 遅らせる（skeleton-when-slow.tsx）
 */
export const instant = false;

export const generateMetadata = headingTitle('Login');

export default async function LoginPage({ searchParams }: { searchParams: LoginSearchParams }) {
  const t = await getTranslations('Login');
  return (
    <main>
      <PageHeader title={t('title')} />
      <ClientMessages names={['LoginForm']}>
        <LoginMethods searchParams={searchParams} />
      </ClientMessages>
      <ClientMessages names={['LanguageSwitch']}>
        <LanguageSwitch />
      </ClientMessages>
      <p className={`${hint} mt-6`}>
        {t.rich('usageNotice', {
          a: (text) => (
            <Link href="/usage-records" className={textLink}>
              {text}
            </Link>
          ),
        })}
      </p>
    </main>
  );
}
