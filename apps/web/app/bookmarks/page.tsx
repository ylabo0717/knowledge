import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { forPage, serverApi } from '../../lib/api-server';
import { listPage } from '../../lib/list-page';
import { sectionData } from '../../lib/page-failure';
import { headingTitle } from '../../lib/page-title';
import { EmptyState } from '../empty-state';
import { NoteItem } from '../note-item';
import { PagedList } from '../paged-list';
import { SearchForm } from '../search-form';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { RefreshChanged } from './refresh-changed';

type SearchParams = Promise<{ cursor?: string | string[] }>;

export const generateMetadata = headingTitle('Bookmarks');

/**
 * 自分のブックマーク。読む画面の「ブックマーク」で残したノート（記事）を、残した新しい順に並べる。
 * カードのボタンで外せる。外したカードは読み込み直すまで残すので、押し間違えてもすぐ付け直せる。
 * 上の検索欄は、ブックマークした記事の中を検索の結果のページで探す（探す範囲をブックマーク内にした検索）。
 * 本人だけが見る。非公開にされたノートとゴミ箱のノートは API が除く。ログインが要る。
 */
export default function BookmarksPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('Bookmarks');
  return (
    <main data-layout="list">
      <h1>{t('title')}</h1>
      <SearchForm scope="bookmarks" label={t('search')} />
      {/* 欄の名前で用は足りるので、探し方の説明は読み上げにだけ出す */}
      <p className="sr-only">{t('searchGuide')}</p>
      <div className="mt-4">
        <SkeletonWhenSlow kind="list" content={Bookmarks({ searchParams })} />
      </div>
    </main>
  );
}

/** cursor の位置から出す、記事のブックマークの一覧のパス */
const bookmarksPath = (cursor?: string) =>
  cursor === undefined ? '/bookmarks' : `/bookmarks?cursor=${encodeURIComponent(cursor)}`;

async function Bookmarks({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Bookmarks');
  const { cursor: raw } = await searchParams;
  const cursor = typeof raw === 'string' ? raw : undefined;
  const api = await serverApi();
  const data = await forPage(bookmarksPath(cursor), sectionData(api.me.bookmarks({ cursor })));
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
        none={<EmptyState>{t('none')}</EmptyState>}
      >
        {(items) => items.map(({ note }) => <NoteItem key={note.id} note={note} bookmarked />)}
      </PagedList>
    </>
  );
}
