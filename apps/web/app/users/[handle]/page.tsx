import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { PenIcon } from '../../../components/ui/icons';
import { ClientMessages } from '../../../i18n/client-messages';
import { forPage, serverApi } from '../../../lib/api-server';
import { followChoice } from '../../../lib/follows';
import { getNoteWords } from '../../../lib/get-note-words';
import { userPath } from '../../../lib/note-display';
import { sectionData } from '../../../lib/page-failure';
import { dataTitle } from '../../../lib/page-title';
import { tagBar } from '../../../lib/tag-bar';
import { EmptyState } from '../../empty-state';
import { FollowButtons } from '../../follow-buttons';
import { Interests } from '../../interests';
import { ListStart } from '../../list-start';
import { NoteItem } from '../../note-item';
import { Pager } from '../../paged-list';
import { SearchForm } from '../../search-form';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { card, hint, linkButton, noteList } from '../../styles';
import { TagBar } from '../../tag-bar';
import { UserAvatar } from '../../user-avatar';

import { CommonGround } from './common-ground';

type Params = Promise<{ handle: string }>;
type SearchParams = Promise<{ cursor?: string | string[]; tag?: string | string[] }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { authorName } = await getNoteWords();
  // ページの中身と違い、復号した値が渡ってくる（tags/[tag]/page.tsx と同じ）
  const { handle } = await params;
  return dataTitle((await serverApi()).users.get({ handle }).then(authorName));
}

/**
 * 人のページ。上に本人が書いた自己紹介（設定の画面で書く）を出し、その下にその人の読めるノートを、更新した日時の新しい順に並べる（中身は GET /notes の author）。
 * 上には、読む人との接点（同じタグ・興味、リンク、コメント）と、よく書くタグ（押すとそのタグに絞る。?tag=）と、本人が選んだ「まず読んでほしいノート」（読む画面で選ぶ）も出す。
 * 自分のページでは、まだ公開していない下書きと非公開のノートも並ぶので、自分のノートの一覧を兼ねる。
 * ほかの人のページでは「フォロー」でその人をフォローでき、トップの「フォロー中」に並ぶ。「ミュート」にすると、トップと新着の知らせに出なくなる
 * （このページでは読める）。無効になった人は、いましている方を、やめるためだけに出す。
 * いない人は 404。ログインが要る
 */
export default function UserPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  return (
    <main data-layout="list">
      <SkeletonWhenSlow kind="list" content={UserNotes({ params, searchParams })} />
    </main>
  );
}

/** 「よく書くタグ」に並べる数 */
const AUTHOR_TAG_LIMIT = 5;

/** 仮見出しを取る、まだ公開していない下書きの数（GET /me/drafts の上限）。更新の新しい順なので、これより古い下書きは「無題」と出る */
const DRAFTS_WITH_HEADING = 100;

/** handle の人のページの、tag に絞り、cursor の位置から始まるパス */
const pagePath = (handle: string, { tag, cursor }: { tag?: string; cursor?: string }) => {
  const query = new URLSearchParams({ ...(tag && { tag }), ...(cursor && { cursor }) });
  return query.size === 0 ? userPath(handle) : `${userPath(handle)}?${query}`;
};

