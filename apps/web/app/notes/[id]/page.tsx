import { CONNECTIONS_MAX_LIMIT } from '@knowledge/contract';
import type { Metadata } from 'next';
import { cookies } from 'next/headers';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { type ComponentProps, type ReactNode, Suspense } from 'react';
import {
  CompareIcon,
  FileCodeIcon,
  HistoryIcon,
  InfoIcon,
  PenIcon,
} from '../../../components/ui/icons';
import { ClientMessages } from '../../../i18n/client-messages';
import { API_PREFIX, type Backlink, type CommentThread, type NoteDraft } from '../../../lib/api';
import { findForPage, forPage, sectionForPage, serverApi } from '../../../lib/api-server';
import { sharingFiles, withCardsAndPreviews, withCommentCards } from '../../../lib/body-cards';
import { bodyLang } from '../../../lib/body-words';
import { bookNotePath, openBook } from '../../../lib/books';
import { isCoEditor } from '../../../lib/co-editing';
import { commentLinkPath, parseCommentLink } from '../../../lib/comment-link';
import { firstComments } from '../../../lib/comment-pages';
import { AT_END } from '../../../lib/edit-position';
import { editorModeOf } from '../../../lib/editor-mode';
import { getBodyWords } from '../../../lib/get-note-words';
import { findLinkCards } from '../../../lib/link-cards';
import { refreshMissingLinks } from '../../../lib/missing-links';
import { ageNotice } from '../../../lib/note-age';
import { commentHint, likeHint } from '../../../lib/note-display';
import { DEFAULT_NOTE_EMOJI } from '../../../lib/note-emoji';
import { noteReach } from '../../../lib/note-reach';
import { BODY_ID, COMMENTS_ID, holdsAnchor } from '../../../lib/note-sections';
import { sectionData } from '../../../lib/page-failure';
import { dataTitle, noteTitle } from '../../../lib/page-title';
import { publicNoteHtml } from '../../../lib/public-note-html';
import { publishedNote } from '../../../lib/published-note';
import { suggestionTarget } from '../../../lib/reader-suggestion';
import { READING_COOKIE } from '../../../lib/reading-settings';
import { publicationAudience } from '../../../lib/restricted-audience';
import { republished } from '../../../lib/revision-diff';
import { addSectionConnections, connectionsInTime } from '../../../lib/section-connections';
import { parseSectionLink, sectionLinkPath } from '../../../lib/section-link';
import { openTaskCount } from '../../../lib/task-marks';
import { tocItems } from '../../../lib/toc';
import { markUnavailableImages, unavailableFiles } from '../../../lib/unavailable-files';
import { useNoteWords } from '../../../lib/use-note-words';
import { keepMailMark } from '../../../lib/visit';
import { BookmarkButton } from '../../bookmark-button';
import { RemovedChapter } from '../../books/book-notices';
import { FreshOnOpen } from '../../fresh-on-open';
import { LoadingSkeleton } from '../../loading-skeleton';
import { ListFailed } from '../../paged-list';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import {
  actionLink,
  aiBadge,
  alert,
  badge,
  hint,
  noteMeta,
  notice,
  staleNotice,
  tagList,
} from '../../styles';
import { TagLink } from '../../tag-link';
import { RereadIfTrashed } from '../../trashed-note';
import { NoteOpenUsage } from '../../usage-recorders';
import { CommentsControl } from '../comments-setting';
import { UnavailableFiles } from '../unavailable-files';
import { AddToBook } from './add-to-book';
import { Backlinks, BacklinksJump } from './backlinks';
import { BookPager, BookStrip } from './book-nav';
import { CommentCountScope } from './comment-count';
import { Comments } from './comments';
import { Connections } from './connections';
import { DraftLinks, draftLinksForPage } from './draft-links';
import { DraftPreview } from './draft-preview';
import { DuplicateNoteButton } from './duplicate-note-button';
import { HeadingLinks } from './heading-links';
import { HoldingBooks } from './holding-books';
import { LikeButton, LikeScope } from './like-button';
import { MoreActions } from './more-actions';
import { MuteNoteButton } from './mute-note-button';
import { NoteAuthor, NoteByline } from './note-author';
import { CopyBookPosition } from './note-links';
import { MissingSection, NoteToc } from './note-toc';
import { OutdatedNotice } from './outdated-notice';
import { QuoteButton, QuoteScope } from './quote-comment';
import { ReadingBody } from './reading-body';
import { ReadingResume } from './reading-resume';
import { ReadingSettingsButton, ReadingView } from './reading-view';
import { SectionLinkLanding } from './section-link-landing';
import { SentSuggestions } from './sent-suggestions';
import { SideReactions } from './side-reactions';
import { TaskMarks } from './task-marks';
import { ViewRecorder } from './view-recorder';

