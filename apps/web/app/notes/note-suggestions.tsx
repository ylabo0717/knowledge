'use client';

import { SUGGESTION_REASON_MAX_LENGTH } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTextTrigger,
  DialogTitle,
} from '../../components/ui/dialog';
import { Field, FieldLabel } from '../../components/ui/field';
import { CompareIcon, LinkIcon } from '../../components/ui/icons';
import { Textarea } from '../../components/ui/textarea';
import { browserApi, type ListedSuggestion } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-error-message';
import {
  type AutosaveEvent,
  type AutosaveState,
  canApplySuggestion,
  createdNote,
  type PlacedSuggestion,
  suggestionFailure,
} from '../../lib/autosave';
import { lookedEvent } from '../../lib/co-editing';
import {
  aroundOriginal,
  type ContentOf,
  type DecidedSuggestion,
  evidenceUrl,
  groupOf,
  REVIEW_AGENT_NAMES,
  type SuggestionGroup,
  type SuggestionOutcome,
  type SuggestionRow,
  suggestionRows,
} from '../../lib/edit-suggestions';
import { rememberWrite } from '../../lib/own-writes';
import { requestFailure } from '../../lib/request-failure';
import { sectionLinkPath } from '../../lib/section-link';
import { useCheck } from '../../lib/use-check';
import { useNoteWords } from '../../lib/use-note-words';
import { Failure, FailureMessage } from '../failure-message';
import { CopyButton } from '../settings/tokens/copy-button';
import { actionButton, actions, alert, badge, hint, outdatedBadge, textLink } from '../styles';
import { SectionRetry } from './[id]/section';
import { useRelationText } from './draft-relations';
import { Evidence } from './note-relations';
import { Decided, RemarkText, suggestionList, TextChange } from './suggestion-parts';

/** 下書きに入れずに閉じる操作の、途中と失敗 */
type Closing = 'sending' | { message: string; loginRequired: boolean };

/** 提案のまとまりごとに、開くボタンとダイアログを分ける。本文の前後を見比べることと、2 つのノートの関係を確かめることは、別の作業になる */
const KINDS = [
  { kind: 'text', Icon: CompareIcon },
  { kind: 'relation', Icon: LinkIcon },
] as const satisfies { kind: SuggestionGroup; Icon: unknown }[];

/** 下書きを変えないので、保存の枠を通さずに送る決め方 */
type DirectOutcome = Exclude<SuggestionOutcome, 'applied'>;

/**
 * 書く画面で、下書きへの提案を 1 件ずつ確かめて、下書きに入れるか見送るかを決めるダイアログ。決めていないものがなければ、開くボタンも出さない。
 * 直す所は保存した下書きと照らして決まるので、開いたときに保存していない入力を保存する。
 * 反映は保存と同じ枠で送る（lib/autosave.ts の applySuggestion）。見送り・対応済み・自分が送った案の取り下げは、下書きもバージョン番号も変えないので、ここから直に送る。
 * 保存に失敗したか、ほかの画面で書かれていたら、わけと次の操作を画面に出すので、ダイアログは閉じる
 */
