import { DEFAULT_SEARCH_SCOPE, tagKey } from '@knowledge/contract';
import { ORPCError } from '@orpc/client';
import type { Metadata } from 'next';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import type { ReactNode } from 'react';
import { PenIcon } from '../../components/ui/icons';
import { ClientMessages } from '../../i18n/client-messages';
import type { Words } from '../../i18n/words';
import type { ApiClient, SearchParaphrase } from '../../lib/api';
import { forPage, sectionForPage, serverApi } from '../../lib/api-server';
import { booksPath } from '../../lib/books';
import { draftSearchOf, draftsBesideResults } from '../../lib/draft-display';
import { getNoteWords } from '../../lib/get-note-words';
import { SUGGESTION_LIMIT } from '../../lib/header-search';
import { type ListPage, type ListWords, listPage } from '../../lib/list-page';
import { listedBookmarks } from '../../lib/listed-bookmarks';
import {
  type SearchPageStart,
  type SearchQuery,
  searchPageStart,
  searchPath,
  searchQueryOf,
  tagOfParam,
  tagPath,
  userPath,
} from '../../lib/note-display';
import { ownNotesPath } from '../../lib/own-notes';
import { sectionData } from '../../lib/page-failure';
import {
  firstFoundPage,
  fullTextOnlyNotice,
  hybridUnsupportedText,
  paraphraseOptions,
  paraphraseSearchPath,
  RELATED_CANDIDATES_ID,
  relatedCandidates,
  relatedSearchInput,
  relatedStatus,
  retryCount,
  type SearchOption,
  type SearchResponse,
  type SearchRetry,
  type SearchWords,
  SHORTER_SEARCHES_SHOWN,
  searchOptions,
  searchRetries,
  searchStatus,
  shorterSearches,
} from '../../lib/search-display';
import { conditionAuthorLabel } from '../../lib/search-filters';
import { besideNotesByAnyone } from '../../lib/text-search';
import { useSearchWords } from '../../lib/use-search-words';
import { AiGeneratedSwitch } from '../ai-generated-switch';
import { BookmarkTotal } from '../bookmark-button';
import { DraftList } from '../draft-list';
import { EmptyState } from '../empty-state';
import { ListRetry } from '../list-retry';
import { ListLink, ListStart } from '../list-start';
import { NewNoteLink } from '../new-note-link';
import { NoteItem } from '../note-item';
import { PageHeader } from '../page-header';
import { PagedList } from '../paged-list';
import { QueryTooLong, TooManyTerms } from '../refused-query';
import { SaveSearch } from '../saved-searches';
import { SearchForm } from '../search-form';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import { actionLink, hint, noteList, notice, textLink, touchTarget } from '../styles';
import { SearchUsage } from '../usage-recorders';
import { MatchingBooks } from './matching-books';
import { MatchingManual } from './matching-manual';
import { SearchResultItem } from './search-result-item';

type SearchParams = Promise<{
  q?: string | string[];
  match?: string | string[];
  author?: string | string[];
  tag?: string | string[];
  sort?: string | string[];
  target?: string | string[];
  period?: string | string[];
  scope?: string | string[];
  aiGenerated?: string | string[];
  related?: string | string[];
  cursor?: string | string[];
}>;

/** 続きの位置で読む一覧の言葉。list は検索の結果、filteredList は言葉なしで書いた人・タグで絞ったノートの一覧 */
const listWords = (t: Words<'Search'>, list: 'list' | 'filteredList'): ListWords => ({
  label: t(`${list}.label`),
  more: t(`${list}.more`),
  end: t(`${list}.end`),
});

export async function generateMetadata({
  searchParams,
}: {
  searchParams: SearchParams;
}): Promise<Metadata> {
  const { q } = await searchParams;
  if (typeof q !== 'string' || q.trim() === '') {
    return { title: (await getTranslations('Search'))('title') };
  }
  return { title: (await getTranslations('PageTitles'))('search', { q }) };
}

/**
 * 検索の結果。一致のしかた（おすすめ・すべての語・連続一致）と並び順（一致順・更新順）を選べ、書いた人・タグ（どちらも候補から選ぶ）・
 * タイトルのみ・期間・AI 生成を除くかで絞れ、添付ファイルの文字まで広げられ、探す範囲をすべてのノートかブックマーク内（自分がブックマークした記事）から選べる。
 * カードには語がそろったところと一致した語の印を出し（添付ファイルで一致すれば、ファイルの名前と抜粋も。おすすめで意味だけで見つけたら
 * 「意味が近い」と書いて印を付けない）、カードからブックマークできる。おすすめで意味検索を使えなければ、全文検索のみで表示中と書く。
 * おすすめで使えない探すところ・並び順は、すべての語の全文検索で探すと書く。条件はすべて URL に載せる。
 * 言い換えの辞書の提案を選ぶと、言い換えた言葉の検索の上位を、結果とは別の「関連候補」の枠に出す（結果の一致と並びは変えない）。
 * 言葉がなくても書いた人かタグで絞っていれば、その条件で絞ったノートの一覧を出す（並び順・探すところ・期間は使わない）。
 * 言葉も絞り込みもなければ API を呼ばない。そのほかはログインが要る
 */