type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return dataTitle(noteTitle((await params).id));
}

/** 狭い画面では、Tab で来たときだけ出すリンク */
const onFocusOnPhone = 'max-sm:not-focus:sr-only';

/**
 * 読む画面。公開中の版を出す。ログインが要り、編集できる人（持ち主と共同編集者）には編集へのリンクと下書きの状態を出す。
 * 未公開の原稿か未公開の変更があれば、持ち主と共同編集者だけが「下書きを読む」を開くたびに最新の下書きを読める。
 * 公開範囲や「ゴミ箱に移す」など、持ち主がノートを変える操作は、読むじゃまにならないよう編集画面だけに置く。
 * 「履歴」はだれにでも出す（ほかの人には、API がほかの人に見せた版だけに絞る）。
 * 持ち主のほかの人には、履歴と並べて「ミュート」を出し、このノートをトップと自分への通知から除けるようにする（MuteNoteButton）。
 * 持ち主が「この情報は古い」とした（OutdatedButton）ノートにはそのことを、なければ最終更新から 1 年以上たったノートに何年以上たって
 * いるかを、題の周りと本文の間に出す（だれにでも）。
 * 本文の横にはいいね・コメント欄へのリンク・ブックマーク・リンクのコピーを置く（SideReactions）。書いた人は右側、狭い画面では本文の下に出す。
 * 本文の下にはいいね、コメント、このノートへリンクしている読めるノートを出す（リンクがなければ何も出さない）。
 * 本から開いたとき（?book=）は、本の目次（NoteToc と BookStrip）と前後のノートへのリンク（BookPager）を出す。
 * その本を読めてもこのノートが目次になければ、最新の目次へ案内する。本を読めなければ情報を出さない。
 * コメントとこのノートへのリンクは本文を待たずに後から出し、遅れても取れなくても本文と目次から読み始められる（取れなければその欄だけで読み込み直す）。
 * 持ち主のほかの人には、数秒表示したら閲覧を送る。
 * 見出しの左のリンクのアイコンを押すと、その節の最新のこの節のリンクをコピーし（HeadingLinks）、
 * 最新のこの節のリンク（見出しからコピーしたものと、検索の結果の「該当箇所へ」）で来たら、リンクの版といまの公開中の版を比べてから
 * 節へ移るかを決める（SectionLinkLanding）。
 * コメントの「リンクをコピー」で共有したリンク（?comment=）で来たら、そのコメントへ移る（CommentLanding）。
 * 本文の図は拡大でき、横に送る表・コードはキーでも送れる（ReadingBody）。
 * コメントを受け付けていれば、本文の文を選ぶと「コメント」が出て、その文を引用したコメントを書ける（QuoteButton）。持ち主のほかの人には
 * 「修正を提案」も出て、送った案と結果は題の下の「送った修正提案」で見られる（SentSuggestions）。
 * 書き手が付けた例外・前提・対策のある節には、見出しの下に 1 行ずつ出す。関係かリンクか候補のある節には「この節の関連」も出し、
 * 押すと次に読む記事となぜつながるかを見せる。持ち主は、ほかのノートが付けた関係をここから外せる（Connections）。
 * 読む人は本文の文字の大きさ・行間・幅を「表示を調整」で選べ、その端末のブラウザーに残る（ReadingView）。
 * 前回読んでいた節へは、本文の上の案内から本人が選んで移る。
 * 前回読んだ版から公開し直されていれば、旧位置を当てはめずに更新ありと知らせる（ReadingResume。記録はこの端末だけに残す）
 */
