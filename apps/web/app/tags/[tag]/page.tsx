import { noteTag } from '@knowledge/contract';
import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { ClientMessages } from '../../../i18n/client-messages';
import { forPage, serverApi } from '../../../lib/api-server';
import { followChoice } from '../../../lib/follows';
import { tagPath } from '../../../lib/note-display';
import { sectionData } from '../../../lib/page-failure';
import { sharedTagName } from '../../../lib/tag-bar';
import { EmptyState } from '../../empty-state';
import { FollowButtons } from '../../follow-buttons';
import { ListStart } from '../../list-start';
import { NoteItem } from '../../note-item';
import { PageHeader } from '../../page-header';
import { Pager } from '../../paged-list';
import { PopularTags } from '../../popular-tags';
import { SearchForm } from '../../search-form';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { noteList } from '../../styles';

type Params = Promise<{ tag: string }>;
type SearchParams = Promise<{ cursor?: string | string[] }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const t = await getTranslations('Tag');
  // ページの中身と違い、復号した値が渡ってくる。もう一度復号すると、「100%達成」のような % を含むタグで失敗する
  return { title: t('title', { tag: await shownName((await params).tag) }) };
}

/**
 * 見出しと題に出すタグの表記（sharedTagName）。URL の表記が違っても（/tags/llm）、人気のタグと同じ表記（LLM）で見せる。
 * 一覧を取れなければ URL の表記で出す（ログインが切れているときは、ページの中身がログインの画面へ移す）。
 * 題・中身・人気のタグが同じ引数で取るので、React が 1 回の要求にまとめる
 */
async function shownName(tag: string): Promise<string> {
  const listed = await (await serverApi()).tags.list({}).catch(() => null);
  return sharedTagName(listed?.tags ?? [], tag);
}

/**
 * タグのノートの一覧。そのタグが付いた読めるノートを、公開した日時の新しい順に並べる。上に人気のタグを並べ、いまのタグを押すと絞り込みを外す。
 * 題の下の「フォロー」でこのタグをフォローすると、トップの「フォロー中」に並ぶ（まだノートのないタグもフォローできる）。
 * 「ミュート」にすると、トップと新着の知らせに出なくなる（このページでは読める）。ログインが要る
 */
export default function TagPage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  return (
    <main data-layout="list">
      <SkeletonWhenSlow kind="list" content={TaggedNotes({ params, searchParams })} />
    </main>
  );
}

/** tag のノートの一覧の、cursor の位置から始まるパス */
const taggedPath = (tag: string, cursor?: string) =>
  cursor === undefined ? tagPath(tag) : `${tagPath(tag)}?cursor=${encodeURIComponent(cursor)}`;

async function TaggedNotes({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const t = await getTranslations('Tag');
  // パスの値は URL のエンコードのまま渡ってくる。形の正しくないエンコードは、Next.js がページを呼ぶ前に 400 にする
  const tag = decodeURIComponent((await params).tag);
  const { cursor } = await searchParams;
  const after = typeof cursor === 'string' ? cursor : undefined;
  const api = await serverApi();
  const here = taggedPath(tag, after);
  // URL に書いたままの表記（/tags/api など）でも開けるよう、そのまま渡す。大文字と小文字などの違いは API が除いて探す
  const [{ notes, nextCursor }, follows, popularTags, name] = await Promise.all([
    forPage(here, api.notes.list({ tag, cursor: after })),
    // フォローの状態を取れなければ、ボタンを出さない（一覧はそのまま出す）
    forPage(here, sectionData(api.me.follows.list())),
    // 木の中に置くと一覧が届いてから取りに行き、遅いときに読み込み中の形も出せないので、一緒に取る
    PopularTags({ path: here, current: tag }),
    shownName(tag),
  ]);
  // タグに使えない表記（空白だけ、長すぎるなど）の URL では、フォローを送れないのでボタンを出さない
  const followable = follows !== null && noteTag.safeParse(tag).success;
  return (
    <>
      <PageHeader title={t('title', { tag: name })} />
      {/* 押すと知らせの文が下に出るので、幅の要る見出しの下に置く（人のページと同じ） */}
      {followable && (
        <div className="-mt-3 mb-4">
          <ClientMessages names={['Follow']}>
            <FollowButtons
              target={{ kind: 'tag', tag: name }}
              initial={followChoice(follows, { kind: 'tag', tag })}
            />
          </ClientMessages>
        </div>
      )}
      <div className="mb-4 min-h-6">{popularTags}</div>
      {notes.length > 0 && (
        <div className="mb-4">
          <SearchForm tag={name} label={t('search', { tag: name })} />
        </div>
      )}
      <ListStart at={here} label={t('title', { tag: name })}>
        {notes.length === 0 ? (
          <EmptyState>{t('none')}</EmptyState>
        ) : (
          <ul className={noteList}>
            {notes.map((note) => (
              <NoteItem key={note.id} note={note} />
            ))}
          </ul>
        )}
        <Pager
          more={t('next')}
          next={nextCursor === null ? null : taggedPath(tag, nextCursor)}
          continued={false}
          firstPath={taggedPath(tag)}
        />
      </ListStart>
    </>
  );
}
