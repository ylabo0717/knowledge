'use client';

import { REVIEW_INSTRUCTION_MAX_LENGTH, reviewFocus } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react';
import { Button } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/checkbox';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTextTrigger,
  DialogTitle,
} from '../../components/ui/dialog';
import { Field, FieldLabel } from '../../components/ui/field';
import { SparklesIcon } from '../../components/ui/icons';
import { Select } from '../../components/ui/select';
import { Textarea } from '../../components/ui/textarea';
import {
  type AskedReview,
  askReview,
  type FollowedReview,
  followReview,
  handOver,
  isUndelivered,
  type PickedText,
  type ReviewOutcome,
  retryTarget,
  reviewOutcome,
} from '../../lib/ai-review';
import { askExtension, onExtensionReady, type ReviewTrouble } from '../../lib/ai-review-bridge';
import { browserApi, type Review } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-error-message';
import {
  type AutosaveState,
  createdNote,
  hasSecretWarning,
  waitingToSave,
} from '../../lib/autosave';
import { lookedEvent } from '../../lib/co-editing';
import { REVIEW_AGENT_NAMES } from '../../lib/edit-suggestions';
import { bodyState } from '../../lib/editor-body';
import type { EditorSession } from '../../lib/editor-session';
import { settlePendingSaves } from '../../lib/pending-saves';
import { requestFailure } from '../../lib/request-failure';
import { useCheck } from '../../lib/use-check';
import { whileVisible } from '../../lib/visible-time';
import { ClientForm } from '../client-form';
import { Failure } from '../failure-message';
import { actionButton, actions, alert, hint, textLink } from '../styles';
import { SecretWarning } from './secret-warning';

/** 依頼の書きかけ。閉じても、頼めなくても残す */
interface Request {
  focus: Review['focus'];
  instruction: string;
  /** 選んだ AI。選んでいなければ null で、拡張の画面で選んだものにする */
  agent: Review['agent'] | null;
}

/** この画面の言葉で、次にすることまで書く断り。ほかは共通の文（ApiErrors）で出す */
const REFUSED = ['PARAGRAPHS_UNAVAILABLE', 'TOO_MANY_SUGGESTIONS'] as const;

/** 結果を待つ間に、依頼を読み直す間隔 */
const POLL_MS = 5_000;

/** 応答が届かなかった依頼を探す時間。サーバーは、応答が途切れたあとで受け付けることがある */
const LOST_MS = 60_000;

/**
 * 編集画面の「AI レビュー」。下書きの全文か選んだ文のレビューを、利用者の PC の AI に頼み、結果は「修正提案」に並べる。
 * 頼むには拡張機能と連携プログラムが要るので、拡張が答えた人にだけ入口を出す。入れていない人の編集画面は変えない。
 * 対象は入口で決まる（ボタンなら全文、選んだ文のツールバーなら選んだ文）。頼むのは、ダイアログの「レビューを依頼」を押したときだけ
 */