export default function NotePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  return (
    // 広い画面では、目次を記事の面の右の外に置く（main と面の外の幅は同じで、main を基準に位置を決める）。
    // 面と目次を合わせた幅（--page-width）が真ん中に来るよう、左の余白を決めて面を左へ寄せる。寄せないと、xl の下限の幅（1280px）では目次が画面の右からはみ出す。
    // 相対位置（left）でずらすと、Firefox はずらす前の目次の位置まで横に送れるようにするので、余白で寄せる。
    // 目次があるかは中身が届くまでわからず、あるときだけ寄せると読み込みが終わった瞬間に面が跳ぶので、目次がなくてもいつも寄せる。
    // 狭い画面では、左下に浮かぶボタンが記事の終わりを隠さないよう、下を空ける。
    // HTML だけの記事は面を広げて真ん中に置くので、寄せない（globals.css の .html-embed）
    <main
      data-layout="note"
      className="relative max-lg:mb-28 xl:not-has-[.note-body[data-heading-links]>.html-embed:only-child]:ml-[calc((100%-var(--page-width))/2)]"
    >
      <ClientMessages
        names={[
          'AddToBook',
          'BookItem',
          'NoteFinder',
          'NoteItem',
          'BodyCards',
          'BodyWords',
          'Backlinks',
          'BodyEditor',
          'BookNav',
          'Comments',
          'CommentsSetting',
          'ConnectionButtons',
          'Connections',
          'Figure',
          'Follow',
          'HeadingLinks',
          'Interests',
          'Like',
          'LinkPreview',
          'QuoteButton',
          'ReachHints',
          'Decided',
          'DraftPreview',
          'DuplicateNote',
          'ReadingResume',
          'ReadingSettings',
          'SectionLink',
          'SentSuggestions',
          'Successor',
          'SuggestEdit',
          'TextChange',
          'TaskMarks',
          'Toc',
          'UnavailableFiles',
        ]}
      >
        <CommentCountScope>
          <QuoteScope>
            {/* コメントの書きかけを、開き直しても残す */}
            <SkeletonWhenSlow kind="note" keepsInput content={NoteView({ params, searchParams })} />
          </QuoteScope>
        </CommentCountScope>
      </ClientMessages>
    </main>
  );
}

