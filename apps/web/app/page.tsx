import { FEED_RULES } from '@knowledge/contract';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { type ReactElement, Suspense } from 'react';
import { PenIcon, SearchIcon } from '../components/ui/icons';
import { ClientMessages } from '../i18n/client-messages';
import type { Words } from '../i18n/words';
import type { MyFollows } from '../lib/api';
import { findForPage, forPage, sectionForPage, serverApi } from '../lib/api-server';
import {
  FEED_VIEW_COOKIE,
  parseFeedView,
  readableFeedRevisions,
  repeatedNoteIds,
} from '../lib/feed-rows';
import { guidePath } from '../lib/help';
import {
  type HomeList,
  type HomePosition,
  homeListPath,
  homePosition,
  homeTabs,
} from '../lib/home-lists';
import type { ListWords } from '../lib/list-page';
import { listPage } from '../lib/list-page';
import { listedBookmarks } from '../lib/listed-bookmarks';
import { followNewsReadThrough } from '../lib/notification-display';
import { sectionData } from '../lib/page-failure';
import { settlesWithin } from '../lib/settles-within';
import { AiGeneratedSwitch } from './ai-generated-switch';
import { EmptyState } from './empty-state';
import { FeedCheck, FeedCheckBar } from './feed-check';
import { FeedRows, FeedViewSwitch } from './feed-rows';
import { FollowedLinks } from './followed-links';
import { HomeNoteItem } from './home-note-item';
import { ListLink } from './list-start';
import { FollowNewsReader } from './notification-bell';
import { PagedList } from './paged-list';
import { PopularTags } from './popular-tags';
import { ReadAllUnread } from './read-all-unread';
import { RereadAfterReading } from './reread-after-reading';
import { SavedSearchLinks } from './saved-searches';
import { SectionSwitch } from './section-switch';
import { SkeletonWhenSlow } from './skeleton-when-slow';
import { currentTab, hint, homeColumns, otherTab, textLink } from './styles';
import { UnreadCount } from './unread-count';
import { WelcomeCard } from './welcome-card';

/** 一覧の切り替えを出す前に、未読の数を待つ時間の上限（ミリ秒） */
const UNREAD_COUNT_WAIT_MS = 100;

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/**
 * トップ。人気のタグ（広い画面では一覧の右、狭い画面では一覧の上）のほかに、「すべての更新」（初め）・「未読」・「フィード」・「フォロー中」を切り替え、一度に 1 つの一覧を出す（どの一覧があるかは lib/home-lists.ts の表）。
 * どれもログインが要る。出している一覧だけを取り、カードのブックマークの初期の状態はその一覧の分をまとめて 1 回で取る（本人の Cookie で取り、共有のキャッシュには載せない）。
 * どの一覧でも、ほかの人のノートはカードの上でミュートできる（home-note-item.tsx）。自分のノートかを見分けるため、だれが見ているかも取る。
 * 一覧を取れなければ一覧の場所に再試行を出し、人気のタグ・切り替えはそのまま使える。ノートを探す・新しいノートを書く・タグの一覧へはヘッダーから移る
 */
export default function Home({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main data-layout="list" className={homeColumns}>
      <div>
        {/* 名前はヘッダーにあるので、見出しは読み上げにだけ出す */}
        <h1 className="sr-only">knowledge</h1>
        <SectionSwitch section="notes" />
        <Suspense fallback={null}>
          <HomeWelcome searchParams={searchParams} />
        </Suspense>
      </div>
      {/* 検索はどの画面でも同じヘッダーの検索を使い、トップに入力欄を二重に置かない */}
      <div className="min-h-6 xl:col-start-2 xl:row-span-2 xl:row-start-1 xl:pt-2">
        <Suspense fallback={null}>
          <HomePopularTags searchParams={searchParams} />
        </Suspense>
      </div>
      <div>
        {/* この端末に保存した検索。保存がなければ何も出さない */}
        <ClientMessages names={['SavedSearches', 'SearchConditions', 'CopyLink']}>
          <SavedSearchLinks />
        </ClientMessages>
        <HomeLists searchParams={searchParams} />
      </div>
    </main>
  );
}

/** いま出している一覧の、いまの位置のパス（ログインが切れたときの戻り先） */
async function herePath(searchParams: SearchParams): Promise<string> {
  const { list, cursors, aiGenerated } = homePosition(await searchParams);
  return homeListPath(list, { cursor: cursors[list], aiGenerated });
}

