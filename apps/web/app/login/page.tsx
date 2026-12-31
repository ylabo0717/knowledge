import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../i18n/client-messages';
import { headingTitle } from '../../lib/page-title';
import { Entrance } from '../entrance';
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
    <Entrance
      title={t('heading')}
      below={
        <>
          <ClientMessages names={['LanguageSwitch']}>
            <LanguageSwitch />
          </ClientMessages>
          <p className="mt-3 mb-0">
            <Link href="/usage-records" className="text-muted">
              {t('usageRecords')}
            </Link>
          </p>
        </>
      }
    >
      <ClientMessages names={['LoginForm']}>
        <LoginMethods searchParams={searchParams} />
      </ClientMessages>
    </Entrance>
  );
}
