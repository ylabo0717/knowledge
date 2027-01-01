'use client';

import { isDefinedError, safe } from '@orpc/client';
import Link from 'next/link';
import type { Locale } from 'next-intl';
import { useTranslations } from 'next-intl';
import {
  createContext,
  type Dispatch,
  type FormEvent,
  type ReactNode,
  type Ref,
  type SetStateAction,
  useContext,
  useEffect,
  useEffectEvent,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { flushSync } from 'react-dom';
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '../../../components/ui/alert-dialog';
import { Button } from '../../../components/ui/button';
import { PenIcon, ReplyIcon, SendIcon, TrashIcon } from '../../../components/ui/icons';
import {
  browserApi,
  type CommentThread,
  type EditorMode,
  type NoteComment,
} from '../../../lib/api';
import { apiErrorMessage, useApiErrorText } from '../../../lib/api-error-message';
import type { WaitingAttachments } from '../../../lib/autosave';
import { sharingFiles, withCommentCards } from '../../../lib/body-cards';
import type { CommentQuote } from '../../../lib/body-quote';
import { bodyLang } from '../../../lib/body-words';
import { type OpenForm, withOpenForms } from '../../../lib/comment-forms';
import { commentLinkPath } from '../../../lib/comment-link';
import { allComments } from '../../../lib/comment-pages';
import { commentErrorText, commentSaver, commentSender } from '../../../lib/comment-sender';
import { commentAiLabel, userPath } from '../../../lib/note-display';
import { commentAnchor } from '../../../lib/note-sections';
import { UnsavedMark } from '../../../lib/unsaved-mark';
import { useBodyWords } from '../../../lib/use-body-words';
import { useNoteWords } from '../../../lib/use-note-words';
import { BodyHtml } from '../../body-html';
import { ClientForm } from '../../client-form';
import { Failure } from '../../failure-message';
import { MarkdownEditor, type MarkdownEditorHandle } from '../../notes/markdown-editor';
import { NoteBody } from '../../notes/note-body';
import { actions, aiBadge, hint, noteMeta } from '../../styles';
import { useCopyLink } from '../../use-copy-link';
import { UserAvatar } from '../../user-avatar';
import { useCommentCount } from './comment-count';
import { CommentLanding, CopyCommentLink, CopyLinkFailed } from './comment-link';
import { CommentLikeButton, useCommentLikes } from './like-button';
import { CommentQuotation, QuotedText, QuoteSources, useQuote } from './quote-comment';
import { SectionRetry, useSection } from './section';
import { SeenComments } from './seen-comments';

/** 書く欄の上に出す、選んだ文と、食い違ったときの最新の内容。Markdown の原文のまま、改行も出す */
const quoted =
  'm-0 wrap-anywhere whitespace-pre-wrap border-l-2 border-border-strong pl-3 text-meta text-muted';

/**
 * 吹き出し。幅は中身に合わせる。
 * 人のほうを指すしっぽは、45 度回した四角の 2 辺にだけ枠を付けて作る（コントラストテーマでも枠で形が見える）
 */
const bubble =
  "comment-bubble relative box-border max-w-full rounded-card border px-4 py-2.5 before:absolute before:top-4 before:size-2.5 before:rotate-45 before:border-inherit before:bg-inherit before:content-['']";

/** 名前・吹き出し・操作を縦に並べる列。本文の中に表示するファイルは自分の幅を持たず、中身の幅に合わせると縮むので、列を幅いっぱいに広げる */
const column =
  'grid min-w-0 grid-cols-1 gap-1.5 has-[.file-embed]:flex-1 has-[.file-embed]:justify-items-stretch';

/** ほかの人のコメントは左に寄せ、アイコンを吹き出しの外に置く */
const others = {
  row: 'gap-3 pr-12 max-sm:gap-2.5 max-sm:pr-0',
  column: 'justify-items-start',
  line: '',
  bubble: `${bubble} border-border bg-bg before:-left-1.5 before:border-b before:border-l`,
};

/**
 * 自分のコメントは右に寄せる。右の余白（pr-2）は、しっぽをコメントの欄の中に収める分。
 * 淡い空色の上で見えにくい本文の線と赤い文字は、globals.css の .own-comment で直す
 */
const own = {
  row: 'justify-end pr-2 pl-12 max-sm:pl-4',
  column: 'justify-items-end',
  /** 名前の行と操作の行。折り返しても右にそろえる */
  line: 'justify-end',
  bubble: `${bubble} own-comment border-accent/25 bg-accent-soft before:-right-1.5 before:border-t before:border-r`,
};

/** コメントのリンクで着く所。上のヘッダーに付かないように空ける。着いたときに吹き出しを囲む（globals.css の [data-landed]）ので、フォーカスの枠は重ねない */
const landable = 'scroll-mt-4 outline-hidden';

/** 書き直している間は、書く欄に幅いっぱいを使う */
const editing = { row: '', column: 'flex-1', line: '', bubble: '' };

/**
 * 一覧を読み直す。書く・変える操作のあとに呼び、done があれば、済んだこととして読み上げる。
 * 読み直せなくても投げず、一覧の上にその旨と「再読み込み」を出す（操作は済んでいるので、送り直させない）
 */
type Reload = (done?: string) => Promise<void>;

/** 書き直し・削除ができなかったときに出す文を引く関数 */
function useMessageOf() {
  const t = useTranslations('Comments');
  const errorText = useApiErrorText();
  return apiErrorMessage((e) => commentErrorText(e, t, errorText));
}

/**
 * noteId のノートに投稿する（parentId があれば、そのコメントに返信する）、CommentForm の onSubmit を作る。quote は本文から選んだ文。
 * userId は書く人。別の人がログインしていれば、その人のコメントにせずに API が断る。
 * 投稿できたら onPosted を呼び、書けたと返れば一覧を読み直す
 */
function usePostComment(
  noteId: string,
  userId: string,
  { parentId = null, quote = null }: { parentId?: string | null; quote?: CommentQuote | null },
  reload: Reload,
  onPosted: () => void,
) {
  const t = useTranslations('Comments');
  const errorText = useApiErrorText();
  const [send] = useState(() =>
    commentSender(
      (comment) => browserApi.comments.create(comment, { context: { writer: userId } }),
      () => crypto.randomUUID(),
      t,
      errorText,
    ),
  );
  return async (body: string): Promise<string | null> => {
    const sent = await send({ noteId, parentId, body, quote });
    if (sent.kind === 'posted') onPosted();
    if (sent.kind !== 'failed') await reload(sent.kind === 'posted' ? t('posted') : undefined);
    return sent.kind === 'posted' ? null : sent.message;
  };
}

/** コメントを書く人。書く欄を書く画面の本文と同じに開くのに使う（表示方式と、並べ方を残す端末の記録と、画像でないファイルの上限） */
interface Writer {
  userId: string;
  editorMode: EditorMode;
  fileMaxMib: number;
}

const CommentWriter = createContext<Writer>({ userId: '', editorMode: 'source', fileMaxMib: 0 });

/** フォーカスのあった部品が消えて、どこにもフォーカスがないか。応答を待つ間にほかの所へ移ったフォーカスを奪わないよう、移す前に確かめる */
const focusLost = () => document.activeElement === document.body;

/** 開いている返信と編集の欄。一覧から消えたコメントの欄も残せるよう、コメントごとではなく Comments が持つ */
const OpenForms = createContext<{
  forms: readonly OpenForm[];
  setForms: Dispatch<SetStateAction<readonly OpenForm[]>>;
}>({ forms: [], setForms: () => {} });

/** id のコメントの、返信か編集の欄を開け閉めする。opened は開いたときのコメントで、閉じていれば null */
function useOpenForm(kind: OpenForm['kind'], id: string) {
  const { forms, setForms } = useContext(OpenForms);
  const others = (open: readonly OpenForm[]) =>
    open.filter((form) => form.kind !== kind || form.comment.id !== id);
  return {
    opened: forms.find((form) => form.kind === kind && form.comment.id === id)?.comment ?? null,
    open: (comment: NoteComment) => setForms((open) => [...others(open), { kind, comment }]),
    close: () => setForms(others),
  };
}

/**
 * 読む画面のコメントの欄の中身（見出しは page.tsx が本文と一緒に先に出す）。一覧と、コメントを書く欄を出す。
 * コメントは吹き出しにし、自分のものは右に、ほかの人のものは左に寄せる。
 * 返信は返信でないコメントにだけ付けられ、自分のコメントは編集・削除できる。
 * 書いたり変えたりしたら一覧を API から読み直す（削除したコメントの印を残すかは API が決め、画面は決め直さない）。
 * initial はページを描いたときに取れた一覧で、取れなければ null。そのときは読み込めなかったことと「もう一度読み込む」だけを出し、
 * 一覧が見えないまま書かせない。
 * ノートがコメントを受け付けなければ（acceptsComments が false）、書く欄と「返信」の代わりにそのことを出し、すでにあるコメントは残す。
 * 書いている間に、コメントがほかの画面で削除されたり、受け付けなくなったりしても、書きかけのある欄は残す
 */
export function Comments({
  writer,
  withoutWriter = null,
  ...props
}: Omit<CommentsProps, 'writer'> & {
  /** 読む人。取れなければ null */
  writer: Writer | null;
  /** 読む人を一度も取れていないときに、欄の代わりに出すもの */
  withoutWriter?: ReactNode;
}) {
  // 読み直したときだけ取れなければ、書きかけを消さないよう前の人のまま出す（別の人になっていれば、送ったときに API が断る）
  const [last, setLast] = useState(writer);
  if (writer !== null && writer !== last && JSON.stringify(writer) !== JSON.stringify(last)) {
    setLast(writer);
  }
  const known = writer ?? last;
  if (known === null) return withoutWriter;
  // ほかのタブで別の人がログインして描き直したら作り直し、前の人の書きかけを引き継がない
  return <CommentsOf key={known.userId} writer={known} {...props} />;
}

interface CommentsProps {
  noteId: string;
  initial: CommentThread[] | null;
  /** initial が一覧の先頭のページだけで、続きがあるか。あれば、続きも読んで出す */
  continues?: boolean;
  acceptsComments: boolean;
  writer: Writer;
  /** コメントのリンクで来たときの、リンクが指すコメントの ID */
  linked?: string | null;
}

function CommentsOf({
  noteId,
  initial,
  continues = false,
  acceptsComments,
  writer,
  linked = null,
}: CommentsProps) {
  const t = useTranslations('Comments');
  const common = useTranslations('Common');
  const words = useBodyWords();
  const first = useMemo(
    () => initial && { threads: initial, complete: !continues },
    [initial, continues],
  );
  const {
    data,
    failed,
    pending,
    reload: load,
  } = useSection(first, async () => ({
    threads: await withCommentCards(
      await allComments((cursor) => browserApi.comments.list({ id: noteId, cursor })),
      sharingFiles(browserApi),
      words,
      noteId,
    ),
    complete: true,
  }));
  // すべて読んだあとにページを読み直して先頭のページだけが届いたら、続きを読み終えるまで前の一覧を出し、読んでいたコメントを消さない
  const [whole, setWhole] = useState(data?.complete ? data : null);
  if (data?.complete && data !== whole) setWhole(data);
  const list = data?.complete ? data : (whole ?? data);
  const threads = list?.threads ?? null;
  /** 先頭のページだけを出しているか */
  const partial = list?.complete === false;
  const loadRest = useEffectEvent(() => void load());
  useEffect(() => {
    if (continues && initial !== null) loadRest();
  }, [continues, initial]);
  useCommentCount(partial ? null : threads);
  const [forms, setForms] = useState<readonly OpenForm[]>([]);
  /** 済んだ操作の読み上げ。続けて同じ操作をしても読み上げるよう、読み直す前に空にする */
  const [done, setDone] = useState('');
  // 書いたあとに読み直せず、書いた結果がまだ一覧に入っていないか。新しい一覧が届いたら消す
  const [behind, setBehind] = useState(false);
  const [shownThreads, setShownThreads] = useState(threads);
  if (threads !== shownThreads) {
    setShownThreads(threads);
    setBehind(false);
  }
  const reload: Reload = async (next = '') => {
    setDone('');
    if (!(await load()) && next !== '') setBehind(true);
    setDone(next);
  };
  const { quote, setQuote } = useQuote();
  // 送っている間に選び直した文は、次のコメントに付けるために残す
  const post = usePostComment(noteId, writer.userId, { quote }, reload, () =>
    setQuote((current) => (current === quote ? null : current)),
  );
  const landing = (
    <CommentLanding linked={linked} loaded={threads !== null && !partial && !failed} />
  );
  if (threads === null) {
    return (
      <>
        {landing}
        <SectionRetry pending={pending} onRetry={load}>
          {t('failed')}
        </SectionRetry>
      </>
    );
  }
  const shown = withOpenForms(threads, forms);
  return (
    <>
      {landing}
      <SeenComments threads={threads} userId={writer.userId} />
      <CommentWriter value={writer}>
        <OpenForms value={{ forms, setForms }}>
          <p role="status" className="sr-only">
            {done}
          </p>
          {failed && (
            <SectionRetry pending={pending} onRetry={load}>
              {t(behind ? 'reloadFailed' : 'latestFailed')}
            </SectionRetry>
          )}
          {!acceptsComments && <p className={hint}>{t('closed')}</p>}
          {shown.length === 0 ? (
            acceptsComments && <p className={hint}>{t('none')}</p>
          ) : (
            <QuoteSources noteId={noteId} comments={threads}>
              <ol className="my-7 grid list-none grid-cols-1 gap-7 p-0">
                {shown.map((thread, index) => (
                  <Thread
                    key={thread.id}
                    number={index + 1}
                    noteId={noteId}
                    thread={thread}
                    acceptsComments={acceptsComments}
                    reload={reload}
                  />
                ))}
              </ol>
            </QuoteSources>
          )}
          {partial && !failed && <p role="status">{common('loading')}</p>}
          <CommentForm
            noteId={noteId}
            label={t('label')}
            submitLabel={
              <>
                <SendIcon />
                {t('submit')}
              </>
            }
            closed={!acceptsComments}
            // 残すと、また受け付けたときに、忘れたころの引用が付く
            onClosed={() => setQuote(null)}
            quote={quote}
            onRemoveQuote={() => setQuote(null)}
            onSubmit={post}
          />
        </OpenForms>
      </CommentWriter>
    </>
  );
}

/** 返信でないコメントと、その返信。「返信」を押すと、返信の最後に返信を書く欄を開く */
function Thread({
  number,
  noteId,
  thread,
  acceptsComments,
  reload,
}: {
  noteId: string;
  thread: CommentThread;
  number: number;
  acceptsComments: boolean;
  reload: Reload;
}) {
  const t = useTranslations('Comments');
  const { userId } = useContext(CommentWriter);
  const { opened, open, close } = useOpenForm('reply', thread.id);
  const replying = opened !== null;
  const replyButton = useRef<HTMLButtonElement>(null);
  /** 返信の欄を閉じ、フォーカスを開いたボタンへ戻す */
  const closeReply = () => {
    flushSync(close);
    if (focusLost()) replyButton.current?.focus();
  };
  const reply = usePostComment(noteId, userId, { parentId: thread.id }, reload, closeReply);
  return (
    <li>
      {thread.deleted ? (
        <p
          id={commentAnchor(thread.id)}
          className={`${landable} comment-deleted m-0 w-fit rounded-card border border-border-strong border-dashed px-4 py-2 text-meta text-muted`}
        >
          {t('deleted')}
        </p>
      ) : (
        <CommentItem
          noteId={noteId}
          position={String(number)}
          comment={thread}
          reload={reload}
          onReply={acceptsComments ? () => open(thread) : undefined}
          replyButton={replyButton}
        />
      )}
      {(thread.replies.length > 0 || replying) && (
        <div className="mt-3 ml-4 border-l-2 border-l-border-strong pl-4 max-sm:ml-2 max-sm:pl-2.5">
          {thread.replies.length > 0 && (
            <ol className="m-0 grid list-none grid-cols-1 gap-4 p-0">
              {thread.replies.map((comment, index) => (
                <li key={comment.id}>
                  <CommentItem
                    position={`${number}-${index + 1}`}
                    noteId={noteId}
                    comment={comment}
                    reload={reload}
                  />
                </li>
              ))}
            </ol>
          )}
          {replying && (
            <CommentForm
              noteId={noteId}
              label={t('reply')}
              submitLabel={
                <>
                  <SendIcon />
                  {t('sendReply')}
                </>
              }
              focus
              closed={!acceptsComments}
              // 隠すだけだと、また受け付けたときに勝手に開いてフォーカスを奪う
              onClosed={close}
              onCancel={closeReply}
              onSubmit={reply}
            />
          )}
        </div>
      )}
    </li>
  );
}

/** 1 つのコメントの吹き出し。上に書いた人と日時、下に操作を置く。いいねと「リンクをコピー」と、onReply があれば「返信」を、自分のコメントなら「編集」と「削除」を出す */
function CommentItem({
  position,
  noteId,
  comment,
  reload,
  onReply,
  replyButton,
}: {
  noteId: string;
  comment: NoteComment;
  position: string;
  reload: Reload;
  onReply?: () => void;
  replyButton?: Ref<HTMLButtonElement>;
}) {
  const t = useTranslations('Comments');
  const messageOf = useMessageOf();
  const { authorName, formatDateTime } = useNoteWords();
  const { opened, open, close } = useOpenForm('edit', comment.id);
  const likes = useCommentLikes(comment);
  const link = useCopyLink(commentLinkPath(noteId, comment.id));
  const editButton = useRef<HTMLButtonElement>(null);
  /** 編集の欄を閉じ、フォーカスを開いたボタンへ戻す */
  const closeEditor = () => {
    flushSync(close);
    if (focusLost()) editButton.current?.focus();
  };
  const [error, setError] = useState<string | null>(null);
  const name = authorName(comment.author);
  const ai = commentAiLabel(comment, t);
  const [excerpt, setExcerpt] = useState('');
  const target = excerpt
    ? t('target', { name, excerpt, position })
    : t('targetWithoutExcerpt', { name, position });
  const { userId } = useContext(CommentWriter);
  const mine = comment.author.id === userId;
  const side = opened ? editing : mine ? own : others;

  // 確かめるダイアログで「削除する」を押したときに呼ぶ。終わるまでダイアログが開いたままで、ほかの操作はできない
  const remove = async () => {
    setError(null);
    const { error } = await safe(
      browserApi.comments.delete({
        params: { id: comment.id },
        headers: { 'if-match': `"${comment.version}"` },
      }),
    );
    if (error === null) await reload(t('deletedDone'));
    else if (isDefinedError(error) && error.code === 'CONFLICT') {
      setError(t('deleteConflict'));
      await reload();
    } else setError(messageOf(error, t('deleteFailed')));
  };

  return (
    <article
      id={commentAnchor(comment.id)}
      aria-label={target}
      className={`${landable} flex ${side.row}`}
    >
      {!mine && <UserAvatar user={comment.author} size="medium" />}
      <div className={`${column} ${side.column}`}>
        <div className={`${noteMeta} ${side.line}`}>
          {/* 無効になった人はユーザー名を出さないのでリンクしない */}
          {comment.author.disabled ? (
            <span className="font-semibold text-fg">{name}</span>
          ) : (
            <Link
              href={userPath(comment.author.handle)}
              className="font-semibold text-fg no-underline hover:text-accent hover:underline"
            >
              {name}
            </Link>
          )}
          {ai && (
            <span className={aiBadge} title={ai}>
              AI
            </span>
          )}
          <time dateTime={comment.createdAt}>{formatDateTime(comment.createdAt)}</time>
          {comment.editedAt && (
            <span title={t('editedAt', { editedAt: formatDateTime(comment.editedAt) })}>
              {t('edited')}
            </span>
          )}
        </div>
        <div className={side.bubble}>
          {comment.quote && <CommentQuotation noteId={noteId} quote={comment.quote} />}
          {opened ? (
            <EditForm noteId={noteId} comment={opened} reload={reload} onClose={closeEditor} />
          ) : (
            <CommentHtml onExcerpt={setExcerpt} html={comment.html} lang={bodyLang(comment.body)} />
          )}
        </div>
        {!opened && (
          <>
            <div className={`${actions} ${side.line}`}>
              <CommentLikeButton target={target} comment={comment} state={likes} />
              {onReply && (
                <Button
                  aria-label={t('replyTo', { target })}
                  ref={replyButton}
                  size="small"
                  onClick={onReply}
                >
                  <ReplyIcon />
                  {t('reply')}
                </Button>
              )}
              <CopyCommentLink state={link} target={target} />
              {comment.permissions.edit && (
                <>
                  <Button
                    aria-label={t('editTarget', { target })}
                    ref={editButton}
                    size="small"
                    onClick={() => open(comment)}
                  >
                    <PenIcon />
                    {t('edit')}
                  </Button>
                  {/* 削除したコメントは戻せないので確かめる */}
                  <AlertDialog key={comment.version}>
                    <AlertDialogTrigger
                      aria-label={t('deleteTarget', { target })}
                      tone="danger"
                      size="small"
                    >
                      <TrashIcon />
                      {t('delete')}
                    </AlertDialogTrigger>
                    <AlertDialogContent>
                      <AlertDialogTitle>{t('deleteTitle')}</AlertDialogTitle>
                      <AlertDialogDescription>{t('deleteGuide')}</AlertDialogDescription>
                      <div className={actions}>
                        <AlertDialogClose>{t('cancel')}</AlertDialogClose>
                        <AlertDialogClose
                          value="confirm"
                          tone="danger"
                          action={remove}
                          data-agent-confirm={t('agentDelete')}
                        >
                          <TrashIcon />
                          {t('confirmDelete')}
                        </AlertDialogClose>
                      </div>
                    </AlertDialogContent>
                  </AlertDialog>
                </>
              )}
            </div>
            {likes.error && <Failure>{likes.error}</Failure>}
            <CopyLinkFailed state={link} />
            {error && <Failure>{error}</Failure>}
          </>
        )}
      </div>
    </article>
  );
}

/**
 * 自分のコメントを書き直す欄。comment は編集を始めたときのコメント。始めたあとにほかの画面で書き直されていれば、保存せずに
 * 最新の内容を欄の上に出し、書いたものは残す。もう一度「保存する」を押すと、出した最新の内容を上書きする
 */
function EditForm({
  noteId,
  comment,
  reload,
  onClose,
}: {
  noteId: string;
  comment: NoteComment;
  reload: Reload;
  onClose: () => void;
}) {
  const t = useTranslations('Comments');
  const messageOf = useMessageOf();
  const [save] = useState(() =>
    commentSaver(browserApi.comments.update, comment, (e) => messageOf(e, t('sendFailed'))),
  );
  const [latest, setLatest] = useState<string | null>(null);
  return (
    <>
      {latest !== null && (
        <div className="mt-3">
          <p className="m-0 font-semibold">{t('latest')}</p>
          <blockquote className={quoted}>{latest}</blockquote>
        </div>
      )}
      <CommentForm
        noteId={noteId}
        label={t('editLabel')}
        submitLabel={t('save')}
        initial={comment.body}
        focus
        onCancel={onClose}
        onSubmit={async (body) => {
          const saved = await save(body);
          if (saved.kind === 'failed') return saved.message;
          if (saved.kind === 'conflicted') {
            setLatest(saved.current.body);
            await reload();
            return t('editConflict');
          }
          onClose();
          await reload(t('savedDone'));
          return null;
        }}
      />
    </>
  );
}

/** コメントの本文。書いたときに API がノートの公開と同じやり方で変換・無害化した HTML を、読む画面の本文と同じ見た目で出す */
function CommentHtml({
  html,
  lang,
  onExcerpt,
}: {
  html: string;
  lang: Locale;
  onExcerpt: (text: string) => void;
}) {
  const body = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 編集で html が変わったら、描き直した本文から操作名の抜粋を取り直す
  useLayoutEffect(() => {
    if (body.current) onExcerpt(commentExcerpt(body.current));
  }, [html, onExcerpt]);
  return <BodyHtml ref={body} className="note-body my-1" lang={lang} html={html} />;
}

/** Markdown の解釈は表示とそろえ、リンクの文字と画像の説明を読む。長文でも本文全体や行き先を取り出さない */
function commentExcerpt(body: HTMLElement) {
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
    // 数式は MathML の文字を残し、同じ式の TeX 原文（annotation）は重ねて読まない。
    acceptNode: (node) =>
      node instanceof Element &&
      node.matches(
        '[hidden], [aria-hidden="true"], script, style, annotation, annotation-xml, .sr-only, .mention-name, button, svg',
      )
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT,
  });
  let text = '';
  for (let i = 0; i < 128 && text.length < 1024; i++) {
    const node = walker.nextNode();
    if (!node) break;
    if (node instanceof Text) text += node.substringData(0, 1024 - text.length);
    else if (node instanceof HTMLImageElement) text += node.alt.slice(0, 1024 - text.length);
    else if (
      node instanceof Element &&
      node.matches('p, br, li, pre, tr, td, th, h1, h2, h3, h4, h5, h6')
    )
      text += ' ';
  }
  return Array.from(text.replace(/\s+/g, ' ').trim()).slice(0, 32).join('');
}

