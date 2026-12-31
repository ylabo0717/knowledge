'use client';

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { Button } from '../components/ui/button';
import { HomeIcon, RefreshIcon } from '../components/ui/icons';
import { PageHeader } from './page-header';
import { actions, hint, linkButton } from './styles';
import { StumbleUsage } from './usage-recorders';

/**
 * ページを描く途中で、思いがけないエラーが起きたとき（API に届かないなど）。ヘッダーは残し、中身だけをこの表示に替える。
 * 本番ではエラーの中身を画面に出さないので、サーバーのログと突き合わせる番号（digest）だけを見せる
 */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const t = useTranslations('ErrorPage');
  const digest = error instanceof Error && 'digest' in error ? String(error.digest) : undefined;
  return (
    <main>
      <StumbleUsage code="PAGE_ERROR" />
      <PageHeader title={t('title')} />
      <p className="text-muted">{t('description')}</p>
      <div className={`${actions} mt-6`}>
        <Button tone="primary" onClick={retry}>
          <RefreshIcon />
          {t('reload')}
        </Button>
        <Link href="/" className={linkButton()}>
          <HomeIcon />
          {t('home')}
        </Link>
      </div>
      {digest && <p className={`${hint} mt-6`}>{t('contact', { digest })}</p>}
    </main>
  );
}
