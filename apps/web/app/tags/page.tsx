import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { PriceTagIcon } from '../../components/ui/icons';
import { TagIcon } from '../../components/ui/tag-icon';
import { forPage, serverApi } from '../../lib/api-server';
import { tagPath } from '../../lib/note-display';
import { headingTitle } from '../../lib/page-title';
import { EmptyState } from '../empty-state';
import { PageHeader } from '../page-header';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { IconCredits } from './icon-credits';

export const generateMetadata = headingTitle('Tags');

/** タグの一覧。読めるノートに付いたタグを、ノートの数の多い順に並べる。ログインが要る */
export default function TagsPage() {
  const t = useTranslations('Tags');
  return (
    <main>
      <PageHeader title={t('title')} />
      <SkeletonWhenSlow kind="list" content={TagIndex()} />
      <IconCredits />
    </main>
  );
}

/**
 * 一覧の 1 行。名前を左、ノートの数を右に離して薄く出す。札の中で名前と数を並べると「React 18」のように名前の一部に見えるため、行にして分ける
 */
const tagRow =
  'flex items-center gap-2 rounded-control border border-border bg-bg px-3 py-2 text-fg no-underline transition-colors hover:border-brand hover:text-accent hover:no-underline';

async function TagIndex() {
  const t = await getTranslations('Tags');
  const api = await serverApi();
  const { tags } = await forPage('/tags', api.tags.list({}));
  if (tags.length === 0) {
    return <EmptyState icon={<PriceTagIcon />}>{t('none')}</EmptyState>;
  }
  return (
    <ul
      className="grid list-none grid-cols-1 gap-2 p-0 sm:grid-cols-2 lg:grid-cols-3"
      aria-label={t('list')}
    >
      {tags.map(({ name, count }) => (
        <li key={name}>
          <Link href={tagPath(name)} className={tagRow}>
            <TagIcon tag={name} />
            <span className="wrap-anywhere min-w-0">{name}</span>
            <span className="ml-auto shrink-0 text-meta text-muted tabular-nums">
              {t('count', { count })}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