async function NoteView({ params, searchParams }: { params: Params; searchParams: SearchParams }) {
  const t = await getTranslations('Note');
  const [words, tHints, tConnections, tReach] = await Promise.all([
    getBodyWords(),
    getTranslations('ReachHints'),
    getTranslations('ConnectionButtons'),
    getTranslations('NoteReach'),
  ]);
  const { aiLabel, displayTitle, formatDateTime } = words.note;
  const [{ id }, query] = await Promise.all([params, searchParams]);
  const path = `/notes/${encodeURIComponent(id)}`;
  // 最新のこの節のリンク（?revision=&heading=）で来たとき。ログインの画面からも同じリンクに戻す
  const link = parseSectionLink(query);
  // コメントのリンク（?comment=）で来たときも、ログインの画面から同じリンクに戻す
  const linkedComment = link === null ? parseCommentLink(query) : null;
  const linkPath = link
    ? sectionLinkPath(id, link)
    : linkedComment && commentLinkPath(id, linkedComment);
  const bookId = linkPath === null && typeof query.book === 'string' ? query.book : null;
  const shownPath = linkPath ?? (bookId === null ? path : bookNotePath(bookId, id));
  const here = keepMailMark(shownPath, query.via);
  const api = await serverApi();
  // 読む人がこの端末で選んだ本文の表示。初めの描画から効かせる
  const reading = (await cookies()).get(READING_COOKIE)?.value ?? '';
  // 人ごとの取得。読めるかを確かめ、本文の代わりに公開中の版の番号・公開範囲・できることを受け取る
  const current = await findForPage(here, api.notes.get({ id, format: 'none' }));
  // まだ公開していないノートは、持ち主と共同編集者だけが下書きを読める。違えば 404 の画面にする
  if (current === null) {
    const [draft, viewer] = await Promise.all([
      forPage(here, api.notes.getDraft({ id })),
      forPage(here, api.me.get()),
    ]);
    return <Unpublished draft={draft} manages={!isCoEditor(draft, viewer.id)} />;
  }
  // 公開ノートの本文は共有のキャッシュから。非公開ノートと、キャッシュから取れなかったとき（その間に公開し直されたなど）は本人の Cookie で
  // 本文ごと取り直す。画面の題・目次・本文・個人の状態は、すべてこの note から出し、別々の版を組み合わせない
  const published = publishedNote(
    current,
    (revision) => publicNoteHtml(id, revision),
    () => forPage(here, api.notes.get({ id, format: 'html' })),
  );
  // 本文・コメントのカードと、表示できない添付の確認で使う
  const cardApi = sharingFiles(api);
  // 本文のノートとファイルのカード、内部リンクの下見は、読む人ごとに読めるかが違うので、キャッシュの後に本人の Cookie で取って埋める。
  // カードと下見のノートはまとめて取る（閲覧に数えない）
  const body = published.then(async (shown) => {
    // 外のサイトのリンクのカードは、ほかの取得と並べて取り始め、埋めるときに受け取る
    const links = findLinkCards(shown.html, cardApi.notes, id);
    return withCardsAndPreviews(
      await refreshMissingLinks(shown.html, api.notes, words.cards, words.locale),
      cardApi,
      words,
      shown.id,
      links,
    );
  });
  // 「この節の関連」を付ける節。ボタンも本文の行の間に置くので本文と一緒に待つが、遅ければ待たずにボタンなしで出す。
  // 本文を待たずに、読めるかを確かめたときの版で取り始める。その間に公開し直されて本文が別の版になったら使わない
  const connections = connectionsInTime(
    api.notes.connections({ id, revision: current.revision, limit: CONNECTIONS_MAX_LIMIT }),
    body,
  );
  // 本文の下の欄（コメント・このノートへのリンク）は、本文を待たずにいま取り始め、それぞれの <Suspense> の中で受け取る。
  // 本文と目次はこれらを待たずに出す。どちらも読む人ごとに違う（コメントを編集できるか、他人の非公開ノートからのリンクは出さない）ので、
  // 共有のキャッシュに載せず本人の Cookie で取る
  const comments = sectionForPage(
    here,
    // コメントのカードも本文と同じく、読む人に読めるものだけを埋める
    api.comments
      .list({ id })
      .then((list) =>
        firstComments(list, (comments) => withCommentCards(comments, cardApi, words, id)),
      ),
  );
  const backlinks = sectionForPage(
    here,
    api.notes.backlinks({ id }).then((list) => list.notes),
  );
  const draftLinks = draftLinksForPage(here, api, id);
  const holdingBooks = sectionForPage(
    here,
    api.books.list({ note: id, limit: 50 }).then((list) => list.books),
  );
  // 本の目次は題の上にも出すので、本文と並べて取って待つ
  const opening =
    bookId === null ? null : findForPage(here, sectionData(api.books.get({ id: bookId })));
  // 読む人。この端末に残す読み位置とコメントの下書きを、その人の分だけ読み書きする。取れなければ、読み位置を使わず、コメントの欄を読み込み直させる
  const me = sectionForPage(here, api.me.get());
  // 「書いた人」。狭い画面で本文の下に後から足すとコメントの位置が動く（通知から来た人が読んでいる行がずれる）ので、本文と並べて取って待つ。
  // 取れなければ出さない
  const authorProfile = sectionForPage(here, api.users.get({ handle: current.author.handle }));
  const findFile = (fileId: string) => cardApi.attachments.get({ id: fileId });
  // 本文と、本文より上に出すもの（編集できる人への案内）だけを待つ。カードと内部リンクの「概要」は本文の行の中に置くので、後から足すと読んでいる行が動く
  const [
    note,
    { html, previews, unavailableLinks },
    found,
    unavailable,
    draft,
    insight,
    reader,
    author,
    opened,
    follows,
    sent,
  ] = await Promise.all([
    published,
    body,
    connections,
    // 表示できない添付は、差し替えられる（編集できる）人にだけ案内する。
    // 編集できるかは版によらないので、本文を待たずに最初の取得で決めて並べて取る
    (async () =>
      current.permissions.edit ? unavailableFiles((await published).html, findFile) : [])(),
    // 未公開の変更の知らせに使う。取れなければ出さない
    current.permissions.edit ? findForPage(here, sectionData(api.notes.getDraft({ id }))) : null,
    // 読まれた数は書いた本人にだけ見せる。取れなければ出さない
    current.permissions.manage ? findForPage(here, sectionData(api.notes.insights({ id }))) : null,
    me,
    authorProfile,
    opening,
    // 自分の記事や無効になった人にはフォローを出さない。状態が取れないときは紹介だけを出す
    current.permissions.manage || current.author.disabled
      ? null
      : sectionForPage(here, api.me.follows.list()),
    // 自分が送った修正提案。送っていないか、取れなければ、見るボタンを出さない
    current.permissions.manage ? null : sectionForPage(here, api.readerSuggestions.list({ id })),
  ]);
  const book = opened && openBook(opened, note.id);
  const ai = aiLabel(note);
  const target = { title: displayTitle(note.title), number: note.number };
  const posted = formatDateTime(note.firstPublishedAt);
  const updated = formatDateTime(note.updatedAt);
  const shownHtml = addSectionConnections(
    markUnavailableImages(html, unavailable, words.cards, words.locale),
    note.revision === current.revision ? found : null,
    tConnections,
    words.note,
  );
  const toc = tocItems(note.headings);
  /** 右の外に目次（NoteToc）を置くか。目次の下には本文の表示の調整もある */
  const sideToc = toc.length > 0 || book !== null;
  const age = ageNotice(note, new Date(), words.note.timeZone);
  const reach = insight && noteReach(insight, tReach);

  return (
    <ReadingView initial={reading}>
      {/* 記事だけを白い面に載せ、コメントとこのノートへのリンクは、その下の地に置く。面の下端に余白が重ならないよう、本文の下の部品は上だけ間隔を空ける */}
      <div className="surface" data-note-revision={note.revision}>
        <RemovedChapter book={opened} current={book} />
        {book && (
          <>
            <BookStrip book={book} />
            <CopyBookPosition bookId={book.id} id={note.id} />
          </>
        )}
        {/* 題の周り（題・書いた人・操作・タグ）は、下の線で本文と分ける */}
        <header className="mb-8 border-b border-b-border pb-6 max-sm:mb-5 max-sm:pb-4">
          {/* 絵文字を題の上に大きく出し、題・情報の行と一緒に真ん中にそろえる。付けていなければ一覧のカードと同じ既定の絵文字。
          読み上げと印刷では飛ばす（題で中身は分かる） */}
          <p
            aria-hidden="true"
            className="m-0 text-center text-emoji-hero leading-none print:hidden"
          >
            {note.emoji ?? DEFAULT_NOTE_EMOJI}
          </p>
          {/* 空白のない長い題（エラー名・型番）は、狭い画面で横にはみ出さないよう、どこでも折り返す。
          折り返す題は、最後の行に 1 文字だけ残らないよう、行の長さをそろえる */}
          <h1 className="my-5 wrap-anywhere text-center text-balance text-display max-sm:my-3">
            {displayTitle(note.title)}
          </h1>
          <div className={`${noteMeta} justify-center`}>
            {/* ノートの通し番号。ほかのノートの本文に #番号 と書くと、このノートへのリンクになる */}
            <span title={t('numberHint', { number: note.number })}>#{note.number}</span>
            <NoteByline user={note.author} inherited={note.inherited} />
            <time dateTime={note.firstPublishedAt}>{t('posted', { at: posted })}</time>
            {/* 一度も公開し直していなければ、同じ日時を 2 つ並べない */}
            {republished(note) && (
              <time dateTime={note.updatedAt}>{t('updated', { at: updated })}</time>
            )}
            {/* 公開中の版の番号。見出しのリンクや版の履歴が指す「バージョン N」と同じ */}
            <span>{t('revision', { revision: note.revision })}</span>
            {note.visibility !== 'public' && (
              <span className={badge}>{words.note.t(note.visibility)}</span>
            )}
            {ai && (
              <span className={aiBadge} title={ai}>
                AI
              </span>
            )}
          </div>
          {reach && (
            <section
              aria-label={t('reads')}
              className="my-4 rounded-card bg-canvas px-5 py-4 print:hidden"
            >
              {reach.readers !== null && (
                <p className="m-0 text-title font-bold text-accent">{reach.readers}</p>
              )}
              {reach.details.length > 0 && (
                <p className="m-0 flex flex-wrap gap-x-3 text-meta text-muted">
                  {reach.details.map((text) => (
                    <span key={text}>{text}</span>
                  ))}
                </p>
              )}
            </section>
          )}
          {/* 題の直後からキーボードで本文やコメントに移れるように、2 行目の先頭に「本文へ」「コメントへ」を置く。
          編集・履歴・Markdown・ミュートは枠のない文字のリンクで並べ、本文の表示の調整を最後に置く。上の行は情報だけにして、
          文字を大きくしても折り返して本文を押し下げにくくする。狭い画面では編集と届いた修正提案だけを残し、ほかは「その他の操作」にたたむ。
          コメントへは画面の下のボタンでも移れるので、移るリンクは Tab で来たときだけ出す */}
          <div className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 print:hidden">
            <a href={`#${BODY_ID}`} className={`${actionLink} ${onFocusOnPhone} text-meta`}>
              {t('toBody')}
            </a>
            <a href={`#${COMMENTS_ID}`} className={`${actionLink} ${onFocusOnPhone} text-meta`}>
              {t('toComments')}
            </a>
            {note.permissions.edit && (
              <Link href={`${path}/edit`} className={`${actionLink} text-meta`}>
                <PenIcon />
                {t('edit')}
              </Link>
            )}
            {draft !== null && <OpenSuggestions draft={draft} className="text-meta" />}
            <MoreActions label={t('moreActions')}>
              <Link href={`${path}/revisions`} className={`${actionLink} text-meta`}>
                <HistoryIcon />
                {t('history')}
              </Link>
              {/* 表示中の版の Markdown の原文（GET /api/v1/notes/{id}.md）。AI に渡すときやコピーに使う */}
              <a
                href={`${API_PREFIX}${path}.md?revision=${note.revision}`}
                className={`${actionLink} text-meta`}
              >
                <FileCodeIcon />
                Markdown
              </a>
              {note.permissions.manage ? (
                <DuplicateNoteButton id={note.id} />
              ) : (
                <FreshOnOpen>
                  <MuteNoteButton id={note.id} initial={note.muted} />
                </FreshOnOpen>
              )}
              {reader !== null && sent !== null && sent.suggestions.length > 0 && (
                <SentSuggestions noteId={note.id} writer={reader.id} />
              )}
              {reader !== null && (
                <AddToBook revision={note.revision} noteId={note.id} reader={reader} />
              )}
              {/* 広い画面の目次の下にも同じボタンがあるので、そのときはここに出さない */}
              <span className={sideToc ? 'xl:hidden xl:html-only:block' : undefined}>
                <ReadingSettingsButton />
              </span>
            </MoreActions>
          </div>
          {note.permissions.manage && <RereadIfTrashed id={note.id} />}
          {draft?.hasUnpublishedChanges && (
            <>
              <p className={`${notice} print:hidden`}>
                {t('unpublishedChanges', { closed: publicationAudience(draft).closed })}
              </p>
              <DraftPreview id={draft.id} pageTitle={note.title} />
            </>
          )}
          <UnavailableFiles files={unavailable} />
          {note.permissions.edit && unavailableLinks.length > 0 && (
            <details className={notice}>
              <summary>{words.cards('reviewLinks', { count: unavailableLinks.length })}</summary>
              <ol>
                {unavailableLinks.map(({ anchor, name }) => (
                  <li key={anchor}>
                    <a href={`#${anchor}`}>{name}</a>
                  </li>
                ))}
              </ol>
            </details>
          )}
          {note.tags.length > 0 && (
            <ul
              className={`${tagList} m-0 mt-4 justify-center print:hidden`}
              aria-label={t('tags')}
            >
              {note.tags.map((tag) => (
                <li key={tag}>
                  <TagLink tag={tag} />
                </li>
              ))}
            </ul>
          )}
        </header>
        <LikeScope
          id={note.id}
          initial={note.likes}
          canLike={note.permissions.like}
          hint={likeHint(note.author, note.permissions.manage, tHints)}
        >
          <SideReactions
            bookId={book?.id}
            revision={note.revision}
            id={note.id}
            target={target}
            bookmarked={note.bookmarked}
          />
          {age !== null && (
            <div role="note" className={staleNotice}>
              <InfoIcon className="mt-[0.3em] text-notice" />
              {age.kind === 'outdated' ? (
                <OutdatedNotice
                  id={note.id}
                  successor={note.successor}
                  manages={note.permissions.manage}
                />
              ) : (
                <span>{t('stale', { staleYears: age.staleYears })}</span>
              )}
            </div>
          )}
          <MissingSection hasToc={toc.length > 0} />
          {link && (
            <SectionLinkLanding
              id={note.id}
              revision={note.revision}
              headings={note.headings}
              author={note.author.handle}
              link={link}
              hasToc={toc.length > 0}
            />
          )}
          {reader !== null && (
            <ReadingResume
              id={note.id}
              revision={note.revision}
              headings={note.headings}
              userId={reader.id}
              linked={linkPath !== null}
              hasToc={toc.length > 0}
            />
          )}
          <NoteToc
            items={toc}
            book={book}
            author={
              author !== null &&
              author.id === note.author.id && (
                <NoteAuthor
                  user={author}
                  inherited={note.inherited}
                  readerId={reader?.id}
                  follows={follows}
                />
              )
            }
          >
            {/* 書ける人は、元のチェックリストを直して公開する */}
            {!note.permissions.edit && openTaskCount(shownHtml) > 0 && (
              <TaskMarks id={note.id} revision={note.revision} html={shownHtml} />
            )}
            <ReadingBody
              id={BODY_ID}
              headingLinks
              html={shownHtml}
              lang={bodyLang((await published).html)}
              previews={previews}
            />
            <QuoteButton
              revision={note.revision}
              acceptsComments={note.acceptsComments}
              suggestsTo={suggestionTarget(note, reader)}
            />
            <Connections id={note.id} revision={note.revision} manages={note.permissions.manage} />
            <HeadingLinks id={note.id} revision={note.revision} />
            {/* 本文の下の操作は、読み終えたところに置く淡い面にまとめる。役割で行を分け、上の行は書いた人に届く反応（いいね。質問や感想は下のコメント）、
          次の行は自分用の保存（ブックマーク）。どちらもボタンの隣に、だれに届くかを書く。書ける人には、その下に編集を置く */}
            <div className="mt-12 grid gap-4 rounded-card bg-canvas px-5 py-6">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <LikeButton place="bottom" />
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <BookmarkButton
                  bookId={book?.id}
                  id={note.id}
                  target={target}
                  initial={note.bookmarked}
                  place="note-bottom"
                />
              </div>
              {note.permissions.edit && (
                // 読み終えたところから、続きを書き足せるようにする
                <Link
                  href={`${path}/edit${AT_END}`}
                  title={t('editAtEnd')}
                  className={`${actionLink} justify-self-start text-meta`}
                >
                  <PenIcon />
                  {t('edit')}
                </Link>
              )}
            </div>
            {book && <BookPager book={book} />}
          </NoteToc>
        </LikeScope>
      </div>
      <div className="px-4">
        <section aria-labelledby={COMMENTS_ID} className="my-12">
          {/* 前に送った通知のメールのリンク（#comments）の飛び先。本文に同じアンカーの見出しがあれば、id が重なるので置かない */}
          {!holdsAnchor(html, 'comments') && <span id="comments" />}
          {/* 見出しは本文と一緒に出す。以前の通知メールとカードのコメント数のリンク（COMMENTS_ID）が初めから飛び先を持ち、URL の節がないという案内（MissingSection）も出ない。
            右には、コメントが長くても参照元へ移れるよう、このノートへのリンクの欄へのリンクを、届いたら出す（なければ出さない） */}
          <div className="flex flex-wrap items-baseline justify-between gap-x-4">
            <h2 id={COMMENTS_ID} tabIndex={-1} className="mt-0">
              {t('comments')}
            </h2>
            <Suspense>
              <NoteBacklinksJump backlinks={backlinks} />
            </Suspense>
          </div>
          {/* 持ち主には、コメントを受け付けるかの切り替えを出す。ほかの人には、いいね・ブックマークと役割を分けて、コメントが
            だれに届くかを書く（受け付けていなければ、そのことを Comments が出す） */}
          {note.permissions.manage ? (
            <FreshOnOpen>
              <CommentsControl id={note.id} acceptsComments={note.acceptsComments} />
            </FreshOnOpen>
          ) : (
            note.acceptsComments && (
              <p className={`${hint} mt-0`}>{commentHint(note.author, tHints)}</p>
            )
          )}
          <Suspense fallback={<LoadingSkeleton kind="comments" />}>
            <NoteComments
              id={note.id}
              comments={comments}
              acceptsComments={note.acceptsComments}
              writer={
                reader && {
                  userId: reader.id,
                  editorMode: editorModeOf(reader),
                  fileMaxMib: reader.fileMaxMib,
                }
              }
              linked={linkedComment}
              withoutWriter={
                <ListFailed label={t('comments')} continued={false} firstPath={shownPath} />
              }
            />
          </Suspense>
        </section>
        {/* 閲覧の記録は本文と一緒に置き、欄の読み込み直しでは作り直さない */}
        <ViewRecorder id={note.id} />
        <NoteOpenUsage id={note.id} />
        <Suspense>
          <HoldingBooks books={holdingBooks} />
        </Suspense>
        {/* 本文の最後に足すだけなので、待つ間は場所を取らない（リンクがなければ何も出さない） */}
        <Suspense>
          <NoteBacklinks id={note.id} backlinks={backlinks} />
        </Suspense>
        <Suspense>
          <DraftLinks drafts={draftLinks} backlinks={backlinks} />
        </Suspense>
      </div>
    </ReadingView>
  );
}

