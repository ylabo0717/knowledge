'use client';

import { REVIEW_INSTRUCTION_MAX_LENGTH, reviewFocus } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { type ReactNode, useCallback, useEffect, useId, useRef, useState } from 'react';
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
  askReview,
  type FollowedReview,
  followReview,
  handOver,
  type PickedText,
  type ReviewOutcome,
  reviewOutcome,
} from '../../lib/ai-review';
import { askExtension, type ReviewTrouble } from '../../lib/ai-review-bridge';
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
import type { EditorSession } from '../../lib/editor-session';
import { settlePendingSaves } from '../../lib/pending-saves';
import { requestFailure } from '../../lib/request-failure';
import { useCheck } from '../../lib/use-check';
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
  const { followed, take, reread } = useLatestReview(installed ? noteId : undefined, writer);
  const [trouble, setTrouble] = useState<{ id: string; trouble: ReviewTrouble } | null>(null);
  const outcome = followed && reviewOutcome(followed, trouble);
  const running = outcome?.kind === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void reread(), POLL_MS);
    return () => clearInterval(timer);
  }, [running, reread]);

  const [open, setOpen] = useState<'form' | 'progress' | null>(null);
  const [target, setTarget] = useState<PickedText | null>(null);
  const [request, setRequest] = useState<Request>({ focus: [], instruction: '', agent: null });
  const [sending, setSending] = useState(false);
  const [failure, setFailure] = useState<{ message: string; loginRequired?: boolean } | null>(null);
  /** 何回目の依頼か。閉じると進め、待っている依頼をやめる */
  const attempt = useRef(0);
  const { kind } = state.status;
  const stopped = disabled || kind === 'error' || kind === 'conflict';
  // 見ている間に終わったら、失敗なら頼み直せる画面に替え、ほかは閉じて本文に戻す
  if (open !== null && stopped) setOpen(null);
  else if (open === 'progress' && !running) setOpen(outcome?.kind === 'failed' ? 'form' : null);

  const close = () => {
    attempt.current += 1;
    setSending(false);
    setOpen(null);
  };
  const show = (picked: PickedText | null) => {
    session.fire({ type: 'saveNow' });
    setFailure(null);
    setTarget(picked);
    setOpen(running ? 'progress' : 'form');
  };

  const send = async (agent: Review['agent']) => {
    if (noteId === undefined) return;
    attempt.current += 1;
    const mine = attempt.current;
    const wanted = () => attempt.current === mine;
    const options = { context: { writer } };
    setSending(true);
    setFailure(null);
    const asked = await askReview({
      target,
      save: () => settlePendingSaves(noteId),
      wanted,
      draft: () => {
        const { state, body } = session;
        if (state.note.id === null || state.status.kind !== 'idle' || waitingToSave(state)) {
          return null;
        }
        const text = body.view?.state.doc.toString() ?? state.draft.markdown;
        return { version: state.note.version, text };
      },
      start: (version, scope) =>
        safe(
          browserApi.reviews.start(
            {
              params: { id: noteId },
              headers: { 'if-match': `"${version}"` },
              body: {
                agent,
                focus: request.focus,
                instruction: request.instruction.trim() || null,
                scope,
              },
            },
            options,
          ),
        ),
    });
    if (asked === null) return;
    const started = typeof asked === 'object' ? asked.data : undefined;
    const cancel = (reviewId: string) =>
      browserApi.reviews.cancel({ id: noteId, reviewId }, options);
    if (!wanted()) {
      // 応答を待つ間に閉じた。まだ PC には渡していないので、渡さずに取り消す
      if (started) await safe(cancel(started.review.id));
      return;
    }
    setSending(false);
    if (typeof asked === 'string') {
      setFailure({ message: t(asked) });
      return;
    }
    if (started === undefined) {
      const { error } = asked;
      if (isDefinedError(error) && error.code === 'CONFLICT') {
        // ほかの画面か AI が先に書いた。合わせてから、何を頼むかを見直してもらう
        session.fire(lookedEvent(session.state.note, error.data.current, writer));
        setFailure({ message: t('changed') });
        return;
      }
      setFailure(
        requestFailure(error, t('unsettled'), (refusal) => {
          const code = REFUSED.find((known) => known === refusal.code);
          return code ? t(`refused.${code}`) : errorText(refusal);
        }),
      );
      return;
    }
    const { review, secret } = started;
    take(review);
    setOpen(null);
    const why = await handOver({
      ask: () => askExtension({ type: 'review', reviewId: review.id, secret }),
      cancel: () => cancel(review.id),
    });
    if (why !== null) setTrouble({ id: review.id, trouble: why });
    void reread();
  };

  const stop = async (reviewId: string) => {
    if (noteId === undefined) return;
    setSending(true);
    setFailure(null);
    // 取り消しが届かなくても、PC の AI は止める
    void askExtension({ type: 'stop', reviewId });
    const { error, data } = await safe(
      browserApi.reviews.cancel({ id: noteId, reviewId }, { context: { writer } }),
    );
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
    /** 結果が届いた依頼の ID。変わったら、修正提案の一覧を読み直す */
    arrived: followed?.review.state.kind === 'done' ? followed.review.id : null,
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
            // 失敗した依頼をやり直すときは、対象を変えない。選んだ文だけのつもりで、全文を頼ませないため
            if (next) show(outcome?.kind === 'failed' ? target : null);
            else close();
          }}
        >
          <DialogTextTrigger
            className={`${actionButton} data-disabled:cursor-default data-disabled:opacity-60`}
            // 食い違いのわけを出して閉じたときに、フォーカスを失わない
            focusableWhenDisabled
            disabled={disabled || kind === 'conflict'}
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
                request={request}
                onChange={setRequest}
                sending={sending}
                onSend={(agent) => void send(agent)}
              >
                {followed && outcome?.kind === 'failed' && !sending && !failure && (
                  <WhyFailed why={outcome.why} agent={followed.review.agent} />
                )}
                {notice}
                {note && hasSecretWarning(note.secrets) && (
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
      </>
    ),
  };
}