export function NoteSuggestions({
  state,
  writer,
  disabled,
  uploading,
  arrived,
  fire,
  finalFocus,
}: {
  state: AutosaveState;
  /** 書いている人のユーザー ID */
  writer: string;
  disabled: boolean;
  /** 添付を送っている間は、終わると本文に入るので、反映と競わせない */
  uploading: boolean;
  /** 結果が届いた AI レビューの ID。変わったら、足された提案を読む */
  arrived: string | null;
  fire: (event: AutosaveEvent) => void;
  /** 決めていない提案がなくなって開くボタンが消えたときに、フォーカスを移す所 */
  finalFocus: () => HTMLElement | null | undefined;
}) {
  const t = useTranslations('Suggestions');
  const errorText = useApiErrorText();
  const [open, setOpen] = useState<SuggestionGroup | null>(null);
  const [opening, setOpening] = useState(0);
  const [decided, setDecided] = useState<readonly DecidedSuggestion[]>([]);
  const [closing, setClosing] = useState<Readonly<Record<string, Closing>>>({});
  /** 読者の案を見送るときの返事の書きかけ。返事の欄を開いている案だけにある。ダイアログを閉じても残す */
  const [replies, setReplies] = useState<
    Readonly<Record<string, { suggestion: ListedSuggestion; text: string }>>
  >({});
  const { kind } = state.status;
  if (open !== null && (disabled || kind === 'error' || kind === 'conflict')) setOpen(null);

  const note = createdNote(state);
  const last = state.lastSuggestion;
  const { list, failed, reread } = useSuggestionList(
    note?.id,
    writer,
    opening,
    arrived,
    open !== null && kind === 'saving',
  );

  // ほかの画面か AI が下書きを書いていて、一覧のほうが新しい。この画面はほかの人と交代で書くノートしか読み直さないので、合わせないと、
  // どの提案も反映できず、そのわけも出ない。保存していない入力があれば、開いたときの保存が食い違いとして選ばせる
  const behind =
    open !== null &&
    list !== null &&
    note !== null &&
    kind === 'idle' &&
    list.version > note.version;
  /** 合わせる下書きを読めなかった。反映できないわけが分かるよう、一覧を読めなかったときと同じに知らせる */
  const [unread, setUnread] = useState(false);
  const catchUp = useEffectEvent(async () => {
    if (note === null || list === null) return;
    setUnread(false);
    const { error, data } = await safe(browserApi.notes.getDraft({ id: note.id }));
    if (error !== null) {
      setUnread(true);
      return;
    }
    fire(lookedEvent(state.note, data, writer));
    // 一覧のあとにも書かれていた。直す所は下書きごとに決まるので、一覧も合わせる
    if (data.version > list.version) reread();
  });
  // biome-ignore lint/correctness/useExhaustiveDependencies: 一覧を読み直しても、読んだ下書きに合わせても、まだ古ければ、もう一度合わせる
  useEffect(() => {
    if (behind) void catchUp();
  }, [behind, list, note?.version]);

  const decide = (suggestion: ListedSuggestion, outcome: SuggestionOutcome) =>
    setDecided((rows) => [...rows, { suggestion, outcome, opening }]);
  const served = list?.suggestions ?? [];
  // 返事を書く間にほかで決まると、読み直した一覧から消える。書いた返事ごと消さずに残し、見送ると結果が分かる
  const answering = Object.values(replies).filter(
    ({ suggestion, text }) => text.trim() !== '' && !served.some(({ id }) => id === suggestion.id),
  );
  const listed = [...served, ...answering.map(({ suggestion }) => suggestion)];
  const rows = suggestionRows(listed, decided, opening);
  const applied =
    last?.failure === null &&
    rows.find(({ suggestion, outcome }) => suggestion.id === last.id && outcome === null);
  if (applied) decide(applied.suggestion, 'applied');

  const close = async (suggestion: ListedSuggestion, outcome: DirectOutcome) => {
    if (note === null) return;
    const { id } = suggestion;
    const at = { id: note.id, suggestionId: id };
    const context = { writer };
    const reply = (outcome === 'declined' && replies[id]?.text.trim()) || null;
    setClosing((now) => ({ ...now, [id]: 'sending' }));
    const { origin } = suggestion;
    const { error, data } =
      outcome !== 'withdrawn'
        ? await safe(browserApi.suggestions.close({ ...at, outcome, reply }, { context }))
        : origin.kind === 'peer'
          ? await safe(
              browserApi.peerReviews.withdraw(
                { reviewId: origin.reviewId, suggestionId: id },
                { context },
              ),
            )
          : await safe(browserApi.readerSuggestions.withdraw(at, { context }));
    const settle = (reply: string | null, outcome: SuggestionOutcome) => {
      decide({ ...suggestion, reply }, outcome);
      // 「戻る」で開く読む画面にも、決めていない件数が出ている
      rememberWrite(false);
    };
    if (data?.status === outcome && data.reply === reply) {
      settle(reply, outcome);
    } else if (
      isDefinedError(error) &&
      error.code === 'SUGGESTION_CLOSED' &&
      error.data.suggestion.status !== 'open'
    ) {
      settle(error.data.suggestion.reply, error.data.suggestion.status);
    } else {
      const failure = requestFailure(error, t('unsettled'), errorText);
      setClosing((now) => ({ ...now, [id]: failure }));
    }
  };

  const why = suggestionFailure(state);
  const failure = typeof why === 'string' ? { message: t(why) } : why;
  return (
    <>
      {KINDS.map(({ kind: of, Icon }) => {
        const shown = rows.filter(({ suggestion }) => groupOf(suggestion.content) === of);
        const count = shown.filter(({ outcome }) => outcome === null).length;
        // 断られたあとに一覧を読み直すと、もう閉じていた提案は消える。閉じてほかの種類のほうを開くと、そこにはない。どちらも、わけは一覧の上に出す
        const lost =
          failure !== null && !shown.some(({ suggestion }) => suggestion.id === last?.id);
        return (
          <Dialog
            key={of}
            open={open === of}
            onOpenChange={(next) => {
              if (next) {
                fire({ type: 'saveNow' });
                setOpening((n) => n + 1);
                setClosing({});
              } else fire({ type: 'suggestionNoted' });
              setOpen(next ? of : null);
            }}
          >
            {count > 0 && (
              <DialogTextTrigger
                className={`${actionButton} data-disabled:cursor-default data-disabled:opacity-60`}
                // 食い違いのわけを出して閉じたときに、フォーカスを失わない
                focusableWhenDisabled
                disabled={disabled || kind === 'conflict'}
              >
                <Icon />
                {t(`${of}.open`, { count })}
              </DialogTextTrigger>
            )}
            <DialogContent {...(count === 0 && { finalFocus })}>
              <DialogTitle>{t(`${of}.title`)}</DialogTitle>
              {/* ダイアログで縮むのは真ん中の 1 段だけなので、知らせと一覧を 1 段にまとめ、一覧だけをスクロールさせる */}
              <div className="flex min-h-0 flex-col gap-3">
                {lost && (
                  <p role="alert" className={`m-0 shrink-0 ${alert}`}>
                    <FailureMessage loginRequired={failure.loginRequired}>
                      {failure.message}
                    </FailureMessage>
                  </p>
                )}
                {(failed || (behind && unread)) && (
                  <SectionRetry pending={false} onRetry={failed?.retry ?? reread}>
                    {t(`${of}.failed`)}
                  </SectionRetry>
                )}
                {shown.length > 0 ? (
                  <ul className={suggestionList}>
                    {shown.map((row) => {
                      const { id } = row.suggestion;
                      const closed = closing[id];
                      const applying =
                        state.status.kind === 'saving' && state.status.applying === id;
                      return (
                        <Suggestion
                          key={id}
                          row={row}
                          published={note !== null && note.publishedRevision !== null}
                          busy={applying || closed === 'sending'}
                          failure={
                            typeof closed === 'object' ? closed : last?.id === id ? failure : null
                          }
                          onApply={
                            list !== null && !uploading && canApplySuggestion(state, list.version)
                              ? (fix) => {
                                  setClosing(({ [id]: _, ...rest }) => rest);
                                  fire({
                                    type: 'applySuggestion',
                                    version: list.version,
                                    suggestion: { id, fix },
                                  });
                                }
                              : undefined
                          }
                          onClose={(outcome) => void close(row.suggestion, outcome)}
                          privateNote={note?.visibility === 'private'}
                          reply={replies[id]?.text ?? null}
                          onReply={(text) =>
                            setReplies(({ [id]: _, ...rest }) =>
                              text === null
                                ? rest
                                : { ...rest, [id]: { suggestion: row.suggestion, text } },
                            )
                          }
                        />
                      );
                    })}
                  </ul>
                ) : (
                  !failed && (
                    <p role="status" className={`m-0 ${hint}`}>
                      {list === null ? t('loading') : t(`${of}.none`)}
                    </p>
                  )
                )}
              </div>
              <div className={`${actions} justify-end`}>
                <DialogClose>{t('close')}</DialogClose>
              </div>
            </DialogContent>
          </Dialog>
        );
      })}
      {/* 閉じたあとに断られると、反映した文が本文から消えるので、わけを外にも出す。食い違いなら、その案内に任せる */}
      {failure && open === null && kind !== 'conflict' && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Failure className="m-0" loginRequired={failure.loginRequired}>
            {failure.message}
          </Failure>
          <button
            type="button"
            className={actionButton}
            onClick={() => {
              fire({ type: 'suggestionNoted' });
              finalFocus()?.focus();
            }}
          >
            {t('close')}
          </button>
        </div>
      )}
    </>
  );
}

