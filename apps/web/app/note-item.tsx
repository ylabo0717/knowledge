import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { type ReactNode, useId } from 'react';
import { CommentIcon, HeartIcon } from '../components/ui/icons';
import type { FeedItem, FollowedNote, NoteSummary } from '../lib/api';
import { draftHeading } from '../lib/draft-display';
import { followReasonLinks } from '../lib/follows';
import { feedKindLabel, feedRevisionLabel, noteCardPath } from '../lib/note-display';
import { DEFAULT_NOTE_EMOJI } from '../lib/note-emoji';
import { commentsPath } from '../lib/note-sections';
import { revisionPagePath } from '../lib/revision-display';
import { usageRank } from '../lib/usage';
import { useNoteWords } from '../lib/use-note-words';
import { AuthorLink } from './author-link';
import { BookmarkButton } from './bookmark-button';
import { Highlighted } from './highlighted';
import { OutdatedMark } from './outdated-mark';
import { RelativeTime } from './relative-time';
import {
  aiBadge,
  authorLink,
  badge,
  card,
  cardLink,
  newBadge,
  noteMeta,
  tagList,
  touchTarget,
} from './styles';
import { TagLink } from './tag-link';

/**
 * ノートを並べるときの 1 件（カード）。カードのどこを押しても、公開したことのあるノートは読む画面に、まだ公開していない自分のノートは
 * 書く画面に移る（題のリンクをカード全体に広げる。行き先は noteCardPath）。左に絵文字の札（選んでいなければ既定の絵文字）、
 * 右に題・書いた人・更新日時（短い言い方。RelativeTime）・印・いいねの数・コメントの数（コメントの欄へのリンク）（どちらも公開したノートだけ。0 も出す）・タグ（そのタグのノートの一覧へのリンク）。
 * feed を渡すとフィードの項目として、日時をノートではなく公開した版のものにし（AI 生成の印は、題やタグと同じくノートのいまのもの）、種類（新規 / 更新）の印と版の番号を足す。
 * 公開した版がいまも公開中の版なら、その本文の書き出しを印の下に添える（前の版の項目には添えない。API が null で返す）。
 * followed（フォロー中の一覧の掲載理由）を渡すと、印の下に「タグ「csv」をフォロー」などをその人・タグのページへのリンクで添える（そこでフォローをやめられる）。
 * provisionalTitle（自分の下書きの仮見出し）を渡すと、題のないノートを「無題」の代わりにそれで、題とは見分けて薄く出す。
 * children は印の下に出す（検索の抜粋）。highlight（検索の応答の highlights。語ごとの正規表現）を渡すと題の一致したところに印を付け、dateLabel を渡すと日時の前に添える。
 * mark はカードの上のすきまに重ねて出す（フィードの前回の確認位置の線。カードの大きさは変えない）。
 * bookmarked（ブックマークの初期の状態。一覧ごとに listedBookmarks でまとめて取る。ブックマークの一覧ではいつも true）を渡すと、
 * 公開したノートのカードの右下にブックマークのボタンを出す。ボタンは題のリンクの中に入れず、題・書いた人・タグの次に Tab で移る。
 * bookmarkExcerpt はブックマークの一覧だけで渡す。書き出しがないときも null を渡し、題の読み上げに番号を含める。
 * 人のページでは showAuthor を false にして、ページの上に出ている書いた人をカードごとにくり返さない。
 * action はブックマークの左に並べるボタン、frame はカードの中身（mark のほか）を包むもの（トップのミュート。home-note-item.tsx）
 */
