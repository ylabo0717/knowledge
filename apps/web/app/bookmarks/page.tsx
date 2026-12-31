import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { BookmarkIcon } from '../../components/ui/icons';
import { HelpTip } from '../../components/ui/tooltip';
import { forPage, serverApi } from '../../lib/api-server';
import { listPage } from '../../lib/list-page';
import { FULL_TEXT_MATCH } from '../../lib/note-display';
import { sectionData } from '../../lib/page-failure';
import { headingTitle } from '../../lib/page-title';
import { EmptyState } from '../empty-state';
import { NoteItem } from '../note-item';
import { PageHeader } from '../page-header';
import { PagedList } from '../paged-list';
import { SearchForm } from '../search-form';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { actionLink } from '../styles';
import { BookmarkReview } from './bookmark-review';
import { RefreshChanged } from './refresh-changed';

const orderLink = `${actionLink} aria-[current=page]:font-semibold aria-[current=page]:text-fg aria-[current=page]:no-underline`;

type SearchParams = Promise<{ sort?: string | string[]; cursor?: string | string[] }>;

export const generateMetadata = headingTitle('Bookmarks');

/**
 * 自分のブックマーク。読む画面の「ブックマーク」で残したノート（記事）を、保存順か更新順に並べる。
 * カードのボタンで外せる。外したカードは読み込み直すまで残すので、すぐ付け直せる。
 * 付け直すと新規の保存になり、見直し記録は戻らない。保存順では先頭に移るため、2ページ目以降には残らない。
 * 上の検索欄は、ブックマークした記事の中を検索の結果のページで探す（探す範囲をブックマーク内にした検索）。
 * 本人だけが見る。ほかの人の非公開ノートとゴミ箱のノートは API が除く。ログインが要る。
 */
export default async function BookmarksPage({ searchParams }: { searchParams: SearchParams }) {
  const [t, tCommon] = await Promise.all([getTranslations('Bookmarks'), getTranslations('Common')]);
  const { sort, cursor } = await searchParams;
  const updated = sort === 'updated';
  return (
    <main data-layout="list">
      <PageHeader title={t('title')} />
      <SearchForm
        scope="bookmarks"
        label={t('search')}
        {...(updated && { sort: 'updated', match: FULL_TEXT_MATCH })}
      />
      <div className="mt-2 flex flex-wrap items-center gap-x-4 text-meta">
        <Link className={orderLink} href="/bookmarks" aria-current={!updated ? 'page' : undefined}>
          {t('saved')}
        </Link>
        <Link
          className={orderLink}
          href="/bookmarks?sort=updated"
          aria-current={updated ? 'page' : undefined}
        >
          {t('updated')}
        </Link>
        <HelpTip label={tCommon('help', { label: t('title') })}>{t('readableOnly')}</HelpTip>
      </div>
      {/* 欄の名前で用は足りるので、探し方の説明は読み上げにだけ出す */}
      <p className="sr-only">{t('searchGuide')}</p>
      <div className="mt-4">
        <SkeletonWhenSlow
          kind="list"
          content={Bookmarks(updated, typeof cursor === 'string' ? cursor : undefined)}
        />
      </div>
    </main>
  );
}

async function Bookmarks(updated: boolean, cursor?: string) {
  const t = await getTranslations('Bookmarks');
  const bookmarksPath = (next?: string) => {
    const params = new URLSearchParams();
    if (updated) params.set('sort', 'updated');
    if (next !== undefined) params.set('cursor', next);
    return params.size ? `/bookmarks?${params}` : '/bookmarks';
  };
  const api = await serverApi();
  const data = await forPage(
    bookmarksPath(cursor),
    sectionData(api.me.bookmarks({ cursor, sort: updated ? 'updated' : undefined })),
  );
  return (
    <>
      <RefreshChanged
        ids={data?.items.map(({ note }) => note.id) ?? []}
        first={cursor === undefined}
      />
      <PagedList
        page={listPage(cursor, data)}
        words={{ label: t('title'), more: t('more'), end: t('end') }}
        firstPath={bookmarksPath()}
        nextPath={bookmarksPath}
        none={<EmptyState icon={<BookmarkIcon />}>{t('none')}</EmptyState>}
      >
        {(items) =>
          items.map(({ note, excerpt, ...progress }) => (
            <NoteItem
              key={note.id}
              note={note}
              bookmarked
              bookmarkBookId={progress.resumeBook?.id}
              bookmarkExcerpt={excerpt ?? null}
            >
              <BookmarkReview key={progress.bookmarkedAt} id={note.id} {...progress} />
            </NoteItem>
          ))
        }
      </PagedList>
    </>
  );
}