/** コメントの欄の中身。取れたら一覧を、取れなければ（null）読み込み直しを出す */
async function NoteComments({
  id,
  comments,
  acceptsComments,
  writer,
  linked,
  withoutWriter,
}: {
  id: string;
  comments: Promise<{ threads: CommentThread[]; continues: boolean } | null>;
  acceptsComments: boolean;
  writer: ComponentProps<typeof Comments>['writer'];
  linked: string | null;
  withoutWriter: ReactNode;
}) {
  const first = await comments;
  return (
    <Comments
      noteId={id}
      initial={first?.threads ?? null}
      continues={first?.continues}
      acceptsComments={acceptsComments}
      writer={writer}
      linked={linked}
      withoutWriter={withoutWriter}
    />
  );
}

/** このノートへのリンクの欄。取れたら一覧を、取れなければ（null）読み込み直しを出す */
async function NoteBacklinks({
  id,
  backlinks,
}: {
  id: string;
  backlinks: Promise<Backlink[] | null>;
}) {
  return <Backlinks noteId={id} initial={await backlinks} />;
}

/** このノートへのリンクの欄へ移るリンク。欄と同じ取得を待ち、リンクがあるときだけ出す */
async function NoteBacklinksJump({ backlinks }: { backlinks: Promise<Backlink[] | null> }) {
  return <BacklinksJump initial={await backlinks} />;
}

