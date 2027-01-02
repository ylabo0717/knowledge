'use client';

import { EditorView } from '@codemirror/view';
import { visibility as noteVisibility } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import {
  type ReactNode,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { BookOpenIcon, GlobeIcon, LockIcon, PenIcon, PeopleIcon } from '../../components/ui/icons';
import { RadioCard, RadioGroup } from '../../components/ui/radio';
import { SecondPressGuard } from '../../components/ui/second-press-guard';
import { useShortcut, useShortcutHint } from '../../components/ui/shortcuts';
import { LabeledSwitch } from '../../components/ui/switch';
import { Tooltip } from '../../components/ui/tooltip';
import type { Words } from '../../i18n/words';
import { browserApi, type DraftRelation } from '../../lib/api';
import {
  type Audience,
  applyAudience,
  lostPeople,
  peopleKey,
  settledAudience,
  unreadableMentions,
  withPeople,
} from '../../lib/audience';
import {
  type AutosaveEvent,
  type AutosaveState,
  audienceLabel,
  canOpenPublish,
  canPublish,
  confirms,
  contentOf,
  createdNote,
  type Draft,
  type Publication,
  type PublishTarget,
  type PublishTrouble,
  publishWaitReason,
  sameRelationIds,
  sameTarget,
  secretsToConfirm,
  targetLabel,
  type WaitingAttachments,
} from '../../lib/autosave';
import { bodyLang } from '../../lib/body-words';
import { endSentence } from '../../lib/end-sentence';
import { noteTitleFromHtml } from '../../lib/file-paste';
import type { Rendered } from '../../lib/preview-updates';
import {
  type AttachmentRef,
  anchorsIn,
  type ClosedLink,
  closedLinks,
  type PublishOutcome,
  type PublishPlan,
  publishChanges,
  publishOutcome,
  publishPlan,
  reviewReady,
  shareUrl,
} from '../../lib/publish-confirm';
import { publicationAudience, publicationStatus } from '../../lib/restricted-audience';
import { losesTag } from '../../lib/revision-diff';
import { type UndescribedImage, undescribedImages } from '../../lib/undescribed-images';
import { type Check, useCheck } from '../../lib/use-check';
import { useNoteWords } from '../../lib/use-note-words';
import { BodyHtml } from '../body-html';
import { CopyLink } from '../copy-link';
import { FailureMessage } from '../failure-message';
import { actions, aiBadge, alert, hint, linkButton, plainChip, tagList, textLink } from '../styles';
import { PublishCheckUsage } from '../usage-recorders';
import { type CommentsSetting, CommentsSwitch, useCommentsSetting } from './comments-setting';
import { DraftRelations, isUnseen } from './draft-relations';
import { LostPeople } from './lost-people';
import { PeoplePicker } from './people-picker';
import type { Shown } from './render-preview';
import { RestrictedAudience } from './restricted-audience';
import { SecretWarning } from './secret-warning';
import { UnreadableMentions } from './unreadable-mentions';

/** 公開中の版を読む（GET /notes/{id}?format=markdown）。まだ公開していなければ（404）null、読めなければ failed */
export async function readPublication(
  id: string,
  keepalive = false,
): Promise<Publication | null | 'failed'> {
  const result = await safe(
    browserApi.notes.get({ id, format: 'markdown' }, { context: { keepalive } }),
  );
  if (result.error === null) {
    const { visibility, revision, status, markdown = '' } = result.data;
    return {
      visibility,
      revision,
      outdated: status === 'outdated',
      ...(result.data.successor && { successorId: result.data.successor.id }),
      content: contentOf({ ...result.data, markdown }),
    };
  }
  if (isDefinedError(result.error) && result.error.code === 'NOT_FOUND') return null;
  return 'failed';
}

/** 公開がうまくいかなかったときの文。下書きは保存してあることと、公開は送り直していないことを伝える。open は確認を開くボタンの名前（publishPlan） */
export function publishTroubleText(
  trouble: PublishTrouble,
  { open, closed }: Pick<PublishPlan, 'open' | 'closed'>,
  t: Words<'Publish'>,
  target: PublishTarget,
): string {
  switch (trouble.kind) {
    case 'failed':
      return t('trouble.failed', { message: endSentence(trouble.message) });
    case 'unknown':
      // 公開と一緒に変えようとした公開範囲で書く。確定できていれば、画面が持つ公開先はまだ変わる前のもの
      return t(
        trouble.checking ? 'trouble.checking' : 'trouble.unknown',
        publicationStatus(target, trouble.audience),
      );
    case 'notPublished':
      return t('trouble.notPublished', { open, closed });
  }
}

/** 公開の確認に出す、見た目（POST /preview で公開するときと同じに変換したもの。書く画面のプレビューと同じ変換を使う） */
type Preview = Pick<Shown, 'html' | 'converted' | 'mentions'>;
export type PreviewResult = Rendered<Preview>;

/** 改訂の確認で比べる、読者がいま見ている公開中の版 */
type Base =
  | { kind: 'loading' }
  | { kind: 'loaded'; publication: Publication }
  | { kind: 'failed'; message: string; retry: () => void };

/**
 * 開いている公開の確認。draft は開いたとき（か「いまの内容で確かめ直す」を押したとき）の題・タグ・絵文字・AI 生成の印・本文で、確かめる内容として固定する。見出しを題に選んだときだけ題を差し替える。
 * choice は、初めての公開で選んだ公開範囲と読める人（to）と、選んだときに見ていた公開先（from）。確定するまでは画面の中だけの選択で、
 * 確認を閉じると捨てる。ほかの画面で公開先が変わり、確かめ直したら、前の公開先を見て選んだものは使わない。
 * submitted は確定を押したときの、反映する公開先（反映できたときの文をそのときの状態で決める）
 */
interface Session {
  draft: Draft;
  choice: { from: PublishTarget; to: Audience } | null;
  submitted: PublishTarget | null;
}

/** フォーカスを移すだけのキー。これだけを押した欄は、書いていた欄とみなさない */
const MOVING_KEYS = new Set(['Tab', 'Escape', 'Shift', 'Control', 'Alt', 'Meta']);

/**
 * 書く画面で最後に書いていた欄（題・タグ・本文）。確認を閉じたら、そこへフォーカスを戻す（本文はカーソルの位置もそのまま）。
 * Tab で通り過ぎただけの欄ではなく、押して選んだか、キーを打った欄を覚える（キーボードで確認を開くボタンへ
 * 戻る途中の題やタグの欄へ戻さないため）
 */
function useLastEditing() {
  const last = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const remember = (event: Event) => {
      if (event instanceof KeyboardEvent && MOVING_KEYS.has(event.key)) return;
      if (!(event.target instanceof Element)) return;
      const field = event.target.closest<HTMLElement>('input, textarea, [contenteditable="true"]');
      if (field === null || field.closest('main') === null) return;
      if (
        field.closest('[data-people-picker], dialog, [role="dialog"], [role="alertdialog"]') !==
        null
      )
        return;
      last.current = field;
    };
    document.addEventListener('pointerdown', remember);
    document.addEventListener('keydown', remember);
    return () => {
      document.removeEventListener('pointerdown', remember);
      document.removeEventListener('keydown', remember);
    };
  }, []);
  return () => (last.current?.isConnected ? last.current : null);
}