/** 「このサイトについて」をまだ見ていない人への案内。見たか分からないとき（取れないとき）は出さない */
async function HomeWelcome({ searchParams }: { searchParams: SearchParams }) {
  const [api, here, locale] = await Promise.all([serverApi(), herePath(searchParams), getLocale()]);
  const me = await sectionForPage(here, api.me.get());
  if (me === null || me.siteGuideSeen) return null;
  const guide = await sectionForPage(here, api.siteGuide({ locale }));
  return (
    <ClientMessages names={['WelcomeCard']}>
      <WelcomeCard startHere={guide?.startHere ?? null} />
    </ClientMessages>
  );
}

/** トップの人気のタグ。ログインが切れたときは、一覧と同じく送った位置のまま戻る */
async function HomePopularTags({ searchParams }: { searchParams: SearchParams }) {
  return <PopularTags path={await herePath(searchParams)} beside />;
}

/** 一覧の中身が受け取るもの。cursor はその一覧の続きの位置で、ほかの一覧の位置は受け取らない */
type ListViewProps = { cursor?: string } & Pick<HomePosition, 'aiGenerated'>;

/** 一覧ごとの中身 */
const listViews: Record<HomeList, (props: ListViewProps) => Promise<ReactElement>> = {
  updates: (props) => PublishedNotes({ list: 'updates', ...props }),
  unread: (props) => PublishedNotes({ list: 'unread', ...props }),
  feed: Feed,
  following: Following,
};