async function UserNotes({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const t = await getTranslations('User');
  const { authorName } = await getNoteWords();
  // パスの値は URL のエンコードのまま渡ってくる
  const handle = decodeURIComponent((await params).handle);
  const { cursor, tag: tagParam } = await searchParams;
  const after = typeof cursor === 'string' ? cursor : undefined;
  const tag = typeof tagParam === 'string' && tagParam !== '' ? tagParam : undefined;
  const path = pagePath(handle, { tag, cursor: after });
  const api = await serverApi();
  const [user, me, { notes, nextCursor }, follows, written, common] = await Promise.all([
    forPage(path, api.users.get({ handle })),
    // 自分のページかを決める。取れなければ、自分のページかで変わる操作（フォロー・自己紹介の編集）を出さない
    forPage(path, sectionData(api.me.get())),
    forPage(path, api.notes.list({ author: handle, tag, cursor: after })),
    // フォローの状態を取れなければ、ボタンを出さない（一覧はそのまま出す）
    forPage(path, sectionData(api.me.follows.list())),
    // よく書くタグも、取れなければ出さない
    forPage(path, sectionData(api.tags.list({ author: handle }))),
    // 自分のページと、無効になった人では空が返る
    forPage(path, sectionData(api.users.commonGround({ handle }))),
  ]);
  const mine = user.id === me?.id;
  // 題のない下書きは、下書きの一覧と同じ仮見出しで見分けられるようにする。取れなければ「無題」のまま出す
  const untitled = mine && notes.some((note) => !note.published && note.title.trim() === '');
  const drafts = untitled
    ? await forPage(
        path,
        sectionData(api.me.drafts({ state: 'unpublished', limit: DRAFTS_WITH_HEADING })),
      )
    : null;
  const headings = new Map(drafts?.drafts.map((draft) => [draft.id, draft.provisionalTitle]));
  const choice = follows && followChoice(follows, { kind: 'author', handle });
  // 自分はフォローもミュートもできない。無効になった人は、していればやめられるよう出す
  const followable =
    follows !== null && me !== null && !mine && (!user.disabled || choice !== null);
  // 無効になった人は、ノートの一覧のほかを出さない
  const tags = user.disabled
    ? []
    : tagBar(written?.tags ?? [], { limit: AUTHOR_TAG_LIMIT, current: tag });
  // 絞り込んだ一覧と続きのページでは、一覧だけを見せる
  const picked = tag === undefined && after === undefined ? user.pickedNotes : [];
  return (
    <>
      <section aria-label={t('profile')} className={`${card} mb-6 grid gap-4 py-6`}>
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex min-w-0 items-center gap-4">
            <UserAvatar user={user} size="large" />
            <div className="min-w-0">
              <h1 className="wrap-anywhere m-0">{authorName(user)}</h1>
              {/* 無効になった人は名前を「退職者」にしているので、ユーザー名も自己紹介も出さない */}
              {!user.disabled && (
                <p className={`${hint} wrap-anywhere m-0 mt-1 flex flex-wrap gap-x-3`}>
                  {user.introduction?.affiliation && <span>{user.introduction.affiliation}</span>}
                  <span>@{user.handle}</span>
                  {/* 表示名だけではだれなのか分からないので、メールアドレスも出す */}
                  {user.email !== null && <a href={`mailto:${user.email}`}>{user.email}</a>}
                </p>
              )}
            </div>
          </div>
          {followable && (
            <ClientMessages names={['Follow']}>
              <FollowButtons
                target={{ kind: 'author', handle }}
                initial={choice}
                releaseOnly={user.disabled}
              />
            </ClientMessages>
          )}
          {mine && (
            <Link href="/settings#introduction" className={linkButton('default', 'small')}>
              <PenIcon />
              {t('editIntroduction')}
            </Link>
          )}
        </div>
        {user.introduction?.bio && <p className="wrap-anywhere m-0">{user.introduction.bio}</p>}
        {user.introduction !== null && <Interests introduction={user.introduction} titleAs="h2" />}
        {tags.length > 0 && (
          <nav aria-label={t('tags')}>
            <p className={`${hint} m-0 mb-1`}>{t('tags')}</p>
            <TagBar
              items={tags}
              hrefOf={(name) => pagePath(handle, { tag: name })}
              clearHref={userPath(handle)}
              className="m-0"
            />
          </nav>
        )}
        {common !== null && <CommonGround name={authorName(user)} items={common.items} />}
      </section>
      {picked.length > 0 && (
        <>
          <h2>{t('picked')}</h2>
          <ul className={noteList}>
            {picked.map((note) => (
              // 選んだあとに管理者がほかの人へ引き継いだノートは、だれのノートかが分かるように書いた人を出す
              <NoteItem key={note.id} note={note} showAuthor={note.author.id !== user.id} />
            ))}
          </ul>
          <h2>{t('notes')}</h2>
        </>
      )}
      {mine && <p>{t('mine')}</p>}
      {/* 無効になった人はユーザー名を出さないので、ユーザー名を送る検索欄も出さない */}
      {notes.length > 0 && !user.disabled && (
        <div className="mb-4">
          {/* 自分のページから探すと、検索の結果のページが自分の下書きも一緒に出す */}
          <SearchForm author={user.handle} label={t('search', { user: authorName(user) })} />
        </div>
      )}
      <ListStart at={path} label={t('notes')}>
        {notes.length === 0 ? (
          tag !== undefined ? (
            <EmptyState>{t('noneTagged', { tag })}</EmptyState>
          ) : mine ? (
            <EmptyState action={{ href: '/notes/new', icon: <PenIcon />, label: t('writeFirst') }}>
              {t('noneMine')}
            </EmptyState>
          ) : (
            <EmptyState>{t('none')}</EmptyState>
          )
        ) : (
          <ul className={noteList}>
            {notes.map((note) => (
              <NoteItem
                key={note.id}
                note={note}
                showAuthor={false}
                provisionalTitle={headings.get(note.id)}
              />
            ))}
          </ul>
        )}
        <Pager
          more={t('next')}
          next={nextCursor === null ? null : pagePath(handle, { tag, cursor: nextCursor })}
          continued={false}
          firstPath={pagePath(handle, { tag })}
        />
      </ListStart>
    </>
  );
}