/** 公開したノートの、いまの公開先と公開中のバージョン。まだ公開していなければ何も出さない */
export function PublishedVersion({
  state,
  coEditing,
}: {
  state: AutosaveState;
  coEditing: boolean;
}) {
  const t = useTranslations('Publish');
  const words = useNoteWords();
  const note = createdNote(state);
  const { publishedRevision } = state.target;
  if (note === null || publishedRevision === null) return null;
  return (
    <p className="m-0">
      {t.rich('current', {
        // 「自分が選んだ人」と書けるのは持ち主にだけ。共同編集者には、選ばれた人の名前を出す
        visibility: coEditing
          ? audienceLabel(state.target, t, words)
          : t(`audience.${state.target.visibility}`),
        publishedRevision,
        closed: publicationAudience(state.target).closed,
        a: (text) => (
          <Link href={`/notes/${note.id}/revisions/${publishedRevision}`} className={textLink}>
            {text}
          </Link>
        ),
      })}
    </p>
  );
}

const OPEN_SHORTCUT = 'mod+enter';

/**
 * 書く画面の公開の操作。ノートの状態ごとの表（lib/publish-confirm.ts の publishPlan）で、確認を開くボタンの名前（「公開設定へ」
 * 「変更を確認」）と確認の中身を決める。確認は開いたときの題・タグ・絵文字・AI 生成の印・本文を固定して見せ、確定ではそれと見せている公開先を送る
 * （確かめたあとに内容か公開先が変われば、状態遷移が古い確認を使わない）。確定のあとは、送っているあいだは待ち、
 * 反映できたら版と共有のリンクと「編集を続ける」を、止められたら確認に戻ってわけを出す。閉じると最後に入力していた欄へ戻る
 */
export function PublishControl({
  openButton,
  onOpenChange,
  state,
  attachments,
  onShowFailed,
  onDescribe,
  fire,
  renderPreview,
  coEditing,
}: {
  /** 確認を開くボタン。本文ではエディターが先にキーを受けるので、エディターから押すのに使う */
  openButton?: RefObject<HTMLButtonElement | null>;
  /** 確認が開いた・閉じた。開いている間は確認の中で知らせるので、裏の画面が同じ知らせを出さないために使う */
  onOpenChange?: (open: boolean) => void;
  state: AutosaveState;
  attachments: WaitingAttachments;
  /** 送れなかった添付の行へ移る */
  onShowFailed: () => void;
  /** 本文にある画像の説明を選んだ状態にし、そのエディターを返す */
  onDescribe: (image: UndescribedImage) => HTMLElement | null;
  fire: (event: AutosaveEvent) => void;
  renderPreview: (markdown: string) => Promise<PreviewResult>;
  /** 共同編集者として書いているか。公開先とコメントの受け付けは持ち主だけが変えられるので、選ばせない */
  coEditing: boolean;
}) {
  const t = useTranslations('Publish');
  const [session, setSession] = useState<Session | null>(null);
  const editingField = useLastEditing();
  // 画像の説明を書きに戻るとき、閉じたあとのフォーカスは、最後に書いていた欄（タイトルなど）でなく本文に置く
  const describing = useRef<HTMLElement | null>(null);
  const plan = publishPlan(state.target, t);
  // 送れなかった添付は直すまで残り、その行は画面の外にあることが多いので、わけと行き先を画面に出しておく
  const failed = attachments.failed > 0;
  const failedId = useId();
  const note = createdNote(state);
  // 確認を閉じても送っている途中の切り替えと選んだ値を失わないよう、確認の外で持つ
  const comments = useCommentsSetting(note);

  function openChange(open: boolean) {
    onOpenChange?.(open);
    if (!open) {
      setSession(null);
      return;
    }
    setSession({ draft: state.draft, choice: null, submitted: null });
    // まだ作り終えていない・入力が止まるのを待っている内容を、待たずに保存する（確定は作ってから。秘密情報を調べた結果も早く出る）
    fire({ type: 'save' });
  }

  const openable = canOpenPublish(state, attachments);
  const shortcut = useShortcutHint(OPEN_SHORTCUT);
  const ownButton = useRef<HTMLButtonElement>(null);
  const trigger = openButton ?? ownButton;
  // リンクの上では、新しいタブで開くブラウザーの操作を残す
  useShortcut(OPEN_SHORTCUT, () => trigger.current?.click(), {
    when: () => !document.activeElement?.closest('a[href]'),
  });

  /**
   * 閉じたときのフォーカスの戻り先（最後に書いていた欄。画像の説明を書きに戻るときは本文）。UI SDK は戻すときにスクロールしないので、カーソルを画面に出す。
   * 本文は画面より大きく、離れた所を見ながら「公開設定へ」を押したときなどは、欄にフォーカスが戻っても
   * カーソルの行が画面の外に残る。本文のカーソルは CodeMirror が持っているので、CodeMirror に出させる
   */
  function returnTo() {
    const field = describing.current ?? editingField();
    describing.current = null;
    if (field === null) return null;
    const view = EditorView.findFromDOM(field);
    if (view === null) {
      field.scrollIntoView({ block: 'nearest' });
    } else {
      view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head) });
    }
    return field;
  }

  return (
    <>
      <Dialog open={session !== null} onOpenChange={openChange}>
        {/* すぐに消えるわけは、出たり消えたりしてもボタンが動かないよう、行に並べずボタンの説明にする */}
        <Tooltip
          tip={publishWaitReason(state, attachments, t)}
          trigger={
            <DialogTrigger
              ref={trigger}
              tone="primary"
              size="small"
              disabled={!openable}
              // キーの書き方は機器で違い、サーバーでは分からない
              title={
                openable && shortcut.text !== ''
                  ? t('openHint', { label: plan.open, shortcut: shortcut.text })
                  : undefined
              }
              aria-keyshortcuts={shortcut.ariaKeyshortcuts}
              aria-describedby={failed ? failedId : undefined}
            >
              {plan.open}
            </DialogTrigger>
          }
        />
        {session !== null && (
          <DialogContent finalFocus={returnTo}>
            <PublishCheckUsage noteId={note?.id ?? null} />
            <PublishReview
              state={state}
              attachments={attachments}
              session={session}
              comments={comments}
              fire={fire}
              renderPreview={renderPreview}
              coEditing={coEditing}
              onResubmit={(submitted) => setSession({ ...session, submitted })}
              onChoose={(to) =>
                setSession({ ...session, choice: to && { from: state.target, to } })
              }
              onRefresh={(draft) => setSession({ ...session, draft, submitted: null })}
              onDescribe={(image) => {
                describing.current = onDescribe(image);
                openChange(false);
              }}
              onClose={() => openChange(false)}
            />
          </DialogContent>
        )}
      </Dialog>
      {failed && (
        <div className="flex basis-full flex-wrap items-center gap-x-3 gap-y-1 sm:justify-end">
          <p id={failedId} className="m-0 text-danger">
            {t('wait.failed')}
          </p>
          <Button size="small" onClick={onShowFailed}>
            {t('wait.showFailed')}
          </Button>
        </div>
      )}
    </>
  );
}

