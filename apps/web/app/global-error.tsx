'use client';

import '@fontsource-variable/noto-sans-jp';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { useSyncExternalStore } from 'react';
import { buttonClass } from '../components/ui/button';
import { HomeIcon } from '../components/ui/icons';
import { browserLocale } from '../lib/locale';
import messages from '../messages/global-error.json';
import './globals.css';
import { PageHeader } from './page-header';
import { actions, hint, linkButton } from './styles';
import { StumbleUsage } from './usage-recorders';

const subscribe = () => () => {};

/**
 * ヘッダーなど、どの画面にも出す部分（app/layout.tsx）で思いがけないエラーが起きたとき。中身だけのエラーは error.tsx が受ける。
 * layout.tsx の代わりに出るので、<html> から自分で描き、文言・言語・見た目も layout.tsx に頼らずにそろえる。
 * どの画面でも先に読み込んでおくファイルなので、軽くしておく。ja.json と en.json を読み込むと、使わない文言まで
 * すべての画面で読み込む（Turbopack は JSON の使わない所を落とさない）ため、同じ文言の写し global-error.json を使う
 */
export default function GlobalError({ error }: { error: unknown }) {
  const locale = useSyncExternalStore(
    subscribe,
    () => browserLocale(document.cookie, navigator.languages),
    // サーバーで描くときは、見る人の言語が分からない（描くのはブラウザーなので、ふだんは使わない）
    () => 'ja' as const,
  );
  return (
    <html lang={locale}>
      <body>
        <NextIntlClientProvider locale={locale} messages={{ ErrorPage: messages[locale] }}>
          <Guide
            digest={error instanceof Error && 'digest' in error ? String(error.digest) : undefined}
          />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}

function Guide({ digest }: { digest: string | undefined }) {
  const t = useTranslations('ErrorPage');
  return (
    <main>
      <title>{`${t('title')} | knowledge`}</title>
      <StumbleUsage code="PAGE_ERROR" />
      <div className="py-8 text-center">
        <PageHeader centered title={t('title')} />
        <p className="text-balance text-muted">{t('description')}</p>
        {/* 落ちた画面の状態を引き継がないよう、どちらの操作もページごと読み込み直す */}
        <div className={`${actions} mt-6 justify-center`}>
          <button
            type="button"
            className={buttonClass('primary')}
            onClick={() => window.location.reload()}
          >
            {t('reload')}
          </button>
          <a href="/" className={linkButton()}>
            <HomeIcon />
            {t('home')}
          </a>
        </div>
        {digest && <p className={`${hint} mt-6 text-balance`}>{t('contact', { digest })}</p>}
      </div>
    </main>
  );
}
