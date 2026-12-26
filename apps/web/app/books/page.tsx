import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { PlusIcon } from '../../components/ui/icons';
import { forPage, serverApi } from '../../lib/api-server';
import { type BooksQuery, booksPath, booksQuery } from '../../lib/books';
import { listPage } from '../../lib/list-page';
import { refusedText } from '../../lib/note-display';
import { sectionData } from '../../lib/page-failure';
import { headingTitle } from '../../lib/page-title';
import { DEFAULT_TEXT_MATCH } from '../../lib/text-search';
import { EmptyState } from '../empty-state';
import { ListForm, ListLink, ListStart } from '../list-start';
import { PagedList } from '../paged-list';
import { RefusedQuery } from '../refused-query';
import { SearchField } from '../search-form';
import { SectionSwitch } from '../section-switch';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { hint, linkButton, textLink } from '../styles';
import { BookItem } from './book-item';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const generateMetadata = headingTitle('Books');

/** 本の一覧。公開の本と自分の本を、更新の新しい順に並べ、題か紹介文の言葉で絞れる（中身は GET /books）。ログインが要る */
export default function BooksPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('Books');
  return (
    <main data-layout="list">
      {/* 名前はすぐ下の切り替えに出るので、見出しは読み上げにだけ出す */}
      <h1 className="sr-only">{t('title')}</h1>
      <SectionSwitch section="books" />
      <div className="mb-4 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className={`${hint} m-0`}>{t('guide')}</p>
        <Link href="/books/new" className={linkButton('primary')}>
          <PlusIcon />
          {t('create')}
        </Link>
      </div>
      <SkeletonWhenSlow kind="list" content={Books({ searchParams })} />
    </main>
  );
}

/** 検索欄と、言葉に一致する本（言葉がなければ全部）の一覧 */
async function Books({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Books');
  const query = booksQuery(await searchParams);
  const { q } = query;
  return (
    <>
      {/* 言葉が替わったら欄を作り直す（言葉を外したのに欄に残らないように）。前の言葉の一致のしかたは送らず、既定（DEFAULT_TEXT_MATCH）で探す */}
      <ListForm key={q} action="/books" role="search" className="mb-4 max-w-120">
        <SearchField q={q ?? ''} label={t('search')} />
      </ListForm>
      {q !== undefined && (
        <p className="wrap-anywhere mt-0">
          {t.rich('containing', {
            q,
            a: (text) => (
              <ListLink href={booksPath()} className={textLink}>
                {text}
              </ListLink>
            ),
          })}
        </p>
      )}
      <SkeletonWhenSlow kind="list" content={BookList({ query })} />
    </>
  );
}

async function BookList({ query }: { query: BooksQuery }) {
  const t = await getTranslations('Books');
  const { cursor, ...search } = query;
  const refused =
    search.q === undefined ? null : refusedText(search.q, search.match ?? DEFAULT_TEXT_MATCH);
  if (refused !== null) {
    return (
      <ListStart at={booksPath(query)} label={t('title')}>
        <RefusedQuery reason={refused} literalPath={booksPath({ ...search, match: 'literal' })} />
      </ListStart>
    );
  }
  const data = await forPage(
    booksPath(query),
    sectionData((await serverApi()).books.list({ match: DEFAULT_TEXT_MATCH, ...query })),
  );
  return (
    <PagedList
      page={listPage(cursor, data && { items: data.books, nextCursor: data.nextCursor })}
      words={{ label: t('title'), more: t('more'), end: t('end') }}
      firstPath={booksPath(search)}
      nextPath={(next) => booksPath({ ...search, cursor: next })}
      none={<EmptyState>{t(search.q === undefined ? 'none' : 'noMatch')}</EmptyState>}
    >
      {(books) => books.map((book) => <BookItem key={book.id} book={book} />)}
    </PagedList>
  );
}