/** 確認の中身（題・中身・操作の 3 行）。確定のあとに反映できていれば、その結果を出す */
function PublishReview({
  state,
  attachments,
  session,
  comments,
  fire,
  renderPreview,
  coEditing,
  onChoose,
  onResubmit,
  onRefresh,
  onDescribe,
  onClose,
}: {
  state: AutosaveState;
  attachments: WaitingAttachments;
  session: Session;
  comments: CommentsSetting;
  fire: (event: AutosaveEvent) => void;
  renderPreview: (markdown: string) => Promise<PreviewResult>;
  coEditing: boolean;
  onChoose: (audience: Audience | null) => void;
  onResubmit: (target: PublishTarget) => void;
  onRefresh: (draft: Draft) => void;
  onDescribe: (image: UndescribedImage) => void;
  onClose: () => void;
}) {
  const t = useTranslations('Publish');
  const outcome = publishOutcome(state);
  const note = createdNote(state);
  if (session.submitted !== null && outcome.kind === 'done' && note !== null) {
    return (
      <Published
        plan={publishPlan(session.submitted, t)}
        id={note.id}
        revision={outcome.revision}
        leftover={outcome.leftover}
        onLeave={onClose}
      />
    );
  }
  return (
    <Confirming
      state={state}
      attachments={attachments}
      session={session}
      comments={comments}
      fire={fire}
      renderPreview={renderPreview}
      coEditing={coEditing}
      onChoose={onChoose}
      onSubmit={onResubmit}
      onRefresh={onRefresh}
      onDescribe={onDescribe}
      sending={session.submitted !== null ? outcome.kind : null}
    />
  );
}

