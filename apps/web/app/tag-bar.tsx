import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { TagIcon } from '../components/ui/tag-icon';
import type { TagBarItem } from '../lib/tag-bar';
import { tagList } from './styles';
import { TagLink } from './tag-link';

/** 選んでいるタグ。押すと絞り込みを外す */
const selectedChip =
  'inline-flex items-center gap-1 rounded-full border border-accent/30 bg-accent-soft pr-2.5 pl-2 py-0.5 text-label font-semibold text-accent no-underline hover:no-underline';

/**
 * 押すと絞り込むタグの並び（人気のタグと、人のページの「よく書くタグ」）。並びは多い順なので、数は出さない。
 * 選んだタグには印（名前と ×）を付け、もう一度押すと絞り込みを外して clearHref に移る
 */
export function TagBar({
  items,
  hrefOf,
  clearHref,
  className = '',
  children,
}: {
  items: TagBarItem[];
  /** タグを押したときの行き先。省けばそのタグのノートの一覧 */
  hrefOf?: (tag: string) => string;
  clearHref: string;
  /** 置く場所に合わせた余白 */
  className?: string;
  /** 並びの最後に足す項目 */
  children?: ReactNode;
}) {
  const t = useTranslations('TagBar');
  return (
    <ul className={`${tagList} items-center ${className}`}>
      {items.map(({ name, selected, wideOnly }) => (
        <li key={name} className={wideOnly ? 'max-sm:hidden' : undefined}>
          {selected ? (
            <Link href={clearHref} className={selectedChip} aria-label={t('remove', { name })}>
              <TagIcon tag={name} />
              <span className="wrap-anywhere min-w-0">{name}</span>
              <span aria-hidden="true">×</span>
            </Link>
          ) : (
            <TagLink tag={name} href={hrefOf?.(name)} />
          )}
        </li>
      ))}
      {children}
    </ul>
  );
}
