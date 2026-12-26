import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { hint } from '../styles';

/** 数え方の説明。毎回は読まないので、開いたときだけ出す */
export function Counting({ children }: { children: ReactNode }) {
  const t = useTranslations('MyPage');
  return (
    <details className={`${hint} mt-3`}>
      <summary className="cursor-pointer">{t('counting')}</summary>
      <p className="mt-2 mb-0">{children}</p>
    </details>
  );
}