function Confirming({
  state,
  attachments,
  session,
  comments,
  fire,
  renderPreview,
  coEditing,
  onChoose,
  onSubmit,
  onRefresh,
  onDescribe,
  sending,
}: {
  state: AutosaveState;
  attachments: WaitingAttachments;
  session: Session;
  comments: CommentsSetting;
  fire: (event: AutosaveEvent) => void;
  renderPreview: (markdown: string) => Promise<PreviewResult>;
  coEditing: boolean;
  onChoose: (audience: Audience | null) => void;
  onSubmit: (target: PublishTarget) => void;
  onRefresh: (draft: Draft) => void;
  onDescribe: (image: UndescribedImage) => void;
  /** 確定を押したあとの成り行き。押していなければ null */
  sending: PublishOutcome['kind'] | null;
}) {
  const t = useTranslations('Publish');
  const tMentions = useTranslations('PeoplePicker.mentions');
  const { target } = state;
  const { choice } = session;
  const note = createdNote(state);
  const chosen = choice?.to ?? target;
  // 選んだあとに、読み直しで公開先が新しくなった。前の公開先を見て選んだものなので、いまの公開先を確かめるまで確定させない
  const outdated = choice !== null && !sameTarget(choice.from, target) ? choice.from : null;
  const audience = settledAudience(chosen);
  /** 確定すると反映される公開先 */
  const next = applyAudience(target, audience);
  // 気づかずに消さないよう、残すで始める。確認を閉じると捨てる
  const [clearFrom, setClearFrom] = useState<Base | null>(null);
  const lostId = useId();
  const plan = publishPlan(next, t);
  const { closed } = plan;
  const confirmation = { draft: session.draft, target, audience };
  // 開いたあとに、画面の内容が変わった（AI エージェントの書き込み、最新の内容の読み込みなど）
  const stale = !confirms(state, confirmation);
  const secrets = stale ? null : secretsToConfirm(state);
  // 確定を押して秘密情報で止められたら、警告へフォーカスを移す。押したボタンは「確認して…」に変わるので、残すと、キーを押したままか
  // 続けて押したときに、読む前に確かめたことになる
  const warning = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (state.secretsFound !== null) warning.current?.focus();
  }, [state.secretsFound]);
  const base = useBase(
    plan.review === 'changes' ? note?.id : undefined,
    target,
    fire,
    state.publishTrouble?.kind === 'failed' ? state.publishTrouble : null,
  );
  const keepsOutdated = clearFrom !== base;
  const busy = sending === 'sending' || sending === 'checking';
  const ready = reviewReady(
    plan.review,
    base.kind === 'loaded' ? base.publication.content : null,
    session.draft,
    target.relationsChanged,
  );
  // 公開中の版と同じなら公開できないので、知らせを残すかも聞かない
  const marked = ready && base.kind === 'loaded' && base.publication.outdated;
  // 公開したときの見た目と、開けないリンクの知らせの両方に使う
  const shown = next.visibility !== 'private';
  // 公開先を選ぶときは、だれが読めるかを選択肢に書いてあるので、題の下でくり返さない
  const choosing = plan.review === 'settings' && !coEditing;
  const { preview, check } = usePreview(
    (plan.review === 'settings' || shown) && session.draft.markdown.trim() !== ''
      ? session.draft.markdown
      : null,
    renderPreview,
    state.note.id,
    shown,
  );
  const unreadable = next.visibility === 'restricted' && preview && (
    <UnreadableMentions
      people={unreadableMentions(preview.mentions, next)}
      busy={busy || outdated !== null}
      // 公開したあとに読める人を増やすと、コメントも見えるようになる。その件数を確かめて照合する「公開範囲」で足させる
      {...(choosing
        ? {
            onAdd: (person) =>
              onChoose({ ...chosen, readers: withPeople(chosen.readers, [person], true) }),
          }
        : { guide: coEditing ? t('ownerAddsReaders') : tMentions('addFromVisibility') })}
    />
  );
  const relations = useDraftRelations(note, target.relationIds);
  const attached = relations?.kind === 'ready' ? relations.value : [];
  // 関係を変えていなければ、本文か相手が変わって読者に見えなくなるものだけを知らせる。知らせられなくても、公開は止めない
  const listed = target.relationsChanged ? attached : attached.filter(isUnseen);
  // 受け付けるかの切り替えが届く前に公開すると、受け付けないつもりのノートに書かれうるので、送り終えるまで待つ
  const confirmable =
    canPublish(state, attachments) &&
    !stale &&
    outdated === null &&
    ready &&
    check.kind === 'ready' &&
    (!target.relationsChanged || relations === undefined || relations.kind === 'ready') &&
    !busy &&
    !comments.sending;

  function adoptTitle(title: string) {
    const draft = { ...session.draft, title };
    fire({ type: 'edited', draft });
    // タイトルも秘密情報を調べるので、すぐ保存して、調べ直した警告を出す
    fire({ type: 'saveNow' });
    onRefresh(draft);
  }

  function confirm() {
    fire({
      type: 'publish',
      confirmed: confirmation,
      confirmSecrets: secrets !== null,
      ...(marked && !keepsOutdated
        ? { clearOutdated: true, expectedSuccessorId: base.publication.successorId }
        : { clearOutdated: false }),
    });
    onSubmit(next);
  }

  return (
    <>
      <div className="grid gap-1">
        <DialogTitle>{plan.title}</DialogTitle>
        {!choosing && (
          <DialogDescription>
            {plan.readers}
            {next.visibility === 'restricted' && !plan.share && (
              <span className="block">{t('addReaders')}</span>
            )}
          </DialogDescription>
        )}
      </div>
      <section
        aria-label={t('review')}
        // 長い差分でもキーボードで送れるよう、フォーカスを受ける
        // biome-ignore lint/a11y/noNoninteractiveTabindex: 送れる領域はキーボードで送れるようにする
        tabIndex={0}
        className="grid min-h-0 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-y-auto rounded-control"
      >
        {next.visibility === 'restricted' &&
          [...next.readers, ...next.coEditors].some((person) => person.disabled) && (
            <p className={`m-0 ${hint}`}>{t('disabledAccess')}</p>
          )}
        <Troubles
          state={state}
          plan={plan}
          fire={fire}
          outdated={outdated}
          onAccept={() => onChoose(null)}
        />
        {sending === 'unchanged' && (
          <p role="status" className="m-0">
            {t('unchanged', { closed })}
          </p>
        )}
        {stale && (
          <div role="alert" className={alert}>
            <p className="mt-0 mb-2">{t('stale')}</p>
            <Button onClick={() => onRefresh(state.draft)}>{t('refresh')}</Button>
          </div>
        )}
        {secrets !== null && (
          <div ref={warning} role="alert" tabIndex={-1} className={alert}>
            <SecretWarning secrets={secrets} />
          </div>
        )}
        {preview && <UnresolvedLinks html={preview.converted} />}
        {check.kind === 'pending' && (
          <p role="status" className={`m-0 ${hint}`}>
            {t('checkingBody')}
          </p>
        )}
        {check.kind === 'failed' && (
          <div role="alert" className={alert}>
            <p className="mt-0 mb-2">
              <FailureMessage>{check.message ?? t('bodyCheckFailed')}</FailureMessage>
            </p>
            <Button onClick={check.retry}>{t('retryBody')}</Button>
          </div>
        )}
        {check.kind === 'ready' && <ClosedLinks links={check.value} />}
        {!choosing && unreadable}
        {next.visibility === 'restricted' && plan.share && !choosing && (
          <RestrictedAudience readers={next.readers} coEditors={next.coEditors} />
        )}
        {marked && (
          <OutdatedChoice
            keeps={keepsOutdated}
            closed={closed}
            busy={busy}
            coEditing={coEditing}
            onKeep={(keep) => setClearFrom(keep ? null : base)}
          />
        )}
        {note?.hasUnpublishedAgentEdits && (
          <p className="m-0" role="note">
            {t.rich('agentEdits', {
              a: (text) => (
                <Link href={`/notes/${note.id}/revisions`} className={textLink}>
                  {text}
                </Link>
              ),
            })}
          </p>
        )}
        {plan.review === 'settings' ? (
          <Settings
            state={state}
            draft={session.draft}
            chosen={chosen}
            lostId={lostId}
            comments={comments}
            busy={busy}
            onChoose={onChoose}
            onTitle={confirmable ? adoptTitle : null}
            preview={preview}
            coEditing={coEditing}
            unreadable={choosing && unreadable}
          />
        ) : (
          <Changes base={base} draft={session.draft} target={target} />
        )}
        {(target.relationsChanged || listed.length > 0) && (
          <section aria-label={t('relations.label')} className="grid gap-2">
            <p className={`m-0 ${sectionName}`}>{t('relations.label')}</p>
            {relations?.kind === 'pending' && (
              <p role="status" className={`m-0 ${hint}`}>
                {t('relations.loading')}
              </p>
            )}
            {relations?.kind === 'failed' && (
              <div role="alert" className={alert}>
                <p className="mt-0 mb-2">{t('relations.failed')}</p>
                <Button onClick={relations.retry}>{t('relations.retry')}</Button>
              </div>
            )}
            {relations?.kind !== 'pending' && relations?.kind !== 'failed' && (
              <DraftRelations relations={listed} />
            )}
          </section>
        )}
        {note === null && <p className={`m-0 ${hint}`}>{t('saving')}</p>}
        {shown && !stale && (
          <UndescribedImages
            markdown={session.draft.markdown}
            busy={busy}
            onDescribe={onDescribe}
          />
        )}
      </section>
      <div className={`${actions} justify-end`}>
        <DialogClose>{t('cancel')}</DialogClose>
        <Button
          tone="primary"
          disabled={!confirmable}
          aria-describedby={lostId}
          data-agent-confirm={plan.agentConfirm}
          onClick={confirm}
        >
          {plan.share ? <AudienceIcon visibility={next.visibility} /> : <LockIcon />}
          {sending === 'sending'
            ? t('publishing', { closed })
            : sending === 'checking'
              ? t('checking', { closed })
              : secrets !== null
                ? t('confirmAnyway', { confirm: plan.confirm })
                : plan.confirm}
        </Button>
      </div>
    </>
  );
}