type ReadDraft = NoteDraft & { openSuggestions: number };

/** 決めていない修正提案の件数。ダイアログのある編集画面へ移る。なければ出さない */
function OpenSuggestions({
  draft: { id, openSuggestions: count },
  className = '',
}: {
  draft: ReadDraft;
  className?: string;
}) {
  const t = useTranslations('Note');
  if (count === 0) return null;
  return (
    <Link href={`/notes/${encodeURIComponent(id)}/edit`} className={`${actionLink} ${className}`}>
      <CompareIcon />
      {t('suggestions', { count })}
    </Link>
  );
}

/** まだ公開していないノートを、持ち主か共同編集者が開いたとき。manages は持ち主か */
function Unpublished({ draft, manages }: { draft: ReadDraft; manages: boolean }) {
  const t = useTranslations('Note');
  const preview = useTranslations('DraftPreview');
  const { displayTitle, t: note } = useNoteWords();
  return (
    <article className="surface">
      <h1 className="wrap-anywhere text-display">{displayTitle(draft.title)}</h1>
      <div className={noteMeta}>
        <span className={badge}>{note('unpublished')}</span>
        <Link href={`/notes/${encodeURIComponent(draft.id)}/edit`} className={actionLink}>
          <PenIcon />
          {manages ? t('edit') : preview('join')}
        </Link>
        <OpenSuggestions draft={draft} />
        <Link href={`/notes/${encodeURIComponent(draft.id)}/revisions`} className={actionLink}>
          <HistoryIcon />
          {t('history')}
        </Link>
        {manages && <DuplicateNoteButton id={draft.id} />}
      </div>
      {manages && <RereadIfTrashed id={draft.id} />}
      <DraftPreview id={draft.id} pageTitle={draft.title} />
      <p className={alert}>{t('unpublished', { audience: publicationAudience(draft).audience })}</p>
    </article>
  );
}
