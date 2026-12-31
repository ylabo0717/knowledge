'use client';

import { useTranslations } from 'next-intl';
import { Button } from '../components/ui/button';
import { CheckIcon, LinkIcon } from '../components/ui/icons';
import { alert } from './styles';
import { useCopyLink } from './use-copy-link';

export function SlideLink({
  link,
  number,
  drawn,
  failed,
}: {
  link: HTMLAnchorElement;
  number: number;
  drawn: number | null;
  failed: boolean;
}) {
  const t = useTranslations('BodyCards.slides');
  // 資料を読めても参照元のノートを読めるとは限らない。自分が戻るためのクエリは共有しない。
  const path = `${link.pathname}#pdf-page-${number}`;
  const { copy, result } = useCopyLink(path);
  const current = result && result.url === window.location.origin + path ? result : null;
  return (
    <>
      <Button
        size="small"
        className="ml-auto @max-2xl:pr-2.5"
        disabled={failed || number !== (drawn ?? 1)}
        title={t('copyPage')}
        onClick={copy}
      >
        {current?.copied ? <CheckIcon /> : <LinkIcon />}
        <span className="@max-2xl:sr-only" aria-live="polite">
          {t(current?.copied ? 'copied' : 'copyPage')}
        </span>
      </Button>
      {current?.copied === false && (
        <p role="alert" className={`${alert} w-full`}>
          {t('copyFailed')} <span className="block select-all wrap-anywhere">{current.url}</span>
        </p>
      )}
    </>
  );
}