/** 「情報が古い」としたノートを公開し直すとき、読む人への知らせを残すかを選ぶ。選べるのは持ち主だけで、共同編集者には残ることを知らせる */
function OutdatedChoice({
  keeps,
  closed,
  busy,
  coEditing,
  onKeep,
}: {
  keeps: boolean;
  closed: PublishPlan['closed'];
  busy: boolean;
  coEditing: boolean;
  onKeep: (keeps: boolean) => void;
}) {
  const t = useTranslations('Publish');
  const guideId = useId();
  if (coEditing) return <p className="m-0">{t('outdated.stays', { closed })}</p>;
  return (
    <div data-agent-confirm={t('outdated.agent')}>
      <LabeledSwitch
        checked={keeps}
        disabled={busy}
        aria-describedby={guideId}
        onCheckedChange={onKeep}
      >
        {t('outdated.keep')}
      </LabeledSwitch>
      <p id={guideId} className={`mt-1 mb-0 ${hint}`}>
        {t('outdated.guide', { closed })}
      </p>
    </div>
  );
}

/** 公開先のアイコン。全員なら地球、指定した人だけなら人、非公開なら鍵 */
function AudienceIcon({ visibility }: Pick<PublishTarget, 'visibility'>) {
  if (visibility === 'public') return <GlobeIcon />;
  return visibility === 'restricted' ? <PeopleIcon /> : <LockIcon />;
}

/**
 * 本文の変換は公開先によらない。公開先を選び直しても見た目を残し、必要なときにリンクを調べる。
 * 変換や照会が失敗したり時間切れになったりすると、書き手は見た目やリンク先を確認できない。
 * 未確認のまま確定しないよう、再試行が成功するまで待つ。
 */
function usePreview(
  markdown: string | null,
  renderPreview: (markdown: string) => Promise<PreviewResult>,
  self: string | null,
  checkLinks: boolean,
) {
  const convert = useMemo(
    () => (markdown === null ? null : () => renderPreview(markdown)),
    [markdown, renderPreview],
  );
  const body = useCheck(convert);
  const preview = body?.kind === 'ready' ? body.value : null;
  const lookup = useMemo(
    () =>
      !checkLinks || !preview
        ? null
        : async () => ({
            value: await closedLinks(
              anchorsIn(preview.converted),
              self,
              async (ids) => (await browserApi.notes.linkPreviews({ ids })).notes,
            ),
          }),
    [preview, self, checkLinks],
  );
  const links = useCheck(lookup);
  const check =
    body && body.kind !== 'ready' ? body : (links ?? { kind: 'ready' as const, value: [] });
  return { preview, check };
}

/**
 * 下書きに付いている関係（relationIds）の中身。付いていなければ読まない。だれかが（自分の AI エージェントが）
 * 下書きに付けた関係を、見ないまま公開しないよう、付いている関係が変われば読み直す。根拠の文が下書きにあるかも出すので、下書きを保存したときも読み直す
 */
export function useDraftRelations(
  note: { id: string; version: number } | null,
  relationIds: readonly string[],
): Check<DraftRelation[]> | undefined {
  const id = note?.id;
  const ids = relationIds.join();
  // biome-ignore lint/correctness/useExhaustiveDependencies: 付いている関係（ids）か、保存した下書き（version）が変わったら読み直す
  const read = useMemo(
    () =>
      id === undefined || ids === ''
        ? null
        : async () => ({ value: (await browserApi.notes.getDraftRelations({ id })).relations }),
    [id, ids, note?.version],
  );
  return useCheck(read);
}

function UnresolvedLinks({ html }: { html: string }) {
  const t = useTranslations('Publish');
  const { titles, sections } = useMemo(() => {
    if (!html.includes('wikilink-') && !html.includes('#')) return { titles: [], sections: [] };
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const sections = new Set<string>();
    for (const link of doc.querySelectorAll(
      'a[href]:not(.heading-anchor):not([data-footnote-ref]):not([data-footnote-backref])',
    )) {
      const href = link.getAttribute('href') ?? '';
      if (
        !href.startsWith('#') &&
        !href.startsWith('/notes/') &&
        !href.startsWith(`${location.origin}/notes/`)
      )
        continue;
      const target = new URL(href, location.origin);
      if (target.hash && (href.startsWith('#') || /^\/notes\/[^/]+\/?$/.test(target.pathname)))
        sections.add(link.textContent.trim() || target.hash);
    }
    const titles = [
      ...new Set(
        [...doc.querySelectorAll('span.wikilink-ambiguous,span.wikilink-unavailable')].map(
          (node) => node.textContent,
        ),
      ),
    ];
    return { titles, sections: [...sections] };
  }, [html]);
  return (
    <>
      {titles.length > 0 && (
        <p className={alert} role="note">
          {t('unresolvedLinks', { titles: titles.join(' / ') })}
        </p>
      )}
      {sections.length > 0 && (
        <p className={alert} role="note">
          {t('sectionLinks', { titles: sections.join(' / ') })}
        </p>
      )}
    </>
  );
}