export function NoteItem({
  note,
  feed,
  followed,
  followedRevision,
  listedTitle,
  bookmarked,
  bookmarkBookId,
  bookmarkExcerpt,
  mark,
  highlight,
  provisionalTitle = null,
  dateLabel,
  rank,
  showAuthor = true,
  action,
  readingUpdate,
  frame = (content) => content,
  children,
}: {
  note: NoteSummary;
  feed?: Pick<FeedItem, 'kind' | 'firstPost' | 'at' | 'revision' | 'publishedRevision' | 'excerpt'>;
  followed?: FollowedNote['reasons'];
  followedRevision?: number | null;
  listedTitle?: string;
  bookmarked?: boolean;
  /** 同じカードで外してすぐに戻したときも、元の本で再開できるようにする。 */
  bookmarkBookId?: string | undefined;
  bookmarkExcerpt?: string | null;
  mark?: ReactNode;
  /** 題の中で印を付ける語（検索の語） */
  highlight?: readonly string[];
  /** 題のない自分の下書きの仮見出し。題があるか出せなければ null */
  provisionalTitle?: string | null;
  /** 日時の前に添える言葉（検索の結果の「更新」） */
  dateLabel?: string;
  /** 検索の結果なら、先頭のページで上から何番目か（続きのページなら null）。利用の記録に使う */
  rank?: number | null;
  showAuthor?: boolean;
  action?: ReactNode;
  readingUpdate?: ReactNode;
  frame?: (content: ReactNode) => ReactNode;
  children?: ReactNode;
}) {
  const t = useTranslations('NoteItem');
  const words = useNoteWords();
  const outdatedId = useId();
  const { aiLabel } = words;
  const heading = draftHeading({ title: note.title, provisionalTitle }, words);
  const changedTitle = listedTitle !== undefined && listedTitle !== note.title;
  const at = feed?.at ?? note.updatedAt;
  const ai = aiLabel(note);
  const excerpt = feed?.excerpt ?? bookmarkExcerpt;
  // まだ公開していないノートはブックマークできない（API が 404 を返す）ので、ボタンを出さない
  const bookmarkInitial = note.published ? bookmarked : undefined;
  return (
    <li
      className={`group relative transition-colors hover:border-accent/50 ${card}`}
      {...(rank !== undefined && usageRank(rank))}
    >
      {mark}
      {frame(
        <div className="flex items-start gap-3 sm:gap-4">
          {/* 絵文字の札。カードの地（canvas）に浮かせた四角で、絵文字を選んでいなければ既定の絵文字を出す。
          読み上げでは飛ばす（題と印で中身は分かる） */}
          <span
            aria-hidden="true"
            className="grid size-11 shrink-0 place-items-center rounded-control bg-canvas text-emoji leading-none sm:size-14"
          >
            {note.emoji ?? DEFAULT_NOTE_EMOJI}
          </span>
          {/* 題から下は札の右に並べる。長い題を札の幅の分だけ狭めて折り返す（min-w-0） */}
          <div className="min-w-0 grow">
            {changedTitle && (
              <p className="m-0 text-meta wrap-anywhere">
                {t('listedTitle', { title: words.displayTitle(listedTitle) })}
              </p>
            )}
            {changedTitle && <span className="text-meta">{t('currentTitle')} </span>}
            <Link
              href={noteCardPath(note)}
              // 題のリンクを ::after でカード全体に広げる。フォーカスの枠もカード全体に出す
              // 印は題のリンクの外にあるので、リンクをたどる読み上げにも、開く前に古いと伝える
              aria-describedby={note.status === 'outdated' ? outdatedId : undefined}
              className={`${cardLink} wrap-anywhere font-bold text-lead leading-snug after:rounded-card ${heading.untitled && provisionalTitle !== null ? 'text-muted' : 'text-fg'}`}
            >
              {highlight ? <Highlighted text={heading.text} patterns={highlight} /> : heading.text}
              {/* 保存した同じ題のノートをリンクだけでたどるときは、リンクの外の番号が読み上げられないため */}
              {bookmarkExcerpt !== undefined && (
                <span className="sr-only">{` #${note.number}`}</span>
              )}
              {/* 書く画面に移ることは、見た目では「未公開」の印で分かる。読み上げではリンクの名前で伝える */}
              {!note.published && <span className="sr-only">{t('edit')}</span>}
            </Link>
            <div className={`${noteMeta} mt-1.5`}>
              {/* ノートの通し番号。本文に #番号 と書いて参照するときに、一覧から番号を拾えるようにする */}
              <span className="tabular-nums">#{note.number}</span>
              {/* 書いた人のリンクは、カード全体に広げた題のリンクより上に置いて押せるようにする */}
              {showAuthor && <AuthorLink user={note.author} />}
              {dateLabel ? (
                <span>
                  {dateLabel} <RelativeTime iso={at} />
                </span>
              ) : (
                <RelativeTime iso={at} />
              )}
              {followed && followedRevision != null && (
                <Link
                  className={`${authorLink} relative`}
                  href={revisionPagePath(note.id, followedRevision, 'diff')}
                >
                  {t(followedRevision === 1 ? 'firstVersion' : 'revisedVersion', {
                    revision: followedRevision,
                  })}
                </Link>
              )}
              {feed && (
                <>
                  <span className={feed.kind === 'new' ? newBadge : badge}>
                    {feedKindLabel(feed, t)}
                  </span>
                  <span>{feedRevisionLabel(feed, t)}</span>
                  {(feed.revision === feed.publishedRevision || listedTitle !== undefined) && (
                    <Link
                      className={`${authorLink} relative`}
                      href={revisionPagePath(note.id, feed.revision, 'diff')}
                    >
                      {t('changesAt', { revision: feed.revision })}
                    </Link>
                  )}
                  {feed.revision !== feed.publishedRevision && (
                    <Link
                      className={`${authorLink} relative`}
                      href={revisionPagePath(note.id, feed.publishedRevision, 'diff')}
                    >
                      {t('changesAt', { revision: feed.publishedRevision })}
                    </Link>
                  )}
                </>
              )}
              {!note.published && <span className={badge}>{words.t('unpublished')}</span>}
              {note.visibility !== 'public' && (
                <span className={badge}>{words.t(note.visibility)}</span>
              )}
              {readingUpdate}
              <OutdatedMark id={outdatedId} status={note.status} />
              {ai && (
                // 印のツールチップが出るよう、カード全体に広げた題のリンクより上に置く
                <span className={`${aiBadge} relative`} title={ai}>
                  AI
                </span>
              )}
              {note.published && (
                // 狭い画面で折り返すときも、いいねとコメントの数は離さない
                <span className="inline-flex items-center gap-x-3">
                  <span className="inline-flex items-center gap-1 tabular-nums">
                    <HeartIcon />
                    <span className="sr-only">{t('likes')}</span>
                    {note.likeCount}
                  </span>
                  {/* コメントの欄へのリンクも、カード全体に広げた題のリンクより上に置いて押せるようにする。
                  指で使う端末で広げた高さは上下のすきまに重ね、行を高くしない */}
                  <Link
                    href={commentsPath(note.id)}
                    className={`${authorLink} ${touchTarget} pointer-coarse:-my-2.5 relative inline-flex items-center gap-1 tabular-nums`}
                  >
                    <CommentIcon />
                    <span className="sr-only">
                      {t('comments', { commentCount: note.commentCount })}
                    </span>
                    <span aria-hidden="true">{note.commentCount}</span>
                  </Link>
                </span>
              )}
            </div>
            {followed && (
              // 掲載理由のリンクは、カード全体に広げた題のリンクより上に置いて押せるようにする
              <ul
                aria-label={t('followedReasons')}
                className="relative m-0 mt-1 flex w-fit list-none flex-wrap gap-x-3 p-0 text-meta"
              >
                {followReasonLinks(note, followed, words, t).map((reason) => (
                  <li key={reason.href}>
                    <Link href={reason.href} className={authorLink}>
                      {reason.label}
                    </Link>
                  </li>
                ))}
              </ul>
            )}
            {/* 書き出しは押すと題のリンクと同じく本文に移るので、題のリンクより下に置く。長ければ 2 行で切る。
            空白のない長い URL やログも折り返し、一覧のカードすべてを画面の外へ広げない */}
            {excerpt && (
              <p className="m-0 mt-1 line-clamp-2 wrap-anywhere text-meta text-fg">{excerpt}</p>
            )}
            {/* 抜粋の文字を選べるよう、カード全体に広げた題のリンクより上に置く */}
            {children && <div className="relative">{children}</div>}
            {(note.tags.length > 0 || action || bookmarkInitial !== undefined) && (
              // タグを左に、ボタンを右の端に寄せて 1 行に並べる。ボタンの結果の文は、その下の行に出す
              <div className="mt-2 flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
                {note.tags.length > 0 && (
                  // タグのリンクは、カード全体に広げた題のリンクより上に置いて押せるようにする
                  <ul className={`${tagList} relative m-0 mr-auto w-fit`} aria-label={t('tags')}>
                    {note.tags.map((tag) => (
                      <li key={tag}>
                        <TagLink tag={tag} />
                      </li>
                    ))}
                  </ul>
                )}
                {action}
                {bookmarkInitial !== undefined && (
                  <BookmarkButton
                    bookId={bookmarkBookId}
                    id={note.id}
                    target={{ title: heading.text, number: note.number }}
                    initial={bookmarkInitial}
                    place="card"
                  />
                )}
              </div>
            )}
          </div>
        </div>,
      )}
    </li>
  );
}