export function useNoteReview({
  session,
  state,
  writer,
  disabled,
}: {
  session: EditorSession;
  state: AutosaveState;
  /** 書いている人のユーザー ID */
  writer: string;
  disabled: boolean;
}) {
  const t = useTranslations('Review');
  const errorText = useApiErrorText();
  const installed = useExtension();
  const note = createdNote(state);
  const noteId = note?.id;
  /** 応答を待っている依頼の目印。閉じると null にし、待っている依頼をやめる */
  const waiting = useRef<symbol | null>(null);
  const { followed, outcome, start, take, reread, lose, setTrouble } = useLatestReview(
    installed ? noteId : undefined,
    writer,
    waiting,
  );
  const running = outcome?.kind === 'running';

  const [open, setOpen] = useState<'form' | 'progress' | null>(null);
  const [target, setTarget] = useState<PickedText | null>(null);
  const [request, setRequest] = useState<Request>({ focus: [], instruction: '', agent: null });
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; loginRequired?: boolean } | null>(null);
  const { kind } = state.status;
  const stopped = disabled || kind === 'conflict';
  useEffect(() => {
    if (!stopped) return;
    // 食い違いなどのわけが見えるように閉じる。待っている依頼は、見えないまま進めずにやめる
    if (waiting.current !== null) {
      setFailure({ message: t('unsaved') });
      setSending(false);
    }
    waiting.current = null;
    // 進み具合は閉じない。下書きを書けない間も、動いているレビューは中止できる
    setOpen((now) => (now === 'form' ? null : now));
  }, [stopped, t]);
  // ほかのページへ移ったら、閉じたときと同じに、待っている依頼をやめる。戻ると、同じ画面がそのまま出る
  useEffect(
    () => () => {
      waiting.current = null;
      setSending(false);
      setOpen(null);
    },
    [],
  );
  const draftText = () => bodyState(session.body)?.doc.toString() ?? session.state.draft.markdown;
  /** ボタンから頼む対象。失敗した依頼があれば、そのやり直しにする */
  const fromButton = () =>
    followed && outcome?.kind === 'failed'
      ? retryTarget(followed.review.scope, target, draftText())
      : null;
  // 見ている間に終わったら、失敗なら頼み直せる画面に替え、ほかは閉じて本文に戻す
  if (open === 'progress' && !running) {
    setTarget(fromButton());
    if (outcome?.kind === 'failed' && !stopped) setOpen('form');
    else {
      setOpen(null);
      setFailure(null);
    }
  }

  const close = () => {
    waiting.current = null;
    setSending(false);
    setFailure(null);
    setOpen(null);
  };
  const show = (picked: PickedText | null) => {
    setFailure(null);
    // 進み具合を見るだけなら、頼んだ対象を残す
    if (!running) {
      session.fire({ type: 'saveNow' });
      setTarget(picked);
    }
    setOpen(running ? 'progress' : 'form');
  };

  const whyNot = (error: unknown) =>
    requestFailure(error, t('unsettled'), (refusal) => {
      const code = REFUSED.find((known) => known === refusal.code);
      return code ? t(`refused.${code}`) : errorText(refusal);
    });
  const cancel = (id: string, reviewId: string) =>
    safe(browserApi.reviews.cancel({ id, reviewId }, { context: { writer } }));

  const warning = secretsText(state);
  const send = async (agent: Review['agent']) => {
    if (noteId === undefined) return;
    let sent: AskedReview | null = null;
    const mine = Symbol();
    waiting.current = mine;
    const known = followed?.review.id ?? null;
    const loseSent = async () => {
      if (sent) await lose({ known, asked: sent });
    };
    setSending(true);
    setFailure(null);
    // 開いたあとで拡張を更新するか外すと、もう答えない。渡せない依頼をサーバーに残さないよう、先に確かめる
    const answers = await askExtension({ type: 'hello' });
    if (waiting.current !== mine) return;
    if (answers === null) {
      waiting.current = null;
      setSending(false);
      setFailure({ message: t('failed.no_answer') });
      return;
    }
    const asked = await askReview({
      target,
      warned: warning,
      save: () => settlePendingSaves(noteId),
      wanted: () => waiting.current === mine,
      draft: () => {
        const { state } = session;
        if (state.note.id === null || state.status.kind !== 'idle' || waitingToSave(state)) {
          return null;
        }
        return { version: state.note.version, text: draftText(), warning: secretsText(state) };
      },
      start: (version, scope) => {
        const instruction = request.instruction.trim() || null;
        const body = { agent, focus: request.focus, instruction, scope };
        sent = { ...body, baseVersion: version };
        return safe(
          browserApi.reviews.start(
            { params: { id: noteId }, headers: { 'if-match': `"${version}"` }, body },
            { context: { writer } },
          ),
        );
      },
      cancel: async ({ data, error }) => {
        const { error: uncanceled } = data ? await cancel(noteId, data.review.id) : { error };
        if (uncanceled && whyNot(uncanceled).unknown) await loseSent();
      },
    });
    if (asked === null) return;
    waiting.current = null;
    setSending(false);
    if (typeof asked === 'string') {
      setFailure({ message: t(asked === 'secrets' ? 'secretsFound' : asked) });
      return;
    }
    const { error, data: started } = asked;
    if (error) {
      if (isDefinedError(error) && error.code === 'CONFLICT') {
        // ほかの画面か AI が先に書いた。合わせてから、何を頼むかを見直してもらう
        const { note } = session.state;
        const { current } = error.data;
        // 応答を待つ間に、もっと新しい下書きに合わせていれば、戻さない
        if (note.id !== null && current.version > note.version) {
          session.fire(lookedEvent(note, current, writer));
        }
        setFailure({ message: t('changed') });
        return;
      }
      const why = whyNot(error);
      setFailure(why);
      if (why.unknown) void loseSent();
      return;
    }
    const { review, secret } = started;
    start(review);
    setOpen(null);
    const why = await handOver({
      ask: () => askExtension({ type: 'review', reviewId: review.id, secret }),
      cancel: () => cancel(noteId, review.id),
    });
    if (why !== null) setTrouble({ id: review.id, trouble: why });
    void reread();
  };

  const stop = async (reviewId: string) => {
    if (noteId === undefined) return;
    setSending(true);
    setFailure(null);
    const { error, data } = await cancel(noteId, reviewId);
    // 先に止めると、止めたことが失敗として届くことがある。取り消しが届かなくても、PC の AI は止める
    void askExtension({ type: 'stop', reviewId });
    setSending(false);
    if (data) take(data);
    else setFailure(requestFailure(error, t('stopFailed'), errorText));
  };

  const shown = installed && note !== null;
  const notice = failure && (
    <Failure className="m-0" loginRequired={failure.loginRequired}>
      {failure.message}
    </Failure>
  );
  return {
    /** 結果を知らせている依頼の ID。変わったら、修正提案の一覧を読み直す */
    arrived: followed && outcome?.kind === 'done' ? followed.review.id : null,
    /** 選んだ文のレビューを頼む画面を開く。頼めなければ undefined */
    reviewSelection:
      shown && !stopped
        ? () => {
            const editor = session.body.view?.state;
            if (!editor) return;
            const { from, to } = editor.selection.main;
            show({ from, to, text: editor.sliceDoc(from, to) });
          }
        : undefined,
    control: shown && (
      <>
        <Dialog
          open={open !== null}
          onOpenChange={(next) => {
            if (next) show(fromButton());
            else close();
          }}
        >
          <DialogTextTrigger
            className={`${actionButton} data-disabled:cursor-default data-disabled:opacity-60`}
            // 食い違いのわけを出して閉じたときに、フォーカスを失わない
            focusableWhenDisabled
            disabled={stopped && !running}
          >
            <SparklesIcon />
            {t(running ? 'running' : 'title')}
          </DialogTextTrigger>
          <DialogContent
            {...(target !== null && { finalFocus: () => session.body.view?.contentDOM ?? null })}
          >
            <DialogTitle>{t('title')}</DialogTitle>
            {open === 'progress' && followed ? (
              <>
                <div className="grid content-start gap-3">
                  <p className="m-0">
                    {t('progress', { agent: REVIEW_AGENT_NAMES[followed.review.agent] })}
                  </p>
                  {notice}
                </div>
                <div className={`${actions} justify-end`}>
                  <Button disabled={sending} onClick={() => void stop(followed.review.id)}>
                    {t('stop')}
                  </Button>
                  <DialogClose>{t('close')}</DialogClose>
                </div>
              </>
            ) : (
              <ReviewForm
                target={target}
                onWhole={outcome?.kind === 'failed' && !sending ? () => setTarget(null) : undefined}
                request={request}
                onChange={setRequest}
                sending={sending}
                onSend={(agent) => void send(agent)}
              >
                {followed && outcome?.kind === 'failed' && !sending && !failure && (
                  <WhyFailed why={outcome.why} agent={followed.review.agent} />
                )}
                {notice}
                {note && warning !== null && (
                  <div role="note" className={alert}>
                    <SecretWarning secrets={note.secrets} />
                    <p className="m-0">{t('secrets')}</p>
                  </div>
                )}
              </ReviewForm>
            )}
          </DialogContent>
        </Dialog>
        <p
          role="status"
          className={`m-0 empty:hidden ${outcome?.kind === 'failed' ? 'text-danger' : 'text-muted'}`}
        >
          {outcome?.kind === 'done' && t('done', outcome)}
          {outcome?.kind === 'failed' && t('notDone')}
        </p>
        {open === null && notice}
      </>
    ),
  };
}