/**
 * 説明がファイル名のままの画像があるとき、説明を書けることを添える。書くかどうかは自由で、気軽に公開できることを優先する。
 * 直すべき問題に見えないよう、警告の並ぶ上ではなく中身の最後に、枠も画像の一覧も付けずに出す
 */
function UndescribedImages({
  markdown,
  busy,
  onDescribe,
}: {
  markdown: string;
  busy: boolean;
  onDescribe: (image: UndescribedImage) => void;
}) {
  const t = useTranslations('Publish');
  const first = useMemo(() => undescribedImages(markdown)[0], [markdown]);
  if (first === undefined) return null;
  return (
    <div role="note" className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <p className={`m-0 ${hint}`}>{t('undescribedImages')}</p>
      <Button size="small" disabled={busy} onClick={() => onDescribe(first)}>
        {t('describeImage')}
      </Button>
    </div>
  );
}

/** 読める人が異なるノートを意図して参照することもある。確認済みのリンクは書き手に知らせ、公開を止めない。 */
function ClosedLinks({ links }: { links: ClosedLink[] }) {
  const t = useTranslations('Publish');
  if (links.length === 0) return null;
  return (
    <div role="note" className={alert}>
      <p className="mt-0 mb-2">{t('closedLinks', { links: links.length })}</p>
      <ul className="my-0">
        {links.map((link) => (
          <li key={link.id} className="wrap-anywhere">
            {link.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** 公開先が変わった・保存の問題・公開の問題を、確認の上に出す（どれも状態遷移が持つ） */
function Troubles({
  state,
  plan,
  fire,
  outdated,
  onAccept,
}: {
  state: AutosaveState;
  plan: PublishPlan;
  fire: (event: AutosaveEvent) => void;
  /** 選んだときに見ていた公開先が、いまの公開先と違えば、その前の公開先 */
  outdated: PublishTarget | null;
  /** いまの公開先を確かめ直した。前の公開先を見て選んだものを捨てる */
  onAccept: () => void;
}) {
  const t = useTranslations('Publish');
  const words = useNoteWords();
  const { status, publishTrouble } = state;
  const reviewed = outdated ?? state.target;
  const targetChanged = state.targetChanged ?? (outdated && state.target);
  const names = (people: PublishTarget['coEditors']) =>
    people.length === 0 ? t('target.nobody') : words.joinNames(people);
  return (
    <>
      {targetChanged !== null && (
        <div role="alert" className={alert}>
          <p className="mt-0 mb-2">{t('target.changed')}</p>
          <ul className="mt-0 mb-2">
            <li>{t('target.reviewed', { target: targetLabel(reviewed, t, words) })}</li>
            <li>{t('target.current', { targetChanged: targetLabel(targetChanged, t, words) })}</li>
            {peopleKey(reviewed.coEditors) !== peopleKey(targetChanged.coEditors) && (
              <li>
                {t('target.coEditors', {
                  before: names(reviewed.coEditors),
                  after: names(targetChanged.coEditors),
                })}
              </li>
            )}
            {!sameRelationIds(reviewed, targetChanged) && <li>{t('target.relations')}</li>}
          </ul>
          <Button
            tone="primary"
            onClick={() => {
              if (state.targetChanged !== null) fire({ type: 'acceptTarget' });
              onAccept();
            }}
          >
            {t('target.accept')}
          </Button>
        </div>
      )}
      {status.kind === 'conflict' && (
        <p role="alert" className={`m-0 ${alert}`}>
          {t('conflict')}
        </p>
      )}
      {status.kind === 'beingEdited' && (
        <p role="alert" className={`m-0 ${alert}`}>
          {t('beingEdited')}
        </p>
      )}
      {status.kind === 'error' && (
        <div role="alert" className={alert}>
          <p className="mt-0 mb-2">
            <FailureMessage loginRequired={status.loginRequired}>
              {t('saveFailed', { message: endSentence(status.message) })}
            </FailureMessage>
          </p>
          <Button onClick={() => fire({ type: 'save' })}>{t('retry')}</Button>
        </div>
      )}
      {publishTrouble !== null && (
        <div role="alert" className={alert}>
          <p className="m-0">
            <FailureMessage>
              {publishTroubleText(publishTrouble, plan, t, state.target)}
            </FailureMessage>
          </p>
          {publishTrouble.kind === 'unknown' && !publishTrouble.checking && (
            <div className={`${actions} mt-2`}>
              <Button onClick={() => fire({ type: 'checkPublication' })}>
                {t('check', publicationStatus(state.target, publishTrouble.audience))}
              </Button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** 確認の中の、まとまりの名前 */
const sectionName = 'text-meta font-bold text-muted';

/** 一覧の 1 行 */
function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-meta text-muted">{label}</dt>
      <dd className="wrap-anywhere m-0">{children}</dd>
    </div>
  );
}

function AttachmentList({ items }: { items: AttachmentRef[] }) {
  return (
    <ul className="m-0 pl-5">
      {items.map((item) => (
        <li key={item.id}>{item.name}</li>
      ))}
    </ul>
  );
}

function firstHeadingTitle(title: string, preview: Preview | null): string | null {
  if (title.trim() !== '' || !preview) return null;
  const page = new DOMParser().parseFromString(preview.converted, 'text/html');
  const first = page.body.querySelector(':scope > :is(h1, h2, h3, h4, h5, h6)');
  if (!first) return null;
  // 目次と同じ文字なら、脚注の番号が混じらず、画像の代替テキストも残る
  const text =
    first.querySelector('.heading-anchor')?.getAttribute('aria-label') ?? first.textContent;
  return noteTitleFromHtml(title, text.trim().replace(/\s+/g, ' '));
}

/**
 * 初めての公開の確認。公開先（指定した人だけなら読める人も。確定したときに反映する）と、コメントを受け付けるか（選ぶとその場で保存する）を選ぶ。
 * 絵文字・題・タグ・AI 生成の印は、項目名を付けて並べず、読む画面と同じ並びで本文の見た目に続ける
 */
function Settings({
  state,
  draft,
  chosen,
  lostId,
  comments,
  busy,
  onChoose,
  onTitle,
  preview,
  coEditing,
  unreadable,
}: {
  state: AutosaveState;
  draft: Draft;
  /** 選んでいる公開範囲と読める人。まだ反映していない */
  chosen: Audience;
  /** 確定すると外れる人を出す所の id（確定のボタンの説明にする） */
  lostId: string;
  comments: CommentsSetting;
  /** 公開を送っているか */
  busy: boolean;
  onChoose: (audience: Audience) => void;
  onTitle: ((title: string) => void) | null;
  preview: Preview | null;
  coEditing: boolean;
  /** 本文で呼んだのに読めない人の知らせ。出たり消えたりしても選ぶ欄が動かないよう、欄の下に出す */
  unreadable: ReactNode;
}) {
  const t = useTranslations('Publish');
  const tVisibility = useTranslations('Visibility');
  const words = useNoteWords();
  const ai = words.aiLabel(draft);
  const legendId = useId();
  const { coEditors } = state.target;
  const heading = useMemo(() => firstHeadingTitle(draft.title, preview), [draft.title, preview]);
  return (
    <>
      {coEditing ? (
        <dl className="m-0">
          <Row label={t('visibility')}>
            {audienceLabel(state.target, t, words)}
            <span className={`block ${hint}`}>{t('ownerChooses')}</span>
          </Row>
        </dl>
      ) : (
        <>
          <fieldset className="min-w-0">
            <legend id={legendId} className={`mb-2 ${sectionName}`}>
              {t('visibility')}
            </legend>
            <RadioGroup
              aria-labelledby={legendId}
              className="grid grid-cols-1 gap-2 sm:grid-cols-3"
              value={chosen.visibility}
              disabled={busy}
              onValueChange={(visibility) =>
                visibility !== null && onChoose({ ...chosen, visibility })
              }
            >
              {noteVisibility.options.map((visibility) => (
                <RadioCard
                  key={visibility}
                  value={visibility}
                  icon={<AudienceIcon visibility={visibility} />}
                  label={tVisibility(`choice.${visibility}`)}
                  guide={t(`choiceGuide.${visibility}`)}
                />
              ))}
            </RadioGroup>
          </fieldset>
          {/* ほかの公開範囲に変えて戻しても、まとめて追加の入力と、探している人の結果を失わないよう、隠すだけにする */}
          <div hidden={chosen.visibility !== 'restricted'}>
            <PeoplePicker
              kind="Readers"
              people={chosen.readers}
              busy={busy}
              onChoose={(people, reads) => {
                onChoose({ ...chosen, readers: withPeople(chosen.readers, people, reads) });
                return true;
              }}
            />
          </div>
          {chosen.visibility === 'restricted' && coEditors.length > 0 && (
            <RestrictedAudience readers={chosen.readers} coEditors={coEditors} />
          )}
          <div id={lostId} className="empty:hidden">
            <LostPeople {...lostPeople(state.target, chosen)} />
          </div>
          {unreadable}
          <CommentsSwitch setting={comments} disabled={state.note.id === null || busy} />
        </>
      )}
      {/* 連携（API・MCP）で作った下書きは、AI が書いたかを本人がまだ申告していないことが多い */}
      {createdNote(state)?.createdByType === 'agent' && !draft.aiGenerated && (
        <p className={`m-0 ${hint}`}>{t('integrationHint')}</p>
      )}
      <section aria-label={t('appearance')} className="grid grid-cols-[minmax(0,1fr)] gap-2">
        <p className={`m-0 ${sectionName}`}>{t('appearance')}</p>
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3 rounded-control border border-border px-4 py-3">
          <div className="grid justify-items-start gap-2 border-b border-border pb-3">
            <p className="wrap-anywhere m-0 text-title font-bold">
              {draft.emoji !== null && <span className="me-2">{draft.emoji}</span>}
              <span data-note-title>{words.displayTitle(draft.title)}</span>
            </p>
            {heading && onTitle && (
              <Button size="small" onClick={() => onTitle(heading)}>
                {t('useHeading', { heading })}
              </Button>
            )}
            {(draft.tags.length > 0 || ai) && (
              <div className="flex flex-wrap items-center gap-1.5">
                {ai && (
                  <span className={aiBadge} title={ai}>
                    AI
                  </span>
                )}
                {draft.tags.length > 0 && (
                  <ul className={`${tagList} m-0`} aria-label={t('tags')}>
                    {draft.tags.map((tag) => (
                      <li key={tag} className={plainChip}>
                        {tag}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
          {draft.markdown.trim() === '' && <p className={`m-0 ${hint}`}>{t('emptyBody')}</p>}
          {preview && (
            <BodyHtml
              className="note-body"
              lang={bodyLang(preview.converted)}
              html={preview.html}
            />
          )}
        </div>
      </section>
    </>
  );
}

/**
 * 改訂の確認で比べる公開中の版を読む。確かめる公開先の版と違えば（ほかの画面で公開した・公開範囲を変えた）、状態遷移に知らせて
 * 確かめ直させる（publicationSeen）。id がなければ（初回の確認）読まない
 */
function useBase(
  id: string | undefined,
  target: PublishTarget,
  fire: (event: AutosaveEvent) => void,
  failure: PublishTrouble | null,
): Base {
  const t = useTranslations('Publish');
  const [base, setBase] = useState<Base>({ kind: 'loading' });
  const { visibility, publishedRevision } = target;
  const { closed } = publicationAudience(target);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 公開が断られたら比較する版と案内を読み直す
  useEffect(() => {
    if (id === undefined) return;
    let current = true;
    const load = () => {
      if (!current) return;
      setBase({ kind: 'loading' });
      void readPublication(id).then((publication) => {
        if (!current) return;
        if (publication === 'failed' || publication === null) {
          setBase({
            kind: 'failed',
            message:
              publication === null ? t('base.missing', { closed }) : t('base.failed', { closed }),
            retry: load,
          });
          return;
        }
        const seen = {
          visibility: publication.visibility,
          publishedRevision: publication.revision,
        };
        if (seen.visibility !== visibility || seen.publishedRevision !== publishedRevision) {
          fire({ type: 'publicationSeen', current: seen });
        }
        setBase({ kind: 'loaded', publication });
      });
    };
    load();
    return () => {
      current = false;
    };
  }, [id, visibility, publishedRevision, closed, fire, t, failure]);
  return base;
}

/** 改訂の確認。読者がいま見ている公開中の版と、確定する下書きの題・タグ・絵文字・AI 生成の印・本文・添付の差 */
function Changes({ base, draft, target }: { base: Base; draft: Draft; target: PublishTarget }) {
  const t = useTranslations('Publish');
  const { displayTitle, joinTags, aiGeneratedText } = useNoteWords();
  const closed = { closed: publicationAudience(target).closed };
  if (base.kind === 'loading') {
    return <p className={`m-0 ${hint}`}>{t('base.loading', closed)}</p>;
  }
  if (base.kind === 'failed') {
    return (
      <div role="alert" className={alert}>
        <p className="mt-0 mb-2">{t('base.guide', { message: endSentence(base.message) })}</p>
        <Button onClick={base.retry}>{t('base.reload')}</Button>
      </div>
    );
  }
  const changes = publishChanges(base.publication.content, draft);
  const revision = target.publishedRevision ?? 0;
  const { added, removed } = changes.attachments;
  const same = changes.none && added.length === 0 && removed.length === 0;
  // 関係だけを変えたときは、このあとの関係の欄だけで伝わる
  if (same && target.relationsChanged) return null;
  return (
    <>
      <p className={`m-0 ${sectionName}`}>{t('compared', { revision, ...closed })}</p>
      {same ? (
        <p className="m-0">{t('same', closed)}</p>
      ) : (
        <dl className="m-0 grid gap-2">
          {changes.title && (
            <Row label={t('title')}>
              {t('titleChange', {
                before: displayTitle(changes.title.published),
                after: displayTitle(changes.title.draft),
              })}
            </Row>
          )}
          {changes.tags && (
            <Row label={t('tags')}>
              {t('change', {
                before: joinTags(changes.tags.published) || t('none'),
                after: joinTags(changes.tags.draft) || t('none'),
              })}
              {closed.closed === 'no' && losesTag(changes.tags.published, changes.tags.draft) && (
                <p className={`mb-0 mt-1 ${hint}`}>{t('removedTagNotice')}</p>
              )}
            </Row>
          )}
          {changes.emoji && (
            <Row label={t('emoji')}>
              {t('change', {
                before: changes.emoji.published ?? t('none'),
                after: changes.emoji.draft ?? t('none'),
              })}
            </Row>
          )}
          {changes.aiGenerated && (
            <Row label={t('aiGenerated')}>
              {t('change', {
                before: aiGeneratedText(changes.aiGenerated.published),
                after: aiGeneratedText(changes.aiGenerated.draft),
              })}
            </Row>
          )}
          {changes.body && (
            <Row label={t('body')}>
              {t('differs', { line: changes.body.line })}
              <div className="mt-1 grid gap-2 sm:grid-cols-2">
                <section
                  aria-label={t('publishedLines', closed)}
                  className={`min-w-0 rounded-control px-3 py-2 ${changes.body.published.length > 0 ? 'bg-danger-bg' : 'bg-dim-bg'}`}
                >
                  <p className="mt-0 mb-1 text-meta font-bold">
                    {t('published', { revision, ...closed })}
                  </p>
                  <pre className="m-0 whitespace-pre-wrap wrap-anywhere">
                    {changes.body.published.join('\n') || t('empty')}
                  </pre>
                </section>
                <section
                  aria-label={t('draftLines')}
                  className={`min-w-0 rounded-control px-3 py-2 ${changes.body.draft.length > 0 ? 'bg-added-bg' : 'bg-dim-bg'}`}
                >
                  <p className="mt-0 mb-1 text-meta font-bold">{t('draft')}</p>
                  <pre className="m-0 whitespace-pre-wrap wrap-anywhere">
                    {changes.body.draft.join('\n') || t('empty')}
                  </pre>
                </section>
              </div>
            </Row>
          )}
          {(added.length > 0 || removed.length > 0) && (
            <Row label={t('attachments')}>
              {added.length > 0 && (
                <>
                  {t('added')}
                  <AttachmentList items={added} />
                </>
              )}
              {removed.length > 0 && (
                <>
                  {t('removed')}
                  <AttachmentList items={removed} />
                </>
              )}
            </Row>
          )}
        </dl>
      )}
    </>
  );
}

/**
 * 反映できたあと。反映した版、共有のリンクのコピー（非公開の版は全員に共有できるように案内しない）、読む画面への移動、
 * 「編集を続ける」（閉じて、最後に入力していた欄へ戻る）。確定のあとに書いた分は下書きに残っていると出す
 */
function Published({
  plan,
  id,
  revision,
  leftover,
  onLeave,
}: {
  plan: PublishPlan;
  id: string;
  revision: number;
  leftover: boolean;
  /** 読む画面へ移る前に確認を閉じる */
  onLeave: () => void;
}) {
  const t = useTranslations('Publish');
  const title = useRef<HTMLHeadingElement>(null);
  // 確定のボタンが消えるので、反映した版の文へフォーカスを移して読み上げる
  useEffect(() => title.current?.focus(), []);
  return (
    <>
      <DialogTitle ref={title} tabIndex={-1}>
        {plan.done(revision)}
      </DialogTitle>
      <div className="grid min-h-0 grid-cols-[minmax(0,1fr)] content-start gap-3 overflow-y-auto">
        <p className="m-0">{plan.readers}</p>
        {leftover && <p className="m-0">{t('leftover', { closed: plan.closed })}</p>}
        {plan.share && (
          <>
            <CopyLink label={t('shareLink')} url={shareUrl(window.location.origin, id)} />
            {plan.feedGuide && <p className={`m-0 ${hint}`}>{t('feedGuide')}</p>}
          </>
        )}
      </div>
      <div className={`${actions} justify-end`}>
        <Link href={`/notes/${id}`} className={linkButton()} onClick={onLeave}>
          <BookOpenIcon />
          {plan.read}
        </Link>
        <DialogClose tone="primary">
          <PenIcon />
          {t('keepEditing')}
        </DialogClose>
      </div>
      {/* 確定を続けて押した 2 回目で、結果を読む前に閉じないようにする */}
      <SecondPressGuard />
    </>
  );
}