/**
 * コメントの本文を書く欄。地の上に置く白い面に載せる。書く画面の本文と同じ部品（NoteBody と MarkdownEditor）で、記法・補完・書式のツールバー・
 * 画像やファイルの貼り付け・ドラッグ＆ドロップ・添付のボタン・「書く｜プレビュー」がノートと同じに使える。
 * Ctrl+Enter（macOS は Command+Enter）でも送る。前後の空白だけのときと、添付を送っている間は送れない。onSubmit は、送れたら null を返し（欄を空にする）、
 * 送れなければそのわけを返す（原稿を残してわけを出す）。書く欄から送ったら、続けて書けるよう、空にした欄へフォーカスを戻す。
 * focus なら、開いたときに書く欄へ移る（「返信」「編集」を押したあと）。
 * quote（本文から選んだ文）が入ったら、欄の上に示して書く欄へ移る。
 * ノートがコメントを受け付けない（closed）あいだは出さない。書きかけがある間に受け付けなくなったら、写せるように残す（送ると、受け付けていないと分かる）。
 * onClosed は、受け付けなくなって欄を消したときに呼ぶ
 */
function CommentForm({
  noteId,
  label,
  submitLabel,
  initial = '',
  focus = false,
  closed = false,
  onClosed,
  quote = null,
  onRemoveQuote,
  onSubmit,
  onCancel,
}: {
  noteId: string;
  label: string;
  submitLabel: ReactNode;
  initial?: string;
  focus?: boolean;
  closed?: boolean;
  onClosed?: () => void;
  quote?: CommentQuote | null;
  onRemoveQuote?: () => void;
  onSubmit: (body: string) => Promise<string | null>;
  onCancel?: () => void;
}) {
  const t = useTranslations('Comments');
  const { userId, editorMode, fileMaxMib } = useContext(CommentWriter);
  const [text, setText] = useState(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<WaitingAttachments>({ uploading: 0, failed: 0 });
  // 送れたら作り直して空にする（待っている添付と元に戻すの履歴も消す）
  const [round, setRound] = useState(0);
  const editor = useRef<MarkdownEditorHandle>(null);
  const editorArea = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);
  // プレビューの見出しや脚注の id を、ノートの本文・コメント・ほかの書く欄のプレビューと重ねない
  const previewIdPrefix = `comment-preview-${useId().replace(/[^A-Za-z0-9]/g, '')}-`;

  useEffect(() => {
    if (focus) editor.current?.focus();
  }, [focus]);

  // 画面のルーターは離れたページを隠して残し、戻ると effect をやり直す。同じ引用で書く欄へ移り直さないよう、移ったものを覚える
  const shownQuote = useRef<CommentQuote | null>(null);
  useEffect(() => {
    if (quote === shownQuote.current) return;
    shownQuote.current = quote;
    if (quote === null) return;
    form.current?.scrollIntoView({ block: 'center' });
    editor.current?.focus();
  }, [quote]);

  const waiting = attachments.uploading + attachments.failed;
  // 受け付けなくなったときに 1 度だけ決める。残した欄を、写し終えて空にしただけで消さない
  const [wasClosed, setWasClosed] = useState(false);
  const [hidden, setHidden] = useState(false);
  if (closed !== wasClosed) {
    setWasClosed(closed);
    setHidden(closed && text.trim() === '' && waiting === 0);
  }
  useEffect(() => {
    if (hidden) onClosed?.();
  }, [hidden, onClosed]);

  const sendable = !pending && text.trim() !== '' && waiting === 0;
  const submit = async () => {
    if (!sendable) return;
    const fromEditor = editorArea.current?.contains(document.activeElement);
    setPending(true);
    setError(null);
    const failure = await onSubmit(text);
    flushSync(() => {
      if (failure === null) {
        setText('');
        setRound((n) => n + 1);
      }
      setError(failure);
      setPending(false);
    });
    // 応答を待つ間に、ほかの所で打ち始めていれば奪わない
    const inForm = form.current?.contains(document.activeElement);
    if (fromEditor && (inForm || focusLost())) editor.current?.focus();
  };

  if (hidden) return null;
  return (
    <ClientForm
      ref={form}
      className="comment-form mt-3 grid gap-2 rounded-card border border-border bg-bg p-4 max-sm:p-3"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void submit();
      }}
    >
      {(text !== initial || waiting > 0) && <UnsavedMark />}
      {quote && (
        <div className="flex flex-wrap items-start justify-end gap-x-3 gap-y-1">
          <blockquote className={`line-clamp-3 min-w-0 flex-1 basis-60 ${quoted}`}>
            <QuotedText quote={quote} />
          </blockquote>
          <Button
            size="small"
            disabled={pending}
            onClick={() => {
              onRemoveQuote?.();
              editor.current?.focus();
            }}
          >
            {t('removeQuote')}
          </Button>
        </div>
      )}
      <NoteBody
        key={round}
        label={label}
        previewIdPrefix={previewIdPrefix}
        userId={userId}
        markdown={text}
        editorArea={editorArea}
        uploading={attachments.uploading}
        sideBySide={false}
        headingMenu={false}
      >
        <div ref={editorArea} className="contents">
          <MarkdownEditor
            ref={editor}
            writer={userId}
            fileMaxMib={fileMaxMib}
            label={label}
            initialDoc={round === 0 ? initial : ''}
            mode={editorMode}
            readOnly={pending}
            onChange={setText}
            onUploadsChange={setAttachments}
            commentOn={noteId}
            placeholder={t('placeholder')}
            onSubmit={() => void submit()}
          />
        </div>
      </NoteBody>
      <div className={actions}>
        <Button
          type="submit"
          tone="primary"
          disabled={!sendable}
          data-agent-confirm={t('agentSubmit')}
        >
          {submitLabel}
        </Button>
        {onCancel && (
          <Button onClick={onCancel} disabled={pending}>
            {t('cancel')}
          </Button>
        )}
        {waiting > 0 && (
          <span className={hint}>{t(attachments.failed > 0 ? 'uploadFailed' : 'uploading')}</span>
        )}
      </div>
      {error && <Failure>{error}</Failure>}
    </ClientForm>
  );
}