/** 頼む内容を決める欄。頼む AI は、開くたびに、PC に入っているものを連携プログラムに聞く */
function ReviewForm({
  target,
  onWhole,
  request,
  onChange,
  sending,
  onSend,
  children,
}: {
  target: PickedText | null;
  /** 選んだ文のやり直しを、全文に切り替える。やり直しでなければ、渡さない */
  onWhole?: () => void;
  request: Request;
  onChange: (request: Request) => void;
  sending: boolean;
  onSend: (agent: Review['agent']) => void;
  children: ReactNode;
}) {
  const t = useTranslations('Review');
  const tc = useTranslations('Suggestions');
  const form = useId();
  const whole = useRef<HTMLParagraphElement>(null);
  const [switched, setSwitched] = useState(false);
  // 切り替えたボタンは消えるので、フォーカスを替わった文に移す
  useEffect(() => {
    if (switched) whole.current?.focus();
  }, [switched]);
  const check = useCheck(
    useCallback(async () => ({ value: await askExtension({ type: 'agents' }) }), []),
  );
  // 答えを待っている間は undefined。答えなければ null
  const answer = check?.kind === 'ready' ? check.value : undefined;
  const found = answer?.ok ? answer : null;
  const installed =
    found?.agents.filter(({ installed }) => installed).map(({ agent }) => agent) ?? [];
  const agent =
    [request.agent, found?.preferred].find((agent) => agent && installed.includes(agent)) ??
    installed[0];
  const ready = agent !== undefined && !sending;
  let unavailable: Why | null = null;
  if (answer === null) unavailable = 'no_answer';
  else if (answer?.ok === false)
    // まだ何も頼んでいないので、結果を届けられなかったのではなく、起動できていない
    unavailable = answer.trouble === 'host_failed' ? 'host_broken' : answer.trouble;
  else if (found && agent === undefined) unavailable = 'no_agent';
  return (
    <>
      <ClientForm
        id={form}
        className="-mx-1 grid min-h-0 content-start gap-4 overflow-y-auto overscroll-contain p-1"
        onSubmit={(event) => {
          event.preventDefault();
          if (ready) onSend(agent);
        }}
      >
        {children}
        {target === null ? (
          <p ref={whole} tabIndex={-1} className="m-0 outline-hidden">
            {t('whole')}
          </p>
        ) : (
          <div className="grid gap-1">
            <span>{t('picked')}</span>
            <p className="wrap-anywhere m-0 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-control bg-subtle-bg px-3 py-2">
              {target.text}
            </p>
            {onWhole && (
              <button
                type="button"
                className={`${actionButton} justify-self-start`}
                onClick={() => {
                  setSwitched(true);
                  onWhole();
                }}
              >
                {t('toWhole')}
              </button>
            )}
          </div>
        )}
        {unavailable ? (
          <WhyFailed why={unavailable} />
        ) : (
          <>
            <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0">
              <legend className="mb-1 p-0">{t('focus')}</legend>
              <div className="flex flex-wrap gap-x-4 gap-y-1">
                {reviewFocus.options.map((focus) => (
                  <Checkbox
                    key={focus}
                    checked={request.focus.includes(focus)}
                    disabled={sending}
                    onCheckedChange={(checked) =>
                      onChange({
                        ...request,
                        focus: reviewFocus.options.filter((option) =>
                          option === focus ? checked : request.focus.includes(option),
                        ),
                      })
                    }
                  >
                    {tc(`category.${focus}`)}
                  </Checkbox>
                ))}
              </div>
            </fieldset>
            <Field>
              <FieldLabel>{t('instruction')}</FieldLabel>
              <Textarea
                value={request.instruction}
                onValueChange={(instruction) => onChange({ ...request, instruction })}
                rows={2}
                maxLength={REVIEW_INSTRUCTION_MAX_LENGTH}
                readOnly={sending}
              />
            </Field>
            {agent === undefined ? (
              <p role="status" className={`m-0 ${hint}`}>
                {t('looking')}
              </p>
            ) : (
              <>
                <Field>
                  <FieldLabel>{t('agent')}</FieldLabel>
                  <Select
                    items={installed.map((value) => ({ value, label: REVIEW_AGENT_NAMES[value] }))}
                    value={agent}
                    onValueChange={(agent) => onChange({ ...request, agent })}
                    disabled={sending}
                  />
                </Field>
                <p className={`m-0 ${hint}`}>
                  {t('cloud', {
                    agent: REVIEW_AGENT_NAMES[agent],
                    picked: target === null ? 'no' : 'yes',
                  })}
                </p>
              </>
            )}
          </>
        )}
      </ClientForm>
      <div className={`${actions} justify-end`}>
        <DialogClose>{t('cancel')}</DialogClose>
        <Button
          tone="primary"
          type="submit"
          form={form}
          disabled={!ready}
          data-agent-confirm={t('confirm')}
        >
          {t(sending ? 'sending' : 'send')}
        </Button>
      </div>
    </>
  );
}

