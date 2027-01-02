'use client';

import { NOTE_TITLE_MAX_LENGTH } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { CompositionEvent, ReactNode } from 'react';
import {
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import {
  AlertIcon,
  CheckIcon,
  FilePlusIcon,
  HistoryIcon,
  MaximizeIcon,
  SyncIcon,
} from '../../components/ui/icons';
import { useShortcut } from '../../components/ui/shortcuts';
import { LabeledSwitch } from '../../components/ui/switch';
import { TitleInput } from '../../components/ui/textarea';
import { HelpTip } from '../../components/ui/tooltip';
import type { Words } from '../../i18n/words';
import { browserApi, type EditorMode, type NoteDraft } from '../../lib/api';
import {
  type ApiErrorText,
  apiErrorMessage,
  useApiErrorMessage,
  useApiErrorText,
} from '../../lib/api-error-message';
import { handlesOf } from '../../lib/audience';
import {
  type AutosaveEvent,
  type AutosaveState,
  autosaveDelay,
  createdNote,
  type Draft,
  editPathOnceCreated,
  editsOtherNote,
  forkKeepsDraft,
  hasSecretWarning,
  laterPeople,
  newAutosave,
  publicationLabel,
  refOf,
  type SaveRequest,
  shownStatus,
  targetOf,
  type WaitingAttachments,
  waitingToSave,
  withLaterPeople,
} from '../../lib/autosave';
import { hasCoEditors, isCoEditor, lookedEvent, openedAutosave } from '../../lib/co-editing';
import { askDailyDate } from '../../lib/daily-choice';
import { draftDiff } from '../../lib/draft-diff';
import {
  type EditorSession,
  editorSession,
  markNewNote,
  newNoteAtEntry,
  sessionToContinue,
} from '../../lib/editor-session';
import { endSentence } from '../../lib/end-sentence';
import { noteTitleFromHtml } from '../../lib/file-paste';
import { focusStays } from '../../lib/focus-stays';
import { focusesBodyOnOpen } from '../../lib/new-note-focus';
import { listedAs, sharedDraftText } from '../../lib/own-notes';
import { renameHere } from '../../lib/pending-move';
import { readAfterSentSaves } from '../../lib/pending-saves';
import { publishOutcome, publishPlan } from '../../lib/publish-confirm';
import { publicationAudience, publicationStatus } from '../../lib/restricted-audience';
import {
  createdEvent,
  refusedEvent,
  relationsChangedEvent,
  suggestionAppliedEvent,
  updatedEvent,
} from '../../lib/save-events';
import { wasTrashed } from '../../lib/trashed-notes';
import type { UndescribedImage } from '../../lib/undescribed-images';
import { useBodyWords } from '../../lib/use-body-words';
import { useNoteWords } from '../../lib/use-note-words';
import { AgentEditedMark } from '../agent-edited-mark';
import { FailureMessage } from '../failure-message';
import { arrival, NewNoteLink, useNewNoteOpens } from '../new-note-link';
import { SettledLink } from '../settled-link';
import { actionLink, actions, alert, badge, textLink } from '../styles';
import { TodayNoteLink, useTodayDate } from '../today-note-link';
import { PublishedActions } from './[id]/published-actions';
import { TrashButton } from './[id]/trash-button';
import { VisibilityControl } from './[id]/visibility-control';
import { AppendComment } from './append-comment';
import { BeingEditedPanel, useTurns } from './being-edited';
import { CopyDraft } from './copy-draft';
import { useEditPosition, useWriteAtEnd } from './edit-position';
import { EmojiPicker } from './emoji-picker';
import { EndButton } from './end-button';
import { useFindReplace } from './find-replace';
import { MarkdownEditor, type MarkdownEditorHandle } from './markdown-editor';
import { NoteBody, type NoteBodyHandle } from './note-body';
import { NoteRelations } from './note-relations';
import { useNoteReview } from './note-review';
import { NoteSuggestions } from './note-suggestions';
import {
  PublishControl,
  PublishedVersion,
  publishTroubleText,
  readPublication,
} from './publish-dialog';
import { renderPreview } from './render-preview';
import { SecretWarning } from './secret-warning';
import { TagInput } from './tag-input';
import { useTaskAction } from './task-action';
import { useWriterNotice } from './writer-only';

/** 狭い画面で、文字の代わりにアイコンだけを出す保存の状態 */
const briefIcons: Partial<Record<NonNullable<ReturnType<typeof shownStatus>>, typeof CheckIcon>> = {
  saved: CheckIcon,
  unsaved: SyncIcon,
  saving: SyncIcon,
  attachmentUploading: SyncIcon,
  // わけは公開のボタンの下に文字で出る
  attachmentFailed: AlertIcon,
};

/**
 * 保存・作成・公開・付いている関係の変更・修正提案の反映・公開範囲と読める人の変更・公開の確かめ・編集の引き継ぎ・別の下書きへの退避の要求を API に送り、結果を状態遷移のイベントにする。
 * writer は書いている人のユーザー ID。別の人がログインしていれば、その人のノートにせずに API が断る
 */
async function send(
  request: SaveRequest,
  keepalive: boolean,
  writer: string,
  t: Words<'Editor'>,
  errorText: ApiErrorText,
  dailyDate?: string,
): Promise<AutosaveEvent> {
  // keepalive は送信中の本文が合計 64 KiB まで。原稿だけで超えると通常の要求で送る。タブが閉じると途中で切れることがある。
  const draftOptions = (body: Draft) => ({
    context: {
      writer,
      keepalive:
        (keepalive || document.visibilityState === 'hidden') &&
        new Blob([JSON.stringify(body)]).size <= 64 * 1024,
    },
  });
  if (request.kind === 'create' || request.kind === 'fork') {
    // 作るノートごとの Idempotency-Key を付けるので、結果を受け取れずに送り直してもノートは 1 つ
    const body =
      request.kind === 'fork'
        ? { ...request.draft, visibility: request.visibility, sourceId: request.sourceId }
        : { ...request.draft, dailyDate };
    const result = await safe(
      browserApi.notes.create(
        { headers: { 'idempotency-key': request.key }, body },
        draftOptions(body),
      ),
    );
    return createdEvent(request.kind, result, t, errorText);
  }
  const options = { context: { keepalive, writer } };
  if (request.kind === 'takeOver') {
    const result = await safe(
      browserApi.notes.takeOver(
        { params: { id: request.id }, body: { sessionGeneration: request.generation } },
        options,
      ),
    );
    if (isDefinedError(result.error) && result.error.code === 'CONFLICT') {
      return {
        type: 'takeOverFailed',
        message: t('beingEdited.changed'),
        current: result.error.data.current,
      };
    }
    return result.error === null
      ? { type: 'tookOver', current: result.data }
      : {
          type: 'takeOverFailed',
          message: apiErrorMessage(errorText)(result.error, t('beingEdited.failed')),
        };
  }
  if (request.kind === 'check') {
    // 公開中の版を Markdown で読み、確定した内容と比べる。まだ公開していなければ null
    const published = await readPublication(request.id, keepalive);
    return published === 'failed'
      ? { type: 'publicationCheckFailed' }
      : { type: 'publicationChecked', published };
  }
  const versioned = {
    params: { id: request.id },
    headers: { 'if-match': `"${request.version}"` },
  };
  if (request.kind === 'update') {
    const result = await safe(
      browserApi.notes.update({ ...versioned, body: request.draft }, draftOptions(request.draft)),
    );
    return updatedEvent(result, t, errorText);
  }
  if (request.kind === 'changeRelations') {
    const result = await safe(
      browserApi.notes.changeDraftRelations({ ...versioned, body: request.change }, options),
    );
    return relationsChangedEvent(result, request, t, errorText);
  }
  if (request.kind === 'applySuggestion') {
    const result = await safe(
      browserApi.suggestions.apply(
        {
          ...versioned,
          params: { id: request.id, suggestionId: request.suggestionId },
          body: {},
        },
        options,
      ),
    );
    return suggestionAppliedEvent(result, t, errorText);
  }
  const { target, audience } = request;
  const result = await safe(
    browserApi.notes.publish(
      {
        ...versioned,
        body: {
          visibility: target.visibility,
          publishedRevision: target.publishedRevision,
          readers: handlesOf(target.readers),
          // 限定公開で読める人と、非公開にすると外れる人を、確認したときの共同編集者と照合する
          coEditors:
            audience?.visibility === 'private' ||
            (audience?.visibility ?? target.visibility) === 'restricted'
              ? handlesOf(target.coEditors)
              : undefined,
          relationIds: target.relationIds,
          audience: audience && {
            visibility: audience.visibility,
            readers: handlesOf(audience.readers),
          },
          confirmSecrets: request.confirmSecrets,
          clearOutdated: request.clearOutdated,
          expectedSuccessorId: request.expectedSuccessorId,
        },
      },
      options,
    ),
  );
  if (result.error === null) return { type: 'published', note: refOf(result.data) };
  if (isDefinedError(result.error)) {
    if (result.error.code === 'CONFLICT') {
      return { type: 'conflicted', current: result.error.data.current };
    }
    if (result.error.code === 'PUBLISH_TARGET_CHANGED') {
      return { type: 'targetChanged', current: result.error.data.current };
    }
    if (result.error.code === 'SECRETS_FOUND') {
      return { type: 'secretsFound', secrets: result.error.data.secrets };
    }
  }
  return refusedEvent(result.error, t, errorText);
}

/** 文言の中の「別の下書き」のリンク */
const linkToDraft = (id: string) => (text: ReactNode) => (
  <Link href={`/notes/${id}/edit`} className={textLink}>
    {text}
  </Link>
);

/**
 * ほかの画面での更新との食い違い（409）。自動保存を止め、更新した人の種類と時刻、手元とサーバーの題・タグ・絵文字・AI 生成の印・本文の差を出して、
 * 「別の下書きに残す」（手元の内容で新しいノートを作る）、「最新の内容を読み込む」、「この画面の内容で上書きする」を選ばせる。
 * 別の下書きに残せたら、そのノートへのリンクを出し、最新の内容を読み込んで続けられる。kept は、いまの手元の内容が残っているか
 * （残したあとに書き足していれば、書き足した分は残っていないと出し、もう一度残せる）
 */
function ConflictPanel({
  conflict,
  draft,
  kept,
  onFork,
  onLoadLatest,
  onOverwrite,
}: {
  conflict: Extract<AutosaveState['status'], { kind: 'conflict' }>;
  draft: Draft;
  kept: boolean;
  onFork: () => void;
  /** 最新の内容を読み直して画面に入れる。読めなければ、画面に出すわけを返す */
  onLoadLatest: () => Promise<string | null>;
  onOverwrite: () => void;
}) {
  const t = useTranslations('Editor');
  const { formatDateTime, displayTitle, joinTags, aiGeneratedText } = useNoteWords();
  const { current, fork } = conflict;
  const diff = draftDiff(draft, current);
  const [loading, setLoading] = useState(false);
  const [loadFailure, setLoadFailure] = useState<string | null>(null);
  const busy = fork?.kind === 'sending' || loading;
  async function loadLatest() {
    setLoading(true);
    setLoadFailure(await onLoadLatest());
    setLoading(false);
  }
  return (
    <div role="alert" className={alert}>
      <p className="mt-0 mb-2">
        {t('conflict', {
          date: formatDateTime(current.updatedAt),
          agent: current.lastEditedByType === 'agent' ? 'yes' : 'no',
        })}
      </p>
      <ul className="mt-0 mb-2">
        {diff.title && (
          <li>
            {t('diff.title', {
              local: displayTitle(diff.title.local),
              latest: displayTitle(diff.title.latest),
            })}
          </li>
        )}
        {diff.tags && (
          <li>
            {t('diff.tags', {
              local: joinTags(diff.tags.local) || t('none'),
              latest: joinTags(diff.tags.latest) || t('none'),
            })}
          </li>
        )}
        {diff.emoji && (
          <li>
            {t('diff.emoji', {
              local: diff.emoji.local ?? t('none'),
              latest: diff.emoji.latest ?? t('none'),
            })}
          </li>
        )}
        {diff.aiGenerated && (
          <li>
            {t('diff.aiGenerated', {
              local: aiGeneratedText(diff.aiGenerated.local),
              latest: aiGeneratedText(diff.aiGenerated.latest),
            })}
          </li>
        )}
        {diff.body && (
          <li>
            {t('diff.body', { line: diff.body.line })}
            <div className="grid gap-2 sm:grid-cols-2">
              <section aria-label={t('diff.yourLines')} className="min-w-0">
                <p className="m-0 font-semibold">{t('diff.yours')}</p>
                <pre className="m-0 whitespace-pre-wrap wrap-anywhere">
                  {diff.body.local.join('\n') || t('empty')}
                </pre>
              </section>
              <section aria-label={t('diff.latestLines')} className="min-w-0">
                <p className="m-0 font-semibold">{t('diff.latest')}</p>
                <pre className="m-0 whitespace-pre-wrap wrap-anywhere">
                  {diff.body.latest.join('\n') || t('empty')}
                </pre>
              </section>
            </div>
          </li>
        )}
      </ul>
      <details className="mb-2">
        <summary>{t('latestContent', { title: displayTitle(current.title) })}</summary>
        <pre className="whitespace-pre-wrap wrap-anywhere">{current.markdown}</pre>
      </details>
      {fork?.kind === 'sending' && <p className="mt-0 mb-2">{t('forking')}</p>}
      {fork?.kind === 'failed' && (
        <p className="mt-0 mb-2 text-danger">
          <FailureMessage loginRequired={fork.loginRequired}>
            {t('forkFailed', { message: endSentence(fork.message) })}
          </FailureMessage>
        </p>
      )}
      {fork?.kind === 'changed' && (
        <p className="mt-0 mb-2 text-danger">
          {t.rich('forkChanged', { a: linkToDraft(fork.id) })}
        </p>
      )}
      {fork?.kind === 'done' && (
        <p className="mt-0 mb-2">
          {t.rich(kept ? 'forked' : 'forkedEarlier', { a: linkToDraft(fork.id) })}
        </p>
      )}
      {loadFailure !== null && (
        <p className="mt-0 mb-2 text-danger">
          <FailureMessage>{loadFailure}</FailureMessage>
        </p>
      )}
      <div className={actions}>
        {!kept && (
          <Button disabled={busy} onClick={onFork}>
            <FilePlusIcon />
            {t('fork')}
          </Button>
        )}
        <Button disabled={busy} onClick={loadLatest}>
          {t('loadLatest')}
        </Button>
        <Button disabled={busy} onClick={onOverwrite}>
          {t('overwrite')}
        </Button>
        <CopyDraft draft={draft} />
      </div>
    </div>
  );
}

interface EditorProps {
  note: NoteDraft | null;
  title?: string;
  /** 今日のメモを開いた日。別の下書きへの退避には引き継がない */
  dailyDate?: string;
  /** 新しいノートに初めから付けておくタグ */
  tag?: string;
  /** 開いたときのエディタの表示方式（lib/editor-mode.ts） */
  editorMode: EditorMode;
  /** 画像でないファイルの上限（MiB。全体設定） */
  fileMaxMib: number;
  /** 書いている人のユーザー ID。編集位置を人ごとに残す（./edit-position.ts） */
  userId: string;
  /** 自分のノートの一覧の隣に置いているか。保存や公開のたびに一覧を読み直し、狭いのでプレビューは横に並べない */
  besideList?: boolean;
}

/**
 * 書く画面。題・タグ・絵文字・AI 生成の印・本文を入力が止まって 1.5 秒で下書きに保存し、公開の確認（「公開設定へ」「変更を確認」）の確定でほかの人に見せる。状態遷移は lib/autosave.ts にあり、
 * ここはタイマー・API の呼び出し・ページを離れるときの保存をつなぐだけ。
 * 新しいノート（note が null）は最初の入力で作り、URL を書く画面のものに置き換える。title は新しいノートの題の初期値。
 *
 * cacheComponents では、移る前のページを状態ごと残しておく（Activity）。そのままだと「新しいノートを書く」で
 * 前に作ったノートの続きを書いてしまうので、新しく開くたび（push・replace）に作り直し、戻る・進むでは残した状態を使う。
 * 新しいノートの画面は、作ったノートの URL に置き換えたあとも Next.js には同じ画面なので、ヘッダーの「書く」や検索の「『…』を書く」を押した回数でも作り直す（newNoteMove）。
 * 押した直後は前の画面の題のまま作り直すので、移った先の題（?title=）が届いたら、もう一度作り直す。
 * ほかのタブで別の人がログインして、この画面を描き直したときも作り直し、前の人の原稿を見せない。
 * 「戻る」で来たときに、ほかの画面で書いて残した原稿があれば、作り直してその続きを出す。同じ URL へ移っても Next.js は作り直さないので、数で作り直す。
 * 作り直しても、保存できていない入力が残っているノートは、その続きから書く（lib/editor-session.ts の sessionToContinue）
 */
export function NoteEditor(props: EditorProps) {
  const { bfcacheId } = useRouter();
  const opens = useNewNoteOpens();
  const [reopened, reopen] = useReducer((count: number) => count + 1, 0);
  return (
    <Editor
      key={[
        props.userId,
        bfcacheId,
        reopened,
        ...(props.note === null ? [opens, props.title, props.tag, props.dailyDate] : []),
      ].join(':')}
      onReopen={reopen}
      {...props}
    />
  );
}

function DailyChoice({
  opened,
  state,
  editing,
  attachments,
}: {
  opened: string;
  state: AutosaveState;
  editing: boolean;
  attachments: WaitingAttachments;
}) {
  const today = useTodayDate();
  const { zone } = useNoteWords();
  const [continued, setContinued] = useState('');
  const t = useTranslations('Editor');
  if (!askDailyDate(opened, today, continued, state, editing, attachments)) return null;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) setContinued(today);
      }}
    >
      <DialogContent>
        <DialogTitle>{t('dailyChoice')}</DialogTitle>
        <Button onClick={() => setContinued(today)}>{t('dailyContinue', { date: opened })}</Button>
        <TodayNoteLink>{t('dailyOpen', { zone })}</TodayNoteLink>
      </DialogContent>
    </Dialog>
  );
}