/**
 * 決めていない提案の一覧。本文の修正と、ほかのノートとの関係が混ざる。AI は書き手がほかのアプリを使っている間に登録するので、画面に戻ったときに読み直す。
 * 開いたとき（opening）と、開いている間の保存か反映が終わったときも読み直す。送っている間（saving）に読むと、終わったあとの読み直しと
 * 2 度になるので待つ。読み直している間と失敗したときは、前の一覧を出しておく
 */
function useSuggestionList(
  id: string | undefined,
  writer: string,
  opening: number,
  arrived: string | null,
  saving: boolean,
) {
  const [reads, setReads] = useState(0);
  useEffect(() => {
    const returned = () => setReads((n) => n + 1);
    window.addEventListener('focus', returned);
    return () => window.removeEventListener('focus', returned);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 画面に戻ったときと、開いたときと、レビューの結果が届いたときと、下書きに合わせたときに読み直す
  const read = useMemo(
    () =>
      id === undefined
        ? null
        : async () => ({
            value: await browserApi.suggestions.list({ id }, { context: { writer } }),
          }),
    [id, writer, reads, opening, arrived],
  );
  const check = useCheck(saving ? null : read);
  const [list, setList] = useState<Awaited<ReturnType<typeof browserApi.suggestions.list>> | null>(
    null,
  );
  if (check?.kind === 'ready' && check.value !== list) setList(check.value);
  return {
    list,
    failed: check?.kind === 'failed' ? check : null,
    reread: () => setReads((n) => n + 1),
  };
}

/** 提案を出した側の名前。人の案は、その人が AI から返したものなら、そう分かるようにする */
function Sender({ origin }: { origin: SuggestionRow['suggestion']['origin'] }) {
  const t = useTranslations('Suggestions');
  const { authorName } = useNoteWords();
  switch (origin.kind) {
    case 'token':
      return t('from', { name: origin.tokenName });
    case 'review':
      return t('from', { name: REVIEW_AGENT_NAMES[origin.agent] });
    case 'reader':
      return authorName(origin);
    case 'peer':
      return origin.byAgent ? t('fromAgentOf', { name: authorName(origin) }) : authorName(origin);
  }
}

/** 提案 1 件。何を、なぜ変えるかと、決める操作。決めたら操作の代わりに結果を出す */
function Suggestion({
  row: { suggestion, outcome },
  published,
  busy,
  failure,
  onApply,
  onClose,
  privateNote,
  reply,
  onReply,
}: {
  row: SuggestionRow;
  published: boolean;
  /** この提案の操作を送っている */
  busy: boolean;
  failure: { message: string; loginRequired?: boolean } | null;
  /** 下書きに入れる。いま入れられなければ undefined */
  onApply: ((fix: PlacedSuggestion['fix']) => void) | undefined;
  onClose: (outcome: DirectOutcome) => void;
  privateNote: boolean;
  /** 見送るときの返事の書きかけ。欄を開いていなければ null */
  reply: string | null;
  onReply: (text: string | null) => void;
}) {
  const t = useTranslations('Suggestions');
  const relationText = useRelationText();
  const { content, reason, category, priority, evidence, origin, state, at, own, relation } =
    suggestion;
  const url = evidence && evidenceUrl(evidence);
  const group = groupOf(content);
  const isText = group === 'text';
  // 本文全体への指摘は、指している文がないので、理由で呼び分ける
  const name =
    content.kind === 'relation'
      ? relationText({ ...content.relation, note: relation?.note ?? null })
      : (content.original ?? reason ?? t('remark'));
  const fix =
    content.kind === 'text' && at !== null
      ? { at, original: content.original, replacement: content.replacement }
      : null;
  // 指摘は state を持たないので、反映の操作が出ない
  const ready = state === 'ready' && (!isText || fix !== null);
  const named = (action: string) => t('of', { action, text: name });
  // 読者と、原稿の確認を頼んだ人には返事を書ける。自分の AI への返事はいらない
  const fromPerson = origin.kind === 'reader' || origin.kind === 'peer';
  const decline = useRef<HTMLButtonElement>(null);
  const replyField = useRef<HTMLTextAreaElement>(null);
  return (
    <li className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="wrap-anywhere m-0 text-body">
          {content.kind === 'text'
            ? content.headingText || t('noHeading')
            : content.kind === 'remark'
              ? t('remark')
              : name}
        </h3>
        {category && <span className={badge}>{t(`category.${category}`)}</span>}
        {priority && <span className={badge}>{t(`priority.${priority}`)}</span>}
        {outcome === null && state === 'needs_review' && (
          <span className={outdatedBadge}>{t('needsReview')}</span>
        )}
      </div>
      {content.kind === 'text' && <TextChange {...content} {...aroundOriginal(content)} />}
      {content.kind === 'remark' && <RemarkText {...content} />}
      {content.kind === 'relation' && <RelationEvidence relation={content.relation} />}
      {outcome === null && relation?.problem && (
        <p className="m-0 text-danger">{t('problem', { reason: relation.problem })}</p>
      )}
      {outcome === null && origin.kind === 'reader' && !own && privateNote && (
        <p className="m-0 text-danger">{t('privateNote')}</p>
      )}
      {reason !== null && <p className="wrap-anywhere m-0">{reason}</p>}
      <p className={`wrap-anywhere m-0 ${hint}`}>
        <Sender origin={origin} />
        {evidence && (
          <span className="block">
            {t('evidence')}
            {url ? (
              <a href={url} target="_blank" rel="noopener" className={textLink}>
                {url}
              </a>
            ) : (
              evidence
            )}
          </span>
        )}
      </p>
      {outcome !== null && (
        <Decided reply={suggestion.reply}>
          {outcome === 'applied'
            ? t(`${group}.applied`, { published: String(published) })
            : t(own && outcome === 'withdrawn' ? 'withdrew' : `outcome.${outcome}`)}
        </Decided>
      )}
      {/* 先に決まっていて、書いた返事が届いていない */}
      {outcome !== null && reply?.trim() && reply.trim() !== suggestion.reply && (
        <Failure className="m-0">{t('replyUnsent')}</Failure>
      )}
      {outcome === null && reply !== null && (
        <Field>
          <FieldLabel>{t('reply')}</FieldLabel>
          <Textarea
            ref={replyField}
            value={reply}
            onValueChange={onReply}
            rows={2}
            maxLength={SUGGESTION_REASON_MAX_LENGTH}
            readOnly={busy}
          />
        </Field>
      )}
      {/* 自分が送った案は、自分では決められない（API が断る）。持ち主の読む画面には「送った修正提案」を出さないので、ここから取り下げられるようにする */}
      {outcome === null && own && (
        <div className={actions} data-agent-confirm={t('withdrawAgent')}>
          <Button
            size="small"
            aria-label={named(t('withdraw'))}
            disabled={busy}
            onClick={() => onClose('withdrawn')}
          >
            {t('withdraw')}
          </Button>
        </div>
      )}
      {outcome === null && !own && (
        <div className={actions} data-agent-confirm={t(`${group}.agent`)}>
          {ready && reply === null && (
            <Button
              size="small"
              aria-label={named(t(`${group}.apply`))}
              disabled={busy || onApply === undefined}
              onClick={() => onApply?.(fix)}
            >
              {t(`${group}.apply`)}
            </Button>
          )}
          {content.kind !== 'relation' && !ready && reply === null && content.replacement && (
            <CopyButton size="small" value={content.replacement} label={named(t('copy'))}>
              {t('copy')}
            </CopyButton>
          )}
          <Button
            ref={decline}
            size="small"
            aria-label={named(t('decline'))}
            disabled={busy}
            onClick={() => {
              if (!fromPerson || reply !== null) return onClose('declined');
              flushSync(() => onReply(''));
              replyField.current?.focus();
            }}
          >
            {t('decline')}
          </Button>
          {isText && reply === null && (
            <Button
              size="small"
              aria-label={named(t('handle'))}
              disabled={busy}
              onClick={() => onClose('handled')}
            >
              {t('handle')}
            </Button>
          )}
          {reply !== null && (
            <Button
              size="small"
              disabled={busy}
              onClick={() => {
                onReply(null);
                decline.current?.focus();
              }}
            >
              {t('cancel')}
            </Button>
          )}
        </div>
      )}
      {failure && outcome === null && !busy && (
        <Failure className="m-0" loginRequired={failure.loginRequired}>
          {failure.message}
        </Failure>
      )}
    </li>
  );
}

/** 関係の根拠の文を、2 つのノートで並べる。相手のノートは、根拠のある節を別のタブで開ける（書きかけを離れない） */
function RelationEvidence({
  relation: { source, target },
}: {
  relation: ContentOf<'relation'>['relation'];
}) {
  const t = useTranslations('Suggestions');
  const tRelations = useTranslations('Relations');
  return (
    <div className="grid gap-2 rounded-control bg-subtle-bg px-3 py-2">
      <dl className="m-0 grid gap-2">
        <Evidence name={tRelations('here')} evidence={source.evidence} />
        <Evidence name={tRelations('other')} evidence={target.evidence} />
      </dl>
      <a
        href={sectionLinkPath(target.noteId, target)}
        target="_blank"
        rel="noopener"
        className={`w-fit text-meta ${textLink}`}
      >
        {t('openOther')}
      </a>
    </div>
  );
}