type Why =
  Extract<ReviewOutcome, { kind: 'failed' }>['why'] | 'no_answer' | 'no_agent' | 'host_broken';

/** 導入の手順を見直せば直るわけ */
const SETUP: readonly Why[] = [
  'host_missing',
  'host_outdated',
  'host_broken',
  'origin_refused',
  'no_agent',
  'cli_not_found',
];

/** レビューできなかったわけと、次にすること */
function WhyFailed({ why, agent }: { why: Why; agent?: Review['agent'] }) {
  const t = useTranslations('Review');
  return (
    <div role="alert" className={alert}>
      <p className="m-0">{t(`failed.${why}`, { agent: agent ? REVIEW_AGENT_NAMES[agent] : '' })}</p>
      {SETUP.includes(why) && (
        <p className="mt-2 mb-0">
          {/* 書きかけを離れないよう、別のタブで開く */}
          <a href="/settings/tokens#ai-review" target="_blank" rel="noopener" className={textLink}>
            {t('setup')}
          </a>
        </p>
      )}
    </div>
  );
}

/** 画面に出す秘密情報の警告を、比べられる形にしたもの。なければ null */
const secretsText = ({ note }: AutosaveState): string | null =>
  note.id !== null && hasSecretWarning(note.secrets) ? JSON.stringify(note.secrets) : null;

