import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ManualEntry } from '../../lib/api';
import { helpPath } from '../../lib/help';
import { textLink } from '../styles';

/** 検索結果の最初のページに出す「使い方」のページの数。題に一致したものが先に届くので、残りは出さない */
const PAGES_SHOWN = 3;

/** 検索結果の最初のページに出す、同じ言葉に一致した「使い方」のページ。探しているのはふつうノートなので、1 行に詰める */
export function MatchingManual({ pages }: { pages: readonly ManualEntry[] }) {
  const t = useTranslations('Search');
  return (
    <section
      aria-labelledby="search-manual"
      className="mb-4 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-meta"
    >
      <h3 id="search-manual" className="m-0 text-meta">
        {t('manual')}
      </h3>
      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
        {pages.slice(0, PAGES_SHOWN).map(({ slug, title }) => (
          <li key={slug} className="wrap-anywhere">
            <Link href={helpPath(slug)} className={textLink}>
              {title}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