export default function SearchPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('Search');
  return (
    <main data-layout="list">
      <PageHeader title={t('title')} />
      <SkeletonWhenSlow kind="list" content={SearchView({ searchParams })} />
    </main>
  );
}

async function SearchView({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Search');
  const { cursor: rawCursor, ...urlQuery } = searchQueryOf(await searchParams);
  const cursor = rawCursor === '' ? undefined : rawCursor;
  const start = searchPageStart(urlQuery);
  // 言葉なしの一覧では、言葉で探すときだけの条件（並び順・タイトルのみ・期間）を欄にもリンクにも持ち回らない
  const query = start.kind === 'filtered' ? start.query : urlQuery;
  const authorLabel = query.author
    ? conditionAuthorLabel(
        query.author,
        await authorOf(searchPath({ ...query, cursor }), query.author),
        await getNoteWords(),
      )
    : '';
  const form = (
    <>
      {/* 条件が変わったら欄を作り直す（「外す」で外した値が欄に残って、次の検索でまた付かないように） */}
      <SearchForm key={searchPath(query)} {...query} authorLabel={authorLabel} filters />
      {/* 探せる条件のときだけ、いまの条件を端末に保存できる。条件が変わったら作り直し、前の条件の操作の結果を残さない */}
      <ClientMessages names={['SavedSearches', 'SearchConditions', 'CopyLink']}>
        <SaveSearch key={`save:${searchPath(query)}`} query={query} />
      </ClientMessages>
    </>
  );
  return (
    <>
      {start.kind === 'search' ? (
        <details key={searchPath(query)} className="mb-3">
          <summary className="w-fit py-2 text-meta">
            {t('editSearch')} ·{' '}
            {(await getTranslations('SearchConditions'))(`match.${query.match}`)}
          </summary>
          {form}
        </details>
      ) : (
        form
      )}
      {(start.kind === 'search' || start.kind === 'filtered') && (
        <p className="mb-3">
          <AiGeneratedSwitch
            hidden={query.aiGenerated === 'hide'}
            href={searchPath({ ...query, aiGenerated: query.aiGenerated ? undefined : 'hide' })}
          />
        </p>
      )}
      {start.kind === 'filtered' ? (
        <SkeletonWhenSlow kind="list" content={FilteredNotes({ query, cursor, authorLabel })} />
      ) : start.kind === 'search' ? (
        <ClientMessages names={['MatchedSection']}>
          <SkeletonWhenSlow kind="list" content={SearchResults({ query, cursor, authorLabel })} />
        </ClientMessages>
      ) : (
        <ListStart at={searchPath(query)} label={t('title')}>
          <NotSearched query={query} start={start} />
        </ListStart>
      )}
    </>
  );
}

/** 言葉も絞り込みもないか、API が断る条件なので、探さずに出す案内 */
function NotSearched({
  query,
  start,
}: {
  query: SearchQuery;
  start: Exclude<SearchPageStart, { kind: 'filtered' | 'search' }>;
}) {
  const t = useTranslations('Search');
  switch (start.kind) {
    case 'tooLong':
      return <QueryTooLong />;
    case 'tooManyTerms':
      return <TooManyTerms match={query.match} literalPath={start.literalPath} />;
    case 'hybridUnsupported':
      return <HybridUnsupported query={query} start={start} />;
    case 'noQuery':
      if (query.scope !== 'bookmarks') return <p>{t('noQuery')}</p>;
      return (
        <p>
          {t.rich('noQueryInBookmarks', {
            a: (text) => (
              <Link href="/bookmarks" className={textLink}>
                {text}
              </Link>
            ),
          })}
        </p>
      );
  }
}

/**
 * おすすめで、おすすめで使えない探すところか並び順を選んだ URL（API が断る）。選んだ条件を黙って変えず、
 * 選んだ条件のまますべての語で探すか、おすすめで使える条件に戻しておすすめで探すかを選ばせる
 */
function HybridUnsupported({
  query,
  start,
}: {
  query: SearchQuery;
  start: Extract<SearchPageStart, { kind: 'hybridUnsupported' }>;
}) {
  const tSearch = useSearchWords();
  const text = hybridUnsupportedText(query, tSearch);
  return (
    <div>
      <p className="wrap-anywhere">{text.text}</p>
      <ul className="mt-2 mb-0 grid list-none gap-1 p-0">
        <li className="wrap-anywhere">
          <ListLink href={start.fullTextPath} className={actionLink}>
            {text.fullTextLabel}
          </ListLink>
        </li>
        <li className="wrap-anywhere">
          <ListLink href={start.hybridPath} className={actionLink}>
            {text.hybridLabel}
          </ListLink>
        </li>
      </ul>
    </div>
  );
}

/**
 * URL の author の人（欄と条件に出す名前のため）。いない人（打ったユーザー名が違う）と、読み込めなかったときは null にして
 * ページは出す（@ユーザー名 で見せる）。ログインが切れていればログインの画面へ移す
 */
async function authorOf(path: string, handle: string) {
  const api = await serverApi();
  return forPage(
    path,
    sectionData(
      api.users.get({ handle }).catch((error: unknown) => {
        if (error instanceof ORPCError && error.defined && error.code === 'USER_NOT_FOUND') {
          return null;
        }
        throw error;
      }),
    ),
  );
}

/** 絞っている書いた人・タグ。1 つずつ外せ、外してもほかの条件と言葉と一致のしかたは残す */
function Conditions({ query, authorLabel }: { query: SearchQuery; authorLabel: string }) {
  const t = useTranslations('Search');
  const { author, tag } = query;
  if (!author && !tag) return null;
  return (
    <ul className="mb-4 flex list-none flex-wrap gap-2 p-0 text-meta text-muted">
      {author && (
        <li className="wrap-anywhere">
          {t.rich('author', {
            authorLabel,
            author: (text) => (
              <Link href={userPath(author)} className={textLink}>
                {text}
              </Link>
            ),
            remove: (text) => (
              <ListLink href={searchPath({ ...query, author: undefined })} className={textLink}>
                {text}
              </ListLink>
            ),
          })}
        </li>
      )}
      {tag && (
        <li className="wrap-anywhere">
          {t.rich('tag', {
            tag,
            page: (text) => (
              <Link href={tagPath(tag)} className={textLink}>
                {text}
              </Link>
            ),
            remove: (text) => (
              <ListLink href={searchPath({ ...query, tag: undefined })} className={textLink}>
                {text}
              </ListLink>
            ),
          })}
        </li>
      )}
    </ul>
  );
}

/**
 * 言葉なしで書いた人・タグで絞ったノートの一覧（GET /notes）。
 * query は並び順・タイトルのみ・期間を外した条件（searchPageStart の filtered）
 */
async function FilteredNotes({
  query,
  cursor,
  authorLabel,
}: {
  query: SearchQuery;
  cursor: string | undefined;
  authorLabel: string;
}) {
  const t = await getTranslations('Search');
  const api = await serverApi();
  const path = searchPath({ ...query, cursor });
  // 取れなければ（壊れた cursor の 400 も）一覧の場所に再試行を出し、言葉と絞り込みの欄はそのまま使える
  const data = await filteredNotes(api, path, query, cursor);
  const bookmarked = await forPage(
    path,
    sectionData(listedBookmarks(data?.results ?? [], (noteIds) => api.me.bookmarked({ noteIds }))),
  );
  const page = listPage(cursor, data && { items: data.results, nextCursor: data.nextCursor });
  return (
    <section aria-labelledby="search-results">
      <h2 id="search-results">
        {query.scope === 'bookmarks' ? t('filteredBookmarks') : t('filtered')}
        {query.scope === 'bookmarks' && !cursor && data?.nextCursor === null && (
          <BookmarkTotal ids={data.results.map((note) => note.id)} />
        )}
      </h2>
      <ResultStatus query={query} cursor={cursor} kind={page.kind} />
      {query.scope !== 'bookmarks' && <p className={hint}>{t('filteredGuide')}</p>}
      <Conditions query={query} authorLabel={authorLabel} />
      <PagedList
        page={page}
        words={listWords(t, 'filteredList')}
        firstPath={searchPath(query)}
        nextPath={(next) => searchPath({ ...query, cursor: next })}
        none={
          <>
            <EmptyState>{t('filteredNone')}</EmptyState>
            <RetryLinks query={query} hasIdentifierTerms={false} />
          </>
        }
      >
        {(notes) =>
          notes.map((note) => (
            <NoteItem key={note.id} note={note} bookmarked={bookmarked?.has(note.id)} />
          ))
        }
      </PagedList>
    </section>
  );
}

/** 検索の条件の名前と、結果のページの文 */
const searchWords = async (): Promise<SearchWords> => ({
  condition: await getTranslations('SearchConditions'),
  text: await getTranslations('SearchDisplay'),
});

/** 言葉なしで書いた人・タグで絞ったノート。形は検索の応答にそろえる。読み込めなければ null */
function filteredNotes(
  api: ApiClient,
  path: string,
  { scope, author, tag, aiGenerated }: SearchQuery,
  cursor?: string,
) {
  return sectionForPage(
    path,
    api.notes
      .list({ scope, author: author || undefined, tag: tag || undefined, aiGenerated, cursor })
      .then(({ notes, nextCursor }) => ({ results: notes, nextCursor })),
  );
}

/** 言葉で探したノート。読み込めなければ null */
function noteResults(
  api: ApiClient,
  path: string,
  { q, match, author, tag, sort, target, period, scope, aiGenerated }: SearchQuery,
  cursor?: string,
) {
  return sectionForPage(
    path,
    api.search({
      q,
      match,
      author: author || undefined,
      tag: tag || undefined,
      sort,
      target,
      period,
      scope,
      aiGenerated,
      cursor,
    }),
  );
}

async function SearchResults({
  query,
  cursor,
  authorLabel,
}: {
  query: SearchQuery;
  cursor: string | undefined;
  authorLabel: string;
}) {
  const t = await getTranslations('Search');
  const tSearch = await searchWords();
  const { q, match, tag, target, scope } = query;
  const api = await serverApi();
  const path = searchPath({ ...query, cursor });
  // 取れなければ（壊れた cursor の 400 も）結果の場所に再試行を出し、言葉と絞り込みの欄はそのまま使える
  const [data, myDrafts, books, manual, names] = await Promise.all([
    noteResults(api, path, query, cursor),
    cursor === undefined ? matchingDrafts(api, path, query) : null,
    cursor === undefined ? matchingBooks(api, path, query) : null,
    cursor === undefined ? matchingManual(api, path, query) : null,
    cursor === undefined ? matchingNames(api, path, query) : null,
  ]);
  // 題と抜粋で印を付ける語ごとの正規表現。照合と同じ決まりで API が作る
  const highlights = data?.highlights ?? [];
  const paraphrases = data?.paraphrases ?? [];
  // 関連候補は先頭のページだけに、選んだ言い換えがいまの言葉の提案にあるときだけ出す（違う言葉の URL を書き換えても探さない）
  const paraphrase =
    cursor === undefined ? paraphrases.find((p) => p.q === query.related) : undefined;
  const related = paraphrase && (await relatedResults(api, path, query, paraphrase));
  // カードのブックマークの初期の状態は、結果と関連候補のカードの分をまとめて 1 回で取る
  const bookmarked = await forPage(
    path,
    sectionData(
      listedBookmarks([...(data?.results ?? []), ...(related?.results ?? [])], (noteIds) =>
        api.me.bookmarked({ noteIds }),
      ),
    ),
  );
  const page = listPage(cursor, data && { items: data.results, nextCursor: data.nextCursor });
  const fullTextOnly = fullTextOnlyNotice(query, tSearch);
  const total =
    cursor === undefined && data?.nextCursor === null ? (
      scope === 'bookmarks' ? (
        <BookmarkTotal ids={data.results.map((note) => note.id)} />
      ) : (
        t('noteTotal', { count: data.results.length })
      )
    ) : (
      ''
    );
  const drafts = myDrafts && draftsBesideResults(myDrafts, data?.results ?? []);
  // 自分のノートでは下書きのタグでも絞れる。言葉の照合は検索結果に並べる下書きとそろえる
  const search = besideNotesByAnyone({ ...query, tag: undefined });
  const taggedPath = tag && search ? ownNotesPath({ state: 'all', tag, ...search }) : null;
  const authorLink = (name: string, handle: string) =>
    scope === 'bookmarks' ? (
      <Link
        href={searchPath({ ...query, q: '', author: handle, related: undefined })}
        className={textLink}
      >
        {t('byAuthor', { name, handle })}
      </Link>
    ) : (
      <Link href={userPath(handle)} className={textLink}>
        {name} @{handle}
      </Link>
    );
  const otherMatches = [
    names?.tag ? { id: 'search-tag', label: t('matchingTag') } : null,
    names?.authors.length ? { id: 'search-authors', label: t('matchingAuthors') } : null,
    names?.candidates.length ? { id: 'search-candidates', label: t('authorCandidates') } : null,
    manual && { id: 'search-manual', label: t('manual') },
    books && { id: 'search-books', label: t('books') },
    drafts && { id: 'search-drafts', label: t('myDrafts') },
  ].filter((section) => section !== null);
  const onlyOtherMatches = page.kind === 'none' && otherMatches.length > 0;
  const extraResults = (
    <>
      {manual && <MatchingManual pages={manual} />}
      {books && <MatchingBooks {...books} />}
      {myDrafts && drafts && (
        <section aria-labelledby="search-drafts" className="mb-6">
          <h3 id="search-drafts">{t('myDrafts')}</h3>
          <DraftList drafts={drafts.items} highlights={myDrafts.highlights} />
          {drafts.more && (
            <p className="mt-3 mb-0 text-meta">
              <Link
                href={ownNotesPath({ state: 'all', ...myDrafts.search })}
                className={actionLink}
              >
                {t('allOwnNotes')}
              </Link>
            </p>
          )}
        </section>
      )}
    </>
  );
  return (
    <section aria-labelledby="search-results">
      <h2 id="search-results" className="wrap-anywhere">
        {scope === 'bookmarks' ? t('resultsInBookmarks', { q }) : t('results', { q })}
        {onlyOtherMatches
          ? t('matchedKinds', {
              kinds: otherMatches.map(({ label }) => label).join(t('kindSeparator')),
            })
          : total}
      </h2>
      <ResultStatus
        query={query}
        cursor={cursor}
        kind={page.kind}
        total={
          onlyOtherMatches && names
            ? t('noNotesInTarget', { attachments: data?.attachmentSearch ?? 'off' })
            : total
        }
        matches={otherMatches}
      />
      {names && (
        <ul className="mb-4 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
          {names.tag && (
            <li id="search-tag" className="wrap-anywhere">
              <Link href={tagPath(names.tag)} className={textLink}>
                #{names.tag}
              </Link>
            </li>
          )}
          {names.authors.map(({ id, displayName, handle }, index) => (
            <li key={id} id={index === 0 ? 'search-authors' : undefined} className="wrap-anywhere">
              {authorLink(displayName, handle)}
            </li>
          ))}
          {names.candidates.length > 0 && (
            <li className="w-full wrap-anywhere">
              <details id="search-candidates" open={page.kind === 'none'}>
                <summary className="w-fit py-2">{t('peopleContaining', { q })}</summary>
                <ul className="flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
                  {names.candidates.map(({ id, displayName, handle }) => (
                    <li key={id}>{authorLink(displayName, handle)}</li>
                  ))}
                </ul>
              </details>
            </li>
          )}
        </ul>
      )}
      <SearchConditions
        query={query}
        paraphrases={paraphraseOptions(query, paraphrases, tSearch)}
      />
      {fullTextOnly && (
        <p className={`${hint} mb-4 wrap-anywhere`}>
          {fullTextOnly.text}
          <ListLink href={fullTextOnly.hybridPath} className={textLink}>
            {fullTextOnly.hybridLabel}
          </ListLink>
        </p>
      )}
      <Conditions query={query} authorLabel={authorLabel} />
      {taggedPath && page.kind !== 'none' && (
        <p className="mb-4 text-meta">
          <Link href={taggedPath} className={actionLink}>
            {t('taggedOwnNotes')}
          </Link>
        </p>
      )}
      {/* 0 件でも、意味の近いノートがなかったのか、意味検索を使えなかったのかを区別できるよう結果の前に示す */}
      {data?.semanticSearch === 'unavailable' && (
        <p className={hint}>
          {data.semanticReason === 'temporary'
            ? t('semanticTemporary')
            : data.semanticReason === 'notConfigured'
              ? t('semanticNotConfigured')
              : t('semanticUnavailable')}
        </p>
      )}
      {data?.attachmentSearch === 'failed' && <p className={notice}>{t('attachmentsFailed')}</p>}
      {data?.recentUploads &&
        (data.recentUploads.pending > 0 ||
          data.recentUploads.unreadable > 0 ||
          (page.kind === 'none' && data.recentUploads.read > 0)) && (
          <p className={hint}>
            {t('recentUploads', data.recentUploads)}{' '}
            <a href={path} className={textLink}>
              {t('searchAgain')}
            </a>
          </p>
        )}
      {page.kind !== 'items' && extraResults}
      {otherMatches.length > 0 && page.kind !== 'none' && <h3>{t('notes')}</h3>}
      {data && (
        <SearchUsage
          searchKey={searchPath({ ...query, related: undefined })}
          q={q}
          results={cursor === undefined ? data.results.length : null}
        />
      )}
      <PagedList
        page={page}
        words={listWords(t, 'list')}
        firstPath={searchPath(query)}
        nextPath={(next) => searchPath({ ...query, cursor: next })}
        none={
          <>
            {otherMatches.length === 0 && (
              <p>{t('noNotes', { scope: scope ?? DEFAULT_SEARCH_SCOPE })}</p>
            )}
            <RetryLinks query={query} hasIdentifierTerms={data?.hasIdentifierTerms ?? false} />
            <p className="my-3 flex flex-wrap gap-x-4 gap-y-1">
              {/* 同じ題の自分の下書きが上に出ていれば、それを開けばよい */}
              {!drafts?.items.some((draft) => draft.title.trim() === q) && (
                <NewNoteLink title={q} className={`${actionLink} wrap-anywhere`}>
                  <PenIcon />
                  <span className="min-w-0">{t('write', { q })}</span>
                </NewNoteLink>
              )}
              <Link href={taggedPath ?? ownNotesPath({ state: 'all' })} className={actionLink}>
                {t('ownNotes')}
              </Link>
            </p>
            <details className={`mt-3 ${hint}`}>
              <summary className="w-fit py-2">{t('limits')}</summary>
              {t('none', { target })}
            </details>
          </>
        }
      >
        {(results) =>
          results.map((result, i) => (
            <SearchResultItem
              key={result.id}
              result={result}
              highlights={highlights}
              bookmarked={bookmarked?.has(result.id)}
              q={q}
              match={match}
              back={searchPath({ ...query, cursor })}
              rank={cursor === undefined ? i + 1 : null}
            />
          ))
        }
      </PagedList>
      {page.kind === 'items' && extraResults}
      {paraphrase && (
        <RelatedCandidates
          query={query}
          paraphrase={paraphrase}
          results={related ?? null}
          shownIds={new Set(page.kind === 'items' ? page.items.map((result) => result.id) : [])}
          bookmarked={bookmarked}
        />
      )}
    </section>
  );
}

/** 検索結果の最初のページに出す、一致した自分の下書きの数。残りは自分のノート（/me/notes）で読む */
const DRAFTS_SHOWN = 3;

/**
 * 同じ言葉に一致する自分の下書き。GET /search は公開中の版だけを探すので、別に読む。条件が下書きに合わないか（draftSearchOf）、
 * 読み込めなければ null（検索の結果はそのまま出す）
 */
async function matchingDrafts(api: ApiClient, path: string, query: SearchQuery) {
  return forPage(
    path,
    sectionData(
      (async () => {
        // 自分の名前が要るのは、書いた人で絞っているときだけ
        const search = draftSearchOf(query, query.author ? (await api.me.get()).handle : '');
        if (search === null) return null;
        const page = await api.me.drafts({ ...search, limit: DRAFTS_SHOWN });
        return {
          search,
          drafts: page.drafts,
          more: page.nextCursor !== null,
          highlights: page.highlights,
        };
      })(),
    ),
  );
}

async function matchingNames(api: ApiClient, path: string, query: SearchQuery) {
  const saved = query.scope === 'bookmarks';
  if (besideNotesByAnyone({ ...query, scope: undefined }) === null) return null;
  const { q } = query;
  const [tags, people, suggestions] = await Promise.all([
    saved ? null : forPage(path, sectionData(api.tags.list({}))),
    forPage(path, sectionData(api.authors.list({ q, match: 'exact' }))),
    forPage(path, sectionData(api.authors.list({ q, limit: SUGGESTION_LIMIT }))),
  ]);
  const key = tagKey(tagOfParam(q));
  const tag = tags?.tags.find(({ name }) => tagKey(name) === key)?.name;
  const authors = people?.authors ?? [];
  const candidates = (suggestions?.authors ?? []).filter(
    (candidate) => !authors.some((author) => author.id === candidate.id),
  );
  return tag || authors.length || candidates.length ? { tag, authors, candidates } : null;
}

/** 検索結果の最初のページに出す、一致した本の数。残りは本の一覧（/books）で読む */
const BOOKS_SHOWN = 3;

/**
 * 同じ言葉に題か紹介文が一致する本。GET /search はノートだけを探すので、別に読む。条件が本に合わないか（besideNotesByAnyone）、
 * 一致する本がないか、読み込めなければ null（検索の結果はそのまま出す）
 */
async function matchingBooks(api: ApiClient, path: string, query: SearchQuery) {
  const search = besideNotesByAnyone(query);
  if (search === null) return null;
  const page = await forPage(path, sectionData(api.books.list({ ...search, limit: BOOKS_SHOWN })));
  if (page === null || page.books.length === 0) return null;
  return { books: page.books, allPath: page.nextCursor === null ? null : booksPath(search) };
}

/**
 * 同じ言葉に題か本文が一致する「使い方」のページ。条件が合わないのは本と同じとき（書いた人・タグなど、ノートだけにある条件）。
 * 一致するページがないか、読み込めなければ null（検索の結果はそのまま出す）
 */
async function matchingManual(api: ApiClient, path: string, query: SearchQuery) {
  const search = besideNotesByAnyone(query);
  if (search === null) return null;
  const locale = await getLocale();
  const found = await forPage(path, sectionData(api.manual.list({ ...search, locale })));
  return found === null || found.pages.length === 0 ? null : found.pages;
}

/**
 * 言い換えた言葉の検索の上位（関連候補の枠に出すもの）。元の検索と同じ条件で、言葉だけを言い換えた言葉にして探すので、
 * 一致のしかた・参照する版・読める範囲は元の検索と同じ。読み込めなければ null
 */
async function relatedResults(
  api: ApiClient,
  path: string,
  query: SearchQuery,
  paraphrase: SearchParaphrase,
): Promise<Pick<SearchResponse, 'results' | 'highlights'> | null> {
  return forPage(path, sectionData(api.search(relatedSearchInput(query, paraphrase))));
}

/**
 * 言い換えの関連候補の枠。選んだ言い換えた言葉の検索の上位から、上の検索の結果のページに出したノートを除いて並べる。
 * 上の検索の結果とは見出しで分け、0 件の検索の結果（一致するノートはありません）と取り違えないよう、言い換えた言葉と関連候補であることを書く
 */
function RelatedCandidates({
  query,
  paraphrase,
  results,
  shownIds,
  bookmarked,
}: {
  query: SearchQuery;
  paraphrase: SearchParaphrase;
  results: Pick<SearchResponse, 'results' | 'highlights'> | null;
  shownIds: ReadonlySet<string>;
  bookmarked: ReadonlySet<string> | null;
}) {
  const t = useTranslations('Search');
  const tSearch = useSearchWords();
  const candidates = relatedCandidates(results?.results ?? null, shownIds);
  return (
    <section
      id={RELATED_CANDIDATES_ID}
      aria-labelledby={`${RELATED_CANDIDATES_ID}-heading`}
      className="mt-8"
    >
      <h3 id={`${RELATED_CANDIDATES_ID}-heading`} className="wrap-anywhere">
        {t('related', { q: paraphrase.q })}
      </h3>
      <p className={`${hint} wrap-anywhere`}>
        {t('relatedGuide', { from: paraphrase.from, to: paraphrase.to })}
      </p>
      {candidates.kind === 'failed' ? (
        <ListRetry>{t('relatedFailed')}</ListRetry>
      ) : (
        <p role="status" className={`${hint} wrap-anywhere`}>
          {relatedStatus(paraphrase.q, candidates.kind, tSearch)}
        </p>
      )}
      {candidates.kind === 'items' && (
        // 戻ったときのフォーカスは上の検索の結果の一覧（ReturnableList）だけが戻す。手掛かりは 1 つなので、ここでは残さない
        <ul className={noteList}>
          {candidates.items.map((result) => (
            <SearchResultItem
              key={result.id}
              result={result}
              highlights={results?.highlights ?? []}
              bookmarked={bookmarked?.has(result.id)}
              q={paraphrase.q}
              match={query.match}
              back={`${searchPath(query)}#${RELATED_CANDIDATES_ID}`}
            />
          ))}
        </ul>
      )}
      <p className="mt-3 mb-0 wrap-anywhere text-meta">
        <ListLink href={paraphraseSearchPath(query, paraphrase)}>
          {t('relatedAll', { q: paraphrase.q })}
        </ListLink>
      </p>
    </section>
  );
}

/**
 * 条件を変えて探し直すと、画面はそのままで中身だけが替わるので、結果が変わったことを読み上げる（lib/search-display.ts の searchStatus）。
 * 先頭のページだけに出す（続きのページは、0 件のページと終わりの案内を読み上げる）
 */
function ResultStatus({
  query,
  cursor,
  kind,
  matches = [],
  total = '',
}: {
  total?: ReactNode;
  query: SearchQuery;
  cursor: string | undefined;
  kind: ListPage<unknown>['kind'];
  matches?: readonly { id: string; label: string }[];
}) {
  const t = useTranslations('Search');
  const tSearch = useSearchWords();
  if (cursor !== undefined) return null;
  const onlyOthers = kind === 'none' && matches.length > 0;
  return (
    <p role="status" className={matches.length ? 'flex flex-wrap gap-x-4 text-meta' : 'sr-only'}>
      <span className="sr-only">{searchStatus(query, kind, tSearch, matches.length > 0)}</span>
      {matches.length > 0 && kind === 'items' && <span>{t('notes')}</span>}
      {matches.map(({ id, label }) => (
        <a key={id} className={textLink} href={`#${id}`}>
          {label}
        </a>
      ))}
      {total && <span className={onlyOthers ? undefined : 'sr-only'}>{total}</span>}
    </p>
  );
}

interface RetryLinksProps {
  query: SearchQuery;
  /** 言葉に識別子の語があるか（検索の応答） */
  hasIdentifierTerms: boolean;
}

/**
 * 一致がないときの、条件を 1 つだけ変えて探し直すリンク。候補を確かめる検索がすぐ済めば 0 件の案内と一緒に出し、
 * 待たせるときは案内を先に出す
 */
function RetryLinks(props: RetryLinksProps) {
  return <SkeletonWhenSlow kind="rows" content={FoundRetries(props)} />;
}

/**
 * 候補（lib/search-display.ts の searchRetries と shorterSearches）ごとに、読む人の権限で実際に検索し、ノートが見つかるものだけを出す。なければ見出しごと出さない。
 * 索引が古いと続きがあっても少なく返るので、件数を見せない候補でも limit を絞らない
 */
async function FoundRetries({ query, hasIdentifierTerms }: RetryLinksProps) {
  const t = await getTranslations('Search');
  const api = await serverApi();
  const path = searchPath(query);
  const words = await searchWords();
  const found = async (candidates: readonly SearchRetry[]) => {
    const tried = await Promise.all(
      candidates.map(async (retry) => ({
        ...retry,
        count: retryCount(
          retry.query.q === ''
            ? await firstFoundPage((cursor) => filteredNotes(api, path, retry.query, cursor))
            : await firstFoundPage((cursor) => noteResults(api, path, retry.query, cursor)),
          t,
        ),
      })),
    );
    return tried.filter((retry) => retry.count !== null);
  };
  const foundShorter = async () => {
    for (const candidates of shorterSearches(query, words)) {
      const shorter = await found(candidates);
      if (shorter.length > 0) return shorter.slice(0, SHORTER_SEARCHES_SHOWN);
    }
    return [];
  };
  const retries = (
    await Promise.all([foundShorter(), found(searchRetries(query, words, hasIdentifierTerms))])
  ).flat();
  if (retries.length === 0) return null;
  return (
    <div className="mt-4">
      <h3 id="search-retries" className="m-0 text-body">
        {t('retries')}
      </h3>
      <ul aria-labelledby="search-retries" className="mt-2 mb-0 grid list-none gap-1 p-0">
        {retries.map((retry) => (
          <li key={retry.path} className="wrap-anywhere">
            <ListLink href={retry.path} className={actionLink}>
              {retry.label}
              {retry.showsCount && retry.count}
            </ListLink>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * 探す範囲・並び順・探すところ・期間を開いて選ぶ。閉じても選んだ条件を見せる。
 * 条件を変えたら続きの位置を捨てて先頭から読み直す
 */
function SearchConditions({
  query,
  paraphrases,
}: {
  query: SearchQuery;
  paraphrases: readonly SearchOption[];
}) {
  const t = useTranslations('Search');
  const tCondition = useTranslations('SearchConditions');
  const options = searchOptions(query, tCondition);
  return (
    <div className="mb-4 grid gap-1 text-meta pointer-coarse:gap-0">
      {paraphrases.length > 0 && <OptionLinks label={t('relatedOptions')} options={paraphrases} />}
      <details>
        <summary className="w-fit text-muted pointer-coarse:py-2">
          {t('targetAndPeriod')} ·{' '}
          {Object.values(options)
            .flat()
            .filter((option) => option.current)
            .map((option) => option.label)
            .join(' · ')}
        </summary>
        <div className="mt-1 grid gap-1 pointer-coarse:gap-0">
          <OptionLinks label={t('scope')} options={options.scope} />
          <OptionLinks label={t('sort')} options={options.sort} />
          <OptionLinks label={t('target')} options={options.target} />
          <OptionLinks label={t('period')} options={options.period} />
        </div>
      </details>
    </div>
  );
}

/** 条件の選択肢のリンク。いま選んでいるものは太字にし、aria-current を付ける */
function OptionLinks({ label, options }: { label: string; options: readonly SearchOption[] }) {
  return (
    <fieldset className="flex flex-wrap items-center gap-x-3 gap-y-1 pointer-coarse:gap-y-0">
      <legend className="float-left text-muted">{label}</legend>
      {options.map((option) => (
        <Link
          key={option.label}
          href={option.path}
          aria-current={option.current ? 'page' : undefined}
          className={`inline-flex items-center ${touchTarget} ${option.current ? 'font-semibold text-fg no-underline' : ''}`}
        >
          {option.label}
        </Link>
      ))}
    </fieldset>
  );
}