/** PC に渡していないのに、サーバーで動いているかもしれない依頼 */
interface LostReview {
  /** 頼む前に知っていた依頼 */
  known: string | null;
  asked: AskedReview;
  /** いつまで探すか */
  until: number;
}

/** 拡張が、このサイトで使えるか。編集画面を開いたまま許すこともあるので、拡張がページに入ったときにも聞く。止まっていた拡張が起きるのに手間取り、最初の答えが間に合わないこともあるので、画面に戻ったときにも聞く */
function useExtension(): boolean {
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    if (installed) return;
    const left = new AbortController();
    const look = async () => {
      const answer = await askExtension({ type: 'hello' }, left.signal);
      if (answer?.ok) setInstalled(true);
    };
    void look();
    const stop = onExtensionReady(look);
    window.addEventListener('focus', look);
    return () => {
      left.abort();
      stop();
      window.removeEventListener('focus', look);
    };
  }, [installed]);
  return installed;
}

/** このノートで頼んだ、いちばん新しいレビューと、画面に出す結果。動いている間は読み直す。ほかの画面から頼んだものも分かるよう、画面に戻ったときにも読む。読めなければ、次に読むときに任せる */
function useLatestReview(
  id: string | undefined,
  writer: string,
  waiting: RefObject<symbol | null>,
) {
  const [followed, setFollowed] = useState<FollowedReview | null>(null);
  const [trouble, setTrouble] = useState<{ id: string; trouble: ReviewTrouble } | null>(null);
  const outcome = followed && reviewOutcome(followed, trouble);
  const running = outcome?.kind === 'running';
  const take = useCallback((review: Review | null) => {
    const time = Date.now();
    setFollowed((now) => followReview(now, review, time));
  }, []);
  /** 応答が届いた、いちばん新しい依頼 */
  const answered = useRef<string | null>(null);
  const lost = useRef<LostReview[]>([]);
  const reread = useCallback(async () => {
    if (id === undefined) return;
    const options = { context: { writer } };
    const { data } = await safe(browserApi.reviews.latest({ id }, options));
    if (!data) return;
    const { review } = data;
    if (lost.current.length > 0) {
      // もう一度頼んでいる間は決めない。受け付けられれば、前の依頼はサーバーが終わらせる
      if (waiting.current) return;
      const undelivered =
        review !== null &&
        lost.current.some(({ asked, known }) =>
          isUndelivered(review, asked, [known, answered.current]),
        );
      if (undelivered) {
        // だれも結果を届けないので取り消す。取り消しが届かなければ、次に読むときに任せる
        const canceled = await safe(
          browserApi.reviews.cancel({ id, reviewId: review.id }, options),
        );
        if (!canceled.data) return;
        // 同じ内容を続けて頼んでいても、動いていたのは 1 つだけ。残すと、あとでほかのタブから頼んだものを取り消す
        lost.current = lost.current.filter(({ asked }) => !isUndelivered(review, asked, []));
        take(canceled.data);
        return;
      }
      lost.current = lost.current.filter(({ until }) => Date.now() < until);
    }
    take(review);
  }, [id, writer, take, waiting]);
  /** 応答か取り消しが届かなかった依頼を、サーバーが動かしていれば取り消す */
  const lose = (review: Omit<LostReview, 'until'>) => {
    lost.current = [...lost.current, { ...review, until: Date.now() + LOST_MS }];
    return reread();
  };
  const start = (review: Review) => {
    answered.current = review.id;
    lost.current = [];
    take(review);
  };
  useEffect(() => {
    void reread();
    window.addEventListener('focus', reread);
    return () => window.removeEventListener('focus', reread);
  }, [reread]);
  useEffect(() => {
    if (!running) return;
    return whileVisible(document, POLL_MS, () => void reread());
  }, [running, reread]);
  return { followed, outcome, start, take, reread, lose, setTrouble };
}