/** 頼む内容を決める欄。頼む AI は、開くたびに、PC に入っているものを連携プログラムに聞く */
function ReviewForm({
  target,
  request,
  onChange,
  sending,
  onSend,
  children,
}: {
  target: PickedText | null;
  request: Request;
  onChange: (request: Request) => void;
  sending: boolean;
  onSend: (agent: Review['agent']) => void;
  children: ReactNode;
}) {
  const t = useTranslations('Review');
  const tc = useTranslations('Suggestions');
  const form = useId();
  const check = useCheck(
    useCallback(async () => ({ value: await askExtension({ type: 'agents' }) }), []),
  );
  const answer = check?.kind === 'ready' ? check.value : undefined;
  const installed = answer?.ok
    ? answer.agents.filter(({ installed }) => installed).map(({ agent }) => agent)
    : [];
  const preferred = answer?.ok ? answer.preferred : null;
  const agent =
    [request.agent, preferred].find((agent) => agent !== null && installed.includes(agent)) ??
    installed[0];
  const ready = agent !== undefined && !sending;
  const unavailable =
    answer === null || check?.kind === 'failed'
      ? 'no_answer'
      : answer?.ok === false
        ? answer.trouble
        : answer?.ok && agent === undefined
          ? 'no_agent'
          : null;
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
          <p className="m-0">{t('whole')}</p>
        ) : (
          <div className="grid gap-1">
            <span>{t('picked')}</span>
            <p className="wrap-anywhere m-0 max-h-40 overflow-y-auto whitespace-pre-wrap rounded-control bg-subtle-bg px-3 py-2">
              {target.text}
            </p>
          </div>
        )}
        {unavailable ? (
          <WhyFailed why={unavailable} />
        ) : (
          <>
            <fieldset className="m-0 grid min-w-0 gap-1 border-0 p-0" disabled={sending}>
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

type Why = Extract<ReviewOutcome, { kind: 'failed' }>['why'] | 'no_answer' | 'no_agent';

/** 導入の手順を見直せば直るわけ */
const SETUP: readonly Why[] = [
  'host_missing',
  'host_outdated',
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

/** 拡張が、このサイトで使えるか。編集画面を開いたまま入れることもあるので、画面に戻ったときにも聞く */
function useExtension(): boolean {
  const [installed, setInstalled] = useState(false);
  useEffect(() => {
    if (installed) return;
    const look = async () => {
      const answer = await askExtension({ type: 'hello' });
      if (answer?.ok) setInstalled(true);
    };
    void look();
    window.addEventListener('focus', look);
    return () => window.removeEventListener('focus', look);
  }, [installed]);
  return installed;
}

/** このノートで頼んだ、いちばん新しいレビュー。ほかの画面から頼んだものも分かるよう、画面に戻ったときにも読む。読めなければ、次に読むときに任せる */
function useLatestReview(id: string | undefined, writer: string) {
  const [followed, setFollowed] = useState<FollowedReview | null>(null);
  const take = useCallback((review: Review) => {
    const time = Date.now();
    setFollowed((now) => followReview(now, review, time));
  }, []);
  const reread = useCallback(async () => {
    if (id === undefined) return;
    const { data } = await safe(browserApi.reviews.latest({ id }, { context: { writer } }));
    if (data?.review) take(data.review);
  }, [id, writer, take]);
  useEffect(() => {
    void reread();
    window.addEventListener('focus', reread);
    return () => window.removeEventListener('focus', reread);
  }, [reread]);
  return { followed, take, reread };
}
