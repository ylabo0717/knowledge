import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { BookOpenIcon, PlusIcon } from '../../components/ui/icons';
import { forPage, serverApi } from '../../lib/api-server';
import { type BooksQuery, booksPath, booksQuery } from '../../lib/books';
import { listPage } from '../../lib/list-page';
import { refusedText } from '../../lib/note-display';
import { sectionData } from '../../lib/page-failure';
import { headingTitle } from '../../lib/page-title';
import { DEFAULT_TEXT_MATCH } from '../../lib/text-search';
import { EmptyState } from '../empty-state';
import { ListLink, ListStart } from '../list-start';
import { PagedList } from '../paged-list';
import { RefusedQuery } from '../refused-query';
import { SectionSwitch } from '../section-switch';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { homeColumns, linkButton, textLink } from '../styles';
import { BookItem } from './book-item';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const generateMetadata = headingTitle('Books');

/** 本の一覧。公開の本と自分の本を、更新の新しい順に並べる（中身は GET /books）。ログインが要る */
export default function BooksPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('Books');
  return (
    <main data-layout="list" className={homeColumns}>
      <div>
        {/* 名前はすぐ下の切り替えに出るので、見出しは読み上げにだけ出す */}
        <h1 className="sr-only">{t('title')}</h1>
        <SectionSwitch section="books">
          <Link
            href="/books/new"
            className={`${linkButton('default', 'small')} max-[24rem]:pl-3.5`}
          >
            <PlusIcon className="max-[24rem]:hidden" />
            {t('create')}
          </Link>
        </SectionSwitch>
        <SkeletonWhenSlow kind="list" content={Books({ searchParams })} />
      </div>
    </main>
  );
}

/** 言葉に一致する本（言葉がなければ全部）の一覧。言葉は検索の結果の「一致する本をすべて見る」から渡る。検索欄は、ヘッダーの検索と二重になるので置かない */
async function Books({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Books');
  const query = booksQuery(await searchParams);
  const { q } = query;
  return (
    <>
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
      none={
        <EmptyState icon={<BookOpenIcon />}>
          {t(search.q === undefined ? 'none' : 'noMatch')}
        </EmptyState>
      }
    >
      {(books) => books.map((book) => <BookItem key={book.id} book={book} />)}
    </PagedList>
  );
}