function Editor({
  note,
  title,
  dailyDate,
  tag,
  editorMode,
  fileMaxMib,
  userId,
  besideList = false,
  onReopen,
}: EditorProps & {
  /** 同じノートの、残した原稿の続きから開き直す */
  onReopen: () => void;
}) {
  const t = useTranslations('Editor');
  const errorText = useApiErrorText();
  const [session] = useState((): EditorSession => {
    // 移った先で保存が済み一覧を読み直すと、隠れていた書く画面が作り直され、作った原稿は未保存のものにも残らない
    if (
      note === null &&
      typeof window !== 'undefined' &&
      window.location.pathname === '/notes/new'
    ) {
      const previous = newNoteAtEntry(userId, window.history.state);
      if (previous !== null) return previous;
    }
    // 題やタグを決めて開いた新しいノートは、前に作れなかった原稿の続きにしない
    const left = title || tag !== undefined ? null : sessionToContinue(note, userId);
    if (left !== null) return left;
    return editorSession(
      // 新しいノートは、作成に付ける Idempotency-Key をこの原稿に 1 回だけ発行する
      note === null
        ? newAutosave(crypto.randomUUID(), title, tag === undefined ? [] : [tag])
        : openedAutosave(note, userId),
      (request, keepalive) => send(request, keepalive, userId, t, errorText, dailyDate),
      userId,
    );
  });
  const state = useSyncExternalStore(
    session.subscribe,
    () => session.state,
    () => session.state,
  );
  // 本文に入るのを待っている添付の数（送っている最中のものと、送れずに再試行か取り消しを待つもの）
  const attachments = useSyncExternalStore(
    session.subscribe,
    () => session.attachments,
    () => session.attachments,
  );
  const { fire } = session;
  const editor = useRef<MarkdownEditorHandle>(null);
  const noteBody = useRef<NoteBodyHandle>(null);
  const showFailedUpload = () => {
    // 隠れている行には移れないので、先にエディターを出す
    flushSync(() => noteBody.current?.showEditor());
    editor.current?.showFailedUpload();
  };
  const describe = (image: UndescribedImage) => {
    flushSync(() => noteBody.current?.showEditor());
    return editor.current?.selectDescription(image) ?? null;
  };
  const screen = useRef<HTMLDivElement>(null);
  const editorArea = useRef<HTMLDivElement>(null);
  const staleTask = useEditPosition(userId, state, editorArea);
  useTurns(session, state);
  const find = useFindReplace(editorArea);
  const uploading = attachments.uploading;
  const tp = useTranslations('Publish');
  const tb = useTranslations('BodyEditor');
  const errorMessage = useApiErrorMessage();
  const words = useNoteWords();
  const { formatDateTime } = words;
  const bodyWords = useBodyWords();
  const preview = useCallback(
    (markdown: string) =>
      renderPreview(markdown, bodyWords, tb, errorMessage, {
        sourceId: session.state.note.id ?? undefined,
      }),
    [bodyWords, tb, errorMessage, session],
  );
  const edit = useCallback(
    (change: Partial<Draft>) => {
      // ほかの人が編集し始めたときに開いていた絵文字の一覧や、打ちかけのタグの変更は受け取らない。本文は、送っていた添付だけが入る（readOnlyGuard）
      if (session.state.status.kind === 'beingEdited' && change.markdown === undefined) return;
      fire({ type: 'edited', draft: { ...session.state.draft, ...change } });
    },
    [fire, session],
  );
  async function loadLatest(): Promise<string | null> {
    const before = createdNote(session.state);
    if (before === null) return null;
    const since = session.state.draft;
    const { error, data } = await safe(browserApi.notes.getDraft({ id: before.id }));
    if (error !== null) return errorMessage(error, t('loadLatestFailed'));
    // 本文を読み直している間にも、公開範囲と共同編集者は変更できる
    const now = createdNote(session.state);
    const current = withLaterPeople(data, now === null ? undefined : laterPeople(before, now));
    fire({ type: 'loadLatest', since, current });
    // 選んでいる間にほかの人が編集し始めていれば、書かせずに待つ
    fire(lookedEvent(session.state.note, current, userId));
    return null;
  }
  const editMarkdown = useCallback((markdown: string) => edit({ markdown }), [edit]);
  /** 題がまだなければ、本文に入れた HTML の題をノートの題にする（HTML を落とすだけで公開できるように） */
  const titleFromHtml = (htmlTitle: string) => {
    const title = noteTitleFromHtml(session.state.draft.title, htmlTitle);
    if (title !== null) edit({ title });
  };

  // 新しいノートは、PC で開いたらすぐ本文を打てるよう本文にカーソルを置く。題とタグは後から付けられる。
  // 戻る・進むで来たとき（隠して残した画面がまた出たときも）とスマートフォンでは置かない（lib/new-note-focus.ts）。
  // サーバーの HTML が出てからここが動くまでに題やタグの欄を選んでいたら、打っている文字が本文に入らないよう動かさない
  useEffect(() => {
    if (note !== null || screen.current?.contains(document.activeElement)) return;
    if (focusesBodyOnOpen(arrival.current(), window.matchMedia('(pointer: fine)').matches)) {
      editor.current?.focus();
    }
  }, [note]);

  // 題と本文には変換中の読みも入る。変換が長引いても、その読みを下書きに送らない。
  const [composing, setComposing] = useState(false);
  // タグ欄からフォーカスを移すと打ちかけのタグを確定するため、確定する入力が残る間は日付を尋ねない。
  const [pendingTag, setPendingTag] = useState(false);
  const composition = {
    onCompositionStartCapture: ({ target, currentTarget }: CompositionEvent<HTMLElement>) => {
      const inTitle = target === currentTarget;
      const inBody = target instanceof Element && target.closest('[contenteditable="true"]');
      if (inTitle || inBody) setComposing(true);
    },
    onCompositionEndCapture: () => setComposing(false),
    onBlurCapture: () => setComposing(false),
  };

  // スマートフォンではアプリを切り替えると pagehide なしでタブが閉じられることがある。
  // 非表示になる前に変換が終わることもあるので、変換中かどうかによらず未保存の原稿を送る。
  useEffect(() => {
    const saveWhenHidden = () => {
      if (document.visibilityState === 'hidden') fire({ type: 'hidden' }, true);
    };
    document.addEventListener('visibilitychange', saveWhenHidden);
    return () => document.removeEventListener('visibilitychange', saveWhenHidden);
  }, [fire]);

  // 保存していない入力ができた時刻。保存を送るか、保存していない入力がなくなったら忘れる
  const unsavedSince = useRef<number | null>(null);
  useEffect(() => {
    if (!waitingToSave(state)) {
      unsavedSince.current = null;
      return;
    }
    unsavedSince.current ??= performance.now();
    if (composing) return;
    const delay = autosaveDelay(performance.now() - unsavedSince.current);
    const timer = setTimeout(() => fire({ type: 'save' }), delay);
    return () => clearTimeout(timer);
  }, [state, fire, composing]);

  // 自動で保存していても押す人が多いので、すぐ保存する。ブラウザーの「ページを保存」は開かせない
  useShortcut('mod+s', () => fire({ type: 'saveNow' }), {
    allowInInput: true,
    description: t('saveNow'),
  });

  const publishButton = useRef<HTMLButtonElement>(null);
  const [confirming, setConfirming] = useState(false);

  // 離れたら残りの入力をすぐ保存し、保存できるまで見張りを続ける（lib/editor-session.ts）
  useEffect(() => session.show(), [session]);

  const label = shownStatus(state, attachments);
  // 狭いときは、書くたびに入れ替わるものをアイコンだけにする。行が 1 段に収まり、幅も変わらないので、保存のたびに行が折り返すこともない
  const BriefIcon = label === null ? undefined : briefIcons[label];
  const publication = publicationLabel(state);
  // 公開を送っている間は、一緒に反映する公開範囲で書く
  const closed =
    state.status.kind === 'publishing'
      ? publicationStatus(state.status.target, state.status.audience)
      : { closed: publicationAudience(state.target).closed };
  const created = createdNote(state);
  // 確定済みの版も、タスクを下書きで完了しただけでは読む画面に反映されない。
  const task = useTaskAction(
    session.body,
    created?.publishedRevision == null ? null : closed.closed,
  );
  const readPath = created && `/notes/${created.id}`;

  // 作ったノートは、書く画面の URL を /notes/<id>/edit にする（描画し直さずに URL だけ変えるので、入力はそのまま続けられる）。
  // 画面の中でほかのページへ移ったあとに作成が返ったら、戻ってきたとき（この画面がまた出たとき）に変える
  const createdId = created?.id;
  useEffect(() => {
    if (createdId === undefined) return;
    const path = editPathOnceCreated(session.state, window.location.pathname);
    if (path !== null) renameHere(path);
  }, [createdId, session]);
  // 印が消えたことは知らされないので、依存を渡さず、描くたびに確かめる。消えたあとに描き直されなくても、書けば描き直すので、残すもののある原稿には付く
  useEffect(() => markNewNote(session));
  // 同じ画面で次のノートを書いたあとに、戻る・進むで前のノートの URL に来たら、いまの原稿を出さずにそのノートの書く画面を開き直す（editsOtherNote）。
  // URL が変わったときだけ確かめる。「書く」で作り直した原稿は、/notes/new へ移る前の URL で開くため
  const pathname = usePathname();
  const router = useRouter();
  const seenPath = useRef(pathname);
  useEffect(() => {
    if (pathname === seenPath.current) return;
    seenPath.current = pathname;
    if (note === null && editsOtherNote(session.state, pathname)) router.replace(pathname);
  }, [note, pathname, router, session]);
  // 一覧の題・書き出し・並び・印は、確定した下書きと公開の状態から描くので、どちらかが変わったら読み直す
  const written = created && listedAs(created);
  const listed = useRef(written);
  const waiting = state.status.kind === 'beingEdited';
  useEffect(() => {
    // ほかの人の編集を待っている間は、書かれるたびに一覧まで読み直さず、待ち終わったときに読み直す
    if (!besideList || waiting || written === listed.current) return;
    listed.current = written;
    router.refresh();
  }, [besideList, waiting, written, router]);
  // この画面は、ほかの画面へ移っても状態ごと残り、戻る・進むでまた出る（Activity が effect をやり直す）。隠れていた間に「広げる」などの
  // ほかの画面で書いていれば、古い下書きから続けて食い違いにしないよう、いまの下書きを読んで合わせる
  // 履歴の印から開き直した原稿も、ほかの画面での変更に合わせる
  const shown = useRef(note === null && session.state.note.id !== null);
  // 一覧の隣では保存のたびに読み直して note が別の値になるので、下の effect は note そのものに頼らせない
  const isNew = note === null;
  /** 残した原稿の続きから開き直した（sessionToContinue）が、このページが読んだ下書きのほうが新しければ、それに合わせる */
  const catchUp = useEffectEvent(() => {
    const since = session.state.note;
    if (note !== null && since.id !== null && note.version > since.version) {
      fire(lookedEvent(since, note, userId));
    }
  });
  useEffect(() => {
    if (!shown.current) {
      shown.current = true;
      catchUp();
      return;
    }
    const since = session.state.note;
    const { id } = since;
    if (id === null) return;
    // 隠れていた間に、開き直した書く画面で書いて保存できていない入力があれば、開き直してそこから続ける
    const left = sessionToContinue({ id, version: since.version }, userId);
    // 新しいノートの画面で作ったノートをゴミ箱へ移していたら、そのノートの書く画面として開き直す（既存のノートは RereadIfTrashed が読み直す）
    const trashed = isNew && wasTrashed(id);
    const continues = left !== null && left !== session;
    if (trashed || (isNew && continues)) {
      router.replace(window.location.pathname + window.location.search);
      return;
    }
    if (continues) {
      onReopen();
      return;
    }
    readAfterSentSaves(id, () => browserApi.notes.getDraft({ id })).then(
      (current) => fire(lookedEvent(since, current, userId)),
      // 読めなければ（通信が切れているなど）そのまま続ける。食い違っていれば、次の保存で確かめられる
      () => {},
    );
  }, [fire, isNew, onReopen, router, session, userId]);
  useWriteAtEnd(state.note.id, editorArea);
  // ゴミ箱へ移しているあいだは、題・タグ・絵文字・AI 生成の印・本文を変えさせない。移したノートには保存できず、打った分が知らせなしに消えるため
  const [trashing, setTrashing] = useState(false);
  // ほかの人が編集している間も書かせない。保存を断られ、打った分が残せないため
  const locked = trashing || waiting;
  const review = useNoteReview({ session, state, writer: userId, disabled: locked });
  const coEditing = created !== null && isCoEditor(created, userId);
  const shared = coEditing ? null : sharedDraftText(created?.coEditors, words);
  // 本文の入力のたびに公開先の一覧を比較し直さない
  const sharing = useMemo(() => {
    if (!created || coEditing) return null;
    const { id, visibility, publishedRevision, readers, coEditors } = created;
    return (
      <VisibilityControl
        id={id}
        publishedRevision={publishedRevision}
        initial={{ visibility, readers, coEditors }}
        onCoEditorsChange={({ visibility, readers, coEditors, trashScope }) =>
          fire({ type: 'coEditorsChanged', trashScope, visibility, readers, coEditors })
        }
        onAudienceChange={(current) =>
          fire({
            type: 'audienceChanged',
            trashScope: current.trashScope,
            version: current.version,
            current: targetOf(current),
          })
        }
      />
    );
  }, [created, coEditing, fire]);
  // 引き継いだら、押したボタンが消えるので、本文から続けて書けるようにする
  const takingOver = state.status.kind === 'beingEdited' && state.status.takingOver;
  const mayFocus = useRef<(() => boolean) | null>(null);
  useEffect(() => {
    if (takingOver) {
      mayFocus.current = focusStays();
      return;
    }
    if (!locked && mayFocus.current?.()) editor.current?.focus();
    mayFocus.current = null;
  }, [takingOver, locked]);

  // 再試行や通信の復帰で閉じる操作を通らずにダイアログが外れるので、開いていたときだけ入力行に戻す。
  const recoveryOpen = useRef(false);
  useEffect(() => {
    if (state.status.kind === 'error' || !recoveryOpen.current) return;
    recoveryOpen.current = false;
    editor.current?.focus();
  }, [state.status.kind]);
  const failure = state.status.kind === 'error' && (
    <>
      <p className="mt-0 mb-2 text-danger">
        <FailureMessage loginRequired={state.status.loginRequired}>
          {t('saveFailed', {
            message: endSentence(state.status.message),
            lastSavedAt:
              state.lastSavedAt === null
                ? t('neverSaved')
                : t('lastSavedAt', { at: formatDateTime(state.lastSavedAt) }),
            inDoubt: state.note.id === null && state.note.inDoubt !== null ? 'yes' : 'no',
          })}
        </FailureMessage>
      </p>
      <div className={actions}>
        <Button onClick={() => fire({ type: 'save' })}>{t('retry')}</Button>
        <CopyDraft draft={state.draft} />
      </div>
    </>
  );
  // 原稿を持つ session は残し、本人を確認するまで表示だけを切り替える
  const notice = useWriterNotice(userId);
  if (notice) return notice;
  return (
    // 列の幅は面の幅に合わせる（既定の auto のままだと、エディターの中身の幅まで広がって狭い画面ではみ出す）
    <div ref={screen} className="grid grid-cols-[minmax(0,1fr)] gap-3">
      {dailyDate && (
        <DailyChoice
          opened={dailyDate}
          state={state}
          editing={composing || pendingTag}
          attachments={attachments}
        />
      )}
      <div className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-muted">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          {publication && (
            <p className={`${badge} m-0`}>{t(`publication.${publication}`, closed)}</p>
          )}
          {created && <AgentEditedMark {...created} />}
          <PublishedVersion state={state} coEditing={coEditing} />
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 empty:hidden sm:ms-auto">
          {sharing}
          {readPath && (
            <Link href={`${readPath}/revisions`} className={actionLink}>
              <HistoryIcon />
              {t('history')}
            </Link>
          )}
          {/* 一覧の隣では狭くて並べられないプレビューを、書く画面だけに広げれば横に並べられる */}
          {readPath && besideList && (
            <SettledLink
              href={`${readPath}/edit`}
              refusal="widen"
              className={`${actionLink} max-lg:hidden`}
            >
              <MaximizeIcon />
              {t('widen')}
            </SettledLink>
          )}
        </div>
      </div>
      {shared && (
        <div
          role="note"
          className="wrap-anywhere flex flex-wrap items-center gap-x-3 gap-y-1 rounded-card bg-accent-soft px-3 py-2 text-meta"
        >
          <strong>{shared}</strong>
          <NewNoteLink className={`${actionLink} ${textLink}`}>
            {words.t('personalDraft')}
          </NewNoteLink>
        </div>
      )}
      {created !== null && hasSecretWarning(created.secrets) && (
        <div role="note" className={alert}>
          <SecretWarning secrets={created.secrets} />
          <p className="m-0">
            {t('secretsGuide', { shared: hasCoEditors(created) ? 'yes' : 'no' })}
          </p>
        </div>
      )}
      {state.publishTrouble !== null && (
        <div role="alert" className={alert}>
          <p className="m-0">
            <FailureMessage>
              {publishTroubleText(
                state.publishTrouble,
                publishPlan(state.target, tp),
                tp,
                state.target,
              )}
            </FailureMessage>
          </p>
          {state.publishTrouble.kind === 'unknown' && !state.publishTrouble.checking && (
            <div className={`${actions} mt-2`}>
              <Button onClick={() => fire({ type: 'checkPublication' })}>
                {tp('check', publicationStatus(state.target, state.publishTrouble.audience))}
              </Button>
            </div>
          )}
        </div>
      )}
      {state.targetChanged !== null && !confirming && (
        <p role="alert" className="m-0 text-meta text-danger">
          {tp('targetChanged', { open: publishPlan(state.target, tp).open })}
        </p>
      )}
      {failure && (
        <div role="alert" className={alert}>
          {failure}
        </div>
      )}
      {state.status.kind === 'conflict' && (
        <ConflictPanel
          conflict={state.status}
          draft={state.draft}
          kept={forkKeepsDraft(state)}
          onFork={() => fire({ type: 'fork', key: crypto.randomUUID() })}
          onLoadLatest={loadLatest}
          onOverwrite={() => fire({ type: 'overwrite' })}
        />
      )}
      {state.status.kind === 'beingEdited' && (
        <BeingEditedPanel
          state={state}
          status={state.status}
          onTakeOver={(generation) => fire({ type: 'takeOver', generation })}
        />
      )}
      {/* 絵文字は題の左に置く。狭い画面でも題の欄が潰れないよう、絵文字のボタンは縮めない。題が折り返しても 1 行目の横に置く */}
      <div className="flex items-start gap-2">
        <div className="mt-2">
          <EmojiPicker
            emoji={state.draft.emoji}
            disabled={locked}
            onChange={(emoji) => edit({ emoji })}
          />
        </div>
        <TitleInput
          {...composition}
          aria-label={t('title')}
          placeholder={t('untitled')}
          maxLength={NOTE_TITLE_MAX_LENGTH}
          readOnly={locked}
          value={state.draft.title}
          onValueChange={(title) => edit({ title })}
          onEnter={() => editor.current?.focus()}
        />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <TagInput
          onPendingChange={setPendingTag}
          tags={state.draft.tags}
          disabled={locked}
          onChange={(tags) => edit({ tags })}
        />
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-meta">
          {review.control}
          <NoteSuggestions
            state={state}
            writer={userId}
            disabled={locked}
            uploading={uploading > 0}
            arrived={review.arrived}
            fire={fire}
            finalFocus={() => session.body.view?.contentDOM}
          />
          <NoteRelations
            state={state}
            disabled={locked}
            fire={fire}
            selectedText={() => {
              const state = session.body.view?.state;
              return state?.sliceDoc(state.selection.main.from, state.selection.main.to) ?? '';
            }}
          />
          {/* 自己申告なので、オンにしなくても保存も公開もできる。目安は、読みたい人が「?」で読む */}
          <div className="flex items-center gap-1">
            <LabeledSwitch
              checked={state.draft.aiGenerated}
              disabled={locked}
              onCheckedChange={(aiGenerated) => edit({ aiGenerated })}
            >
              {t('aiGenerated')}
            </LabeledSwitch>
            <HelpTip label={t('aiGeneratedHelp')}>{t('aiGeneratedHint')}</HelpTip>
          </div>
        </div>
      </div>
      <NoteBody
        ref={noteBody}
        sourceId={note?.id}
        userId={userId}
        markdown={state.draft.markdown}
        editorArea={editorArea}
        uploading={uploading}
        sideBySide={!besideList}
        publish={
          <PublishControl
            openButton={publishButton}
            onOpenChange={setConfirming}
            state={state}
            attachments={attachments}
            onShowFailed={showFailedUpload}
            onDescribe={describe}
            fire={fire}
            renderPreview={preview}
            coEditing={coEditing}
          />
        }
        editorTools={
          <>
            {find.button}
            {staleTask && (
              <p role="alert" className="m-0 text-meta">
                {t('staleTask')}{' '}
                <SettledLink
                  className={textLink}
                  href="/me/notes/tasks"
                  prefetch={false}
                  refusal="tasks"
                >
                  {t('refreshTasks')}
                </SettledLink>
              </p>
            )}
            {created && created.publishedRevision !== null && !coEditing && !locked && (
              <AppendComment
                key={created.id}
                noteId={created.id}
                writer={userId}
                body={session.body}
              />
            )}
          </>
        }
        status={
          failure ? (
            <Dialog
              onOpenChange={(open) => {
                recoveryOpen.current = open;
              }}
            >
              <div role="status">
                <DialogTrigger tone="danger" size="small">
                  {t('status.failed')}
                </DialogTrigger>
              </div>
              <DialogContent finalFocus={() => session.body.view?.contentDOM}>
                <DialogTitle>{t('status.failed')}</DialogTitle>
                <div className="overflow-y-auto overscroll-contain">{failure}</div>
                <DialogClose>{t('backToDraft')}</DialogClose>
              </DialogContent>
            </Dialog>
          ) : (
            <p
              role="status"
              className={`m-0 text-meta ${label === 'stopped' || label === 'attachmentFailed' ? 'font-semibold text-danger' : 'text-muted'}`}
            >
              {BriefIcon && <BriefIcon className="hidden @max-2xl:block" />}
              {label && (
                <span className={BriefIcon && '@max-2xl:sr-only'}>
                  {t(`status.${label}`, closed)}
                </span>
              )}
            </p>
          )
        }
      >
        <div ref={editorArea} className="contents" {...composition}>
          <MarkdownEditor
            ref={editor}
            writer={userId}
            fileMaxMib={fileMaxMib}
            initialDoc={state.draft.markdown}
            body={session.body}
            mode={editorMode}
            readOnly={locked}
            editing={{ id: state.note.id }}
            onChange={editMarkdown}
            onUploadsChange={session.setAttachments}
            onHtmlTitle={titleFromHtml}
            sideAction={
              <>
                <EndButton body={session.body} />
                {task.button}
              </>
            }
            onSubmit={() => publishButton.current?.click()}
            onReview={review.reviewSelection}
            extension={[find.extension, task.extension]}
          />
          {find.panel}
        </div>
      </NoteBody>
      {created && !coEditing && (
        // 持ち主だけの操作。ゴミ箱へ移す前に、書いた内容の保存が済むのを待つ（TrashButton）
        <div className="flex flex-wrap items-center justify-end gap-2">
          {created.publishedRevision !== null && (
            <PublishedActions id={created.id} revision={created.publishedRevision} />
          )}
          <TrashButton
            publishing={publishOutcome(state).kind === 'sending'}
            savedNote={() => session.state.note}
            id={created.id}
            visibility={created.visibility}
            publishedRevision={created.publishedRevision}
            trashScope={created.trashScope}
            people={created}
            onMovingChange={setTrashing}
          />
        </div>
      )}
    </div>
  );
}