/** 一覧の切り替えと、選んだ一覧の 1 行の説明と中身 */
async function HomeLists({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Home');
  const position = homePosition(await searchParams);
  const { list, aiGenerated } = position;
  const content = HomeListContent(position);
  const unreadCount = await quickUnreadCount(aiGenerated, content);
  return (
    <>
      {/* スマートフォンでは一覧の切り替えが 1 行に収まらないので、折り返した行の空きに AI 生成の切り替えを並べる */}
      <div className="mt-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 max-sm:mt-4 max-sm:justify-start max-sm:gap-1 xl:first:mt-0">
        <nav aria-label={t('switchLists')} className="max-sm:contents">
          <ul className="m-0 flex list-none flex-wrap gap-1 p-0 max-sm:contents">
            {homeTabs(position).map((item) => (
              <li key={item.list}>
                <Link
                  href={item.href}
                  aria-current={item.current ? 'page' : undefined}
                  title={t(`lists.${item.list}.description`)}
                  className={item.current ? currentTab : otherTab}
                >
                  {t(`lists.${item.list}.label`)}
                  {item.list === 'unread' && (
                    <ClientMessages names={['UnreadNotes']}>
                      <UnreadCount
                        key={aiGenerated}
                        initial={unreadCount}
                        aiGenerated={aiGenerated}
                      />
                    </ClientMessages>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <AiGeneratedSwitch
          hidden={aiGenerated === 'hide'}
          href={homeListPath(list, { aiGenerated: aiGenerated ? undefined : 'hide' })}
        />
      </div>
      <section id="notes-list" tabIndex={-1} aria-labelledby="home-list" className="mt-3">
        <h2 id="home-list" className="sr-only">
          {t(`lists.${list}.label`)}
        </h2>
        {/* 何を並べるかは読み上げと切り替えの title で伝え、画面にはいつも出さない（一覧の名前で見当が付くため） */}
        <p className="sr-only">{t(`lists.${list}.description`)}</p>
        {/* 切り替えたら、すぐ届く一覧はそのまま替え、待たせるときは前の一覧を残さずに読み込み中の形を出す */}
        <ClientMessages names={['Follow']}>
          <SkeletonWhenSlow
            key={homeListPath(list, { aiGenerated })}
            kind="list"
            content={content}
          />
        </ClientMessages>
      </section>
    </>
  );
}

/** 「未読」に添える数。あとから出すと切り替えの並びがずれるので、すぐ数えられれば初めから出す。一覧（content）が先に届いたら待たない。間に合わないか数えられなければ 0 にし、画面で数え直す */
async function quickUnreadCount(
  aiGenerated: HomePosition['aiGenerated'],
  content: Promise<unknown>,
): Promise<number> {
  const api = await serverApi();
  let counted = 0;
  const counting = api.me.unreadCount({ aiGenerated }).then(({ count }) => {
    counted = count;
  });
  // 一覧の失敗は、一覧を出す所が受け取る
  await settlesWithin(Promise.race([counting, content]), UNREAD_COUNT_WAIT_MS);
  return counted;
}

/** 「ノート一覧へ」の飛び先は読み込み中にも必要なので、一覧の中身だけを待つ */
async function HomeListContent(position: HomePosition) {
  const { aiGenerated } = position;
  const cursor = position.cursors[position.list];
  const [list, muted] = await Promise.all([
    listViews[position.list]({ cursor, aiGenerated }),
    MutedNote({ path: homeListPath(position.list, { cursor, aiGenerated }) }),
  ]);
  return (
    <>
      {list}
      {muted}
    </>
  );
}

/** 一覧の続きと終わりの言葉 */
const listWords = (t: Words<'Home'>, list: HomeList): ListWords => ({
  label: t(`lists.${list}.label`),
  more: t(`lists.${list}.more`),
  end: t(`lists.${list}.end`),
});

/** AI 生成を除いて何も並ばないとき。ノートがまだないのか、除いたからかを取り違えないよう、除いていることと戻し方を伝える */
function NoneButAiGenerated({ list }: { list: HomeList }) {
  const t = useTranslations('Home');
  return (
    <EmptyState>
      {t.rich('noneButAiGenerated', {
        a: (text) => (
          <ListLink href={homeListPath(list)} className={textLink}>
            {text}
          </ListLink>
        ),
      })}
    </EmptyState>
  );
}

/**
 * 公開したノートを、公開の新しい順に（GET /notes の state=published）。自分のまだ公開していないノートは「自分のノート」に並ぶ。
 * 「すべての更新」はすべて、「未読」は自分がまだ読んでいない、ほかの人のノートだけ（unread=only）を並べる。
 * 閲覧を送れず読み位置だけ残ることがあるため、「未読」では読んだ後の更新を調べない。
 */
async function PublishedNotes({
  list,
  cursor,
  aiGenerated,
}: { list: 'updates' | 'unread' } & ListViewProps) {
  const t = await getTranslations('Home');
  const pathAt = (at?: string) => homeListPath(list, { cursor: at, aiGenerated });
  const here = pathAt(cursor);
  const unread = list === 'unread' ? 'only' : undefined;
  const api = await serverApi();
  const openedAt = new Date().toISOString();
  const [data, me] = await Promise.all([
    forPage(
      here,
      sectionData(
        api.notes.list({ state: 'published', muted: 'hide', unread, aiGenerated, cursor }),
      ),
    ),
    forPage(here, sectionData(api.me.get())),
  ]);
  const bookmarked = await forPage(
    here,
    sectionData(listedBookmarks(data?.notes ?? [], (noteIds) => api.me.bookmarked({ noteIds }))),
  );
  return (
    <>
      {unread && <RereadAfterReading ids={data?.notes.map((note) => note.id) ?? []} />}
      {unread && cursor === undefined && (
        <ClientMessages names={['UnreadNotes']}>
          <ReadAllUnread
            listed={(data?.notes.length ?? 0) > 0}
            openedAt={openedAt}
            aiGenerated={aiGenerated}
          />
        </ClientMessages>
      )}
      <PagedList
        words={listWords(t, list)}
        firstPath={pathAt()}
        nextPath={pathAt}
        page={listPage(cursor, data && { items: data.notes, nextCursor: data.nextCursor })}
        none={
          aiGenerated ? (
            <NoneButAiGenerated list={list} />
          ) : unread ? (
            <EmptyState>{t('unreadNone')}</EmptyState>
          ) : (
            <EmptyState action={{ href: '/notes/new', icon: <PenIcon />, label: t('writeNote') }}>
              {t.rich('noNotes', {
                a: (text) => (
                  <Link href={guidePath('getting-started')} className={textLink}>
                    {text}
                  </Link>
                ),
              })}
            </EmptyState>
          )
        }
      >
        {(notes) =>
          notes.map((note) => (
            <HomeNoteItem
              key={note.id}
              note={note}
              publishedRevision={list === 'updates' ? note.publishedRevision : null}
              bookmarked={bookmarked?.has(note.id)}
              viewerId={me?.id ?? null}
            />
          ))
        }
      </PagedList>
    </>
  );
}

/**
 * フィードに流れた公開（GET /feed）を届いた新しい順に。この端末に残した前回の確認位置（feed-check.tsx）との境目に線を引き、
 * 先頭のページの上に「ここまで確認」を出す。確認位置は利用者ごとなので、だれが見ているかも取る（取れなければ確認位置を示さない）。
 * 同じノートの掲載は、このページの中で線をまたがずに 1 枚にまとめ（feed-rows.tsx。並べ方は端末の Cookie で時系列に戻せる）、
 * 旧版の掲載があるノートは、閲覧可能な版の一覧から当時の題を取り、読める旧版だけリンクする
 */
async function Feed({ cursor, aiGenerated }: ListViewProps) {
  const t = await getTranslations('Home');
  const pathAt = (at?: string) => homeListPath('feed', { cursor: at, aiGenerated });
  const here = pathAt(cursor);
  const api = await serverApi();
  const [data, me, view] = await Promise.all([
    forPage(here, sectionData(api.feed({ muted: 'hide', aiGenerated, cursor }))),
    forPage(here, sectionData(api.me.get())),
    cookies().then((jar) => parseFeedView(jar.get(FEED_VIEW_COOKIE)?.value)),
  ]);
  const items = data?.items ?? [];
  const [bookmarked, readable] = await Promise.all([
    forPage(
      here,
      sectionData(
        listedBookmarks(
          items.map((item) => item.note),
          (noteIds) => api.me.bookmarked({ noteIds }),
        ),
      ),
    ),
    readableFeedRevisions(items, (id) =>
      findForPage(here, sectionData(api.revisions.list({ id }))),
    ),
  ]);
  const page = listPage(cursor, data);
  return (
    <ClientMessages names={['FeedCheck', 'FeedRows', 'NoteItem']}>
      <FeedCheck
        userId={me?.id ?? null}
        seqs={page.kind === 'items' ? page.items.map((item) => item.seq) : []}
        continued={cursor !== undefined}
      >
        {/* 取れたときだけ、流れる条件を出す。流れたものがないときは開いておく（AI 生成を除いてないだけなら、条件のせいではないので開かない） */}
        {page.kind !== 'failed' && (
          <FeedRules open={page.kind === 'none' && !aiGenerated} aiGenerated={aiGenerated} />
        )}
        {/* AI 生成を除いていれば、見せていない項目があるかもしれないので、先頭までを確認済みにさせない */}
        {aiGenerated ? <p className={hint}>{t('filteredCheck')}</p> : <FeedCheckBar />}
        {/* 並べ方を変えて見え方が変わるのは、同じノートが 2 回以上並ぶページだけ */}
        {repeatedNoteIds(items).size > 0 && <FeedViewSwitch initial={view} />}
        <PagedList
          words={listWords(t, 'feed')}
          firstPath={pathAt()}
          nextPath={pathAt}
          page={page}
          none={
            aiGenerated ? (
              <NoneButAiGenerated list="feed" />
            ) : (
              <EmptyState>{t('feedNone')}</EmptyState>
            )
          }
        >
          {(listed) => (
            <FeedRows
              items={listed}
              initialView={view}
              bookmarked={bookmarked && [...bookmarked]}
              readable={readable}
              viewerId={me?.id ?? null}
            />
          )}
        </PagedList>
      </FeedCheck>
    </ClientMessages>
  );
}

/**
 * フォロー中（GET /me/follows/notes）。フォローしたタグと人のノートを、すべての更新と同じ範囲・並びで、両方に当たっても 1 回ずつ並べ、
 * カードに掲載理由を添える。上にフォローしているタグと人を並べ、それぞれのページでフォローをやめられる。
 * 何もフォローしていなければ、設定で人を探すリンクとタグの一覧へのリンクを出す。
 */
async function Following({ cursor, aiGenerated }: ListViewProps) {
  const t = await getTranslations('Home');
  const pathAt = (at?: string) => homeListPath('following', { cursor: at, aiGenerated });
  const here = pathAt(cursor);
  const api = await serverApi();
  const [me, follows, data, news] = await Promise.all([
    forPage(here, sectionData(api.me.get())),
    forPage(here, sectionData(api.me.follows.list())),
    forPage(here, sectionData(api.me.follows.notes({ aiGenerated, cursor }))),
    // 先頭のページを開いたら、ベルに出しているフォロー中の新着を既読にする。AI 生成を除いていれば、見せていない新着があるかもしれないので既読にしない
    cursor === undefined && !aiGenerated
      ? forPage(here, sectionData(api.notifications.list({ limit: 1 })))
      : null,
  ]);
  const bookmarked = await forPage(
    here,
    sectionData(
      listedBookmarks(
        (data?.items ?? []).map((item) => item.note),
        (noteIds) => api.me.bookmarked({ noteIds }),
      ),
    ),
  );
  const readThrough = followNewsReadThrough(data, news);
  const nothingFollowed = follows !== null && follows.tags.length + follows.authors.length === 0;
  return (
    <>
      {readThrough !== undefined && <FollowNewsReader through={readThrough} />}
      {follows !== null && !nothingFollowed && <FollowedTargets follows={follows} />}
      <PagedList
        words={listWords(t, 'following')}
        firstPath={pathAt()}
        nextPath={pathAt}
        page={listPage(cursor, data)}
        none={
          nothingFollowed ? (
            <EmptyState action={{ href: '/tags', icon: <SearchIcon />, label: t('findTags') }}>
              {t('nothingFollowed')}
              <span className="mt-3 block">
                <Link href="/settings#follows" className={textLink}>
                  {t('findPeople')}
                </Link>
              </span>
            </EmptyState>
          ) : aiGenerated ? (
            <NoneButAiGenerated list="following" />
          ) : (
            <EmptyState>{t('followingNone')}</EmptyState>
          )
        }
      >
        {(items) =>
          items.map((item) => (
            <HomeNoteItem
              key={item.note.id}
              note={item.note}
              followed={item.reasons}
              followedRevision={item.publishedRevision}
              bookmarked={bookmarked?.has(item.note.id)}
              viewerId={me?.id ?? null}
            />
          ))
        }
      </PagedList>
    </>
  );
}

/** 一覧の終わりに、ミュートしているノート・人・タグを除いていることと、変える所を示す。ミュートがなければ（取れなければ）出さない */
async function MutedNote({ path }: { path: string }) {
  const api = await serverApi();
  const follows = await forPage(path, sectionData(api.me.follows.list()));
  if (follows === null) return null;
  const { mutedNotes, mutedTags, mutedAuthors } = follows;
  if (mutedNotes.length + mutedTags.length + mutedAuthors.length === 0) return null;
  const t = await getTranslations('Home');
  return (
    <p className={`${hint} mt-6 text-center`}>
      {t.rich('mutedHidden', {
        a: (text) => (
          <Link href="/settings?follows=muted#follows" className={`${textLink} whitespace-nowrap`}>
            {text}
          </Link>
        ),
      })}
    </p>
  );
}

/** フォローしているタグと人。押すとそのページに移り、そこでフォローをやめられる。無効になった人は名前を「退職者」にして、やめられるよう残す */
function FollowedTargets({ follows }: { follows: MyFollows }) {
  const t = useTranslations('Home');
  return (
    <div className={`mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 ${hint}`}>
      <span>
        {t.rich('followedTargets', {
          span: (text) => <span className="sr-only">{text}</span>,
        })}
      </span>
      <FollowedLinks follows={follows} />
    </div>
  );
}

/**
 * フィードに流れる条件の説明。項目があってもなくても、一覧の説明の下から開ける。
 * 公開しても流れないノート（短い、変えた行が少ない、直近に流した）があるので、公開すれば流れるとも、小さな修正が届くとも書かない。
 * 更新は変えた行の文字数で決まるので、長い 1 行の一部を直しただけでも流れうることを伝える。流れなかったものも「すべての更新」には並ぶ
 */
function FeedRules({ open, aiGenerated }: { open: boolean } & Pick<HomePosition, 'aiGenerated'>) {
  const t = useTranslations('Home');
  return (
    <details open={open} className={`mb-3 ${hint}`}>
      <summary>{t('feedRules')}</summary>
      <p className="mt-2 mb-1">{t('feedRulesIntro')}</p>
      <ul className="m-0 grid gap-1 pl-5">
        <li>{t('feedRuleNew', { newNoteMinChars: FEED_RULES.newNoteMinChars })}</li>
        <li>
          {t('feedRuleUpdate', {
            updateMinAddedChars: FEED_RULES.updateMinAddedChars,
            updateMinPercent: FEED_RULES.updateMinPercent,
            cooldownHours: FEED_RULES.cooldownHours,
          })}
        </li>
      </ul>
      <p className="mt-1 mb-0">
        {t.rich('feedRulesCount', {
          a: (text) => (
            <Link href={homeListPath('updates', { aiGenerated })} className={textLink}>
              {text}
            </Link>
          ),
        })}
      </p>
    </details>
  );
}
