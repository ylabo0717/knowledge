'use client';

import { isDefinedError, safe } from '@orpc/client';
import { useTranslations } from 'next-intl';
import { useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTextTrigger,
  DialogTitle,
} from '../../components/ui/dialog';
import { CompareIcon, LinkIcon } from '../../components/ui/icons';
import { browserApi, type ListedSuggestion } from '../../lib/api';
import { useApiErrorText } from '../../lib/api-error-message';
import {
  type AutosaveEvent,
  type AutosaveState,
  canApplySuggestion,
  createdNote,
  type PlacedSuggestion,
} from '../../lib/autosave';
import { lookedEvent } from '../../lib/co-editing';
import {
  aroundOriginal,
  type DecidedSuggestion,
  evidenceUrl,
  type SuggestionKind,
  type SuggestionOutcome,
  type SuggestionRow,
  suggestionRows,
} from '../../lib/edit-suggestions';
import { requestFailure } from '../../lib/request-failure';
import { sectionLinkPath } from '../../lib/section-link';
import { useCheck } from '../../lib/use-check';
import { Failure, FailureMessage } from '../failure-message';
import { CopyButton } from '../settings/tokens/copy-button';
import { actionButton, actions, alert, badge, hint, outdatedBadge, textLink } from '../styles';
import { SectionRetry } from './[id]/section';
import { useRelationText } from './draft-relations';
import { Evidence } from './note-relations';

type ContentOf<K extends SuggestionKind> = Extract<ListedSuggestion['content'], { kind: K }>;

/** 下書きに入れずに閉じる操作の、途中と失敗 */
type Closing = 'sending' | { message: string; loginRequired: boolean };

/** 提案の種類ごとに、開くボタンとダイアログを分ける。本文の前後を見比べることと、2 つのノートの関係を確かめることは、別の作業になる */
const KINDS = [
  { kind: 'text', Icon: CompareIcon },
  { kind: 'relation', Icon: LinkIcon },
] as const satisfies { kind: SuggestionKind; Icon: unknown }[];

/**
 * 書く画面で、下書きへの提案を 1 件ずつ確かめて、下書きに入れるか見送るかを決めるダイアログ。決めていないものがなければ、開くボタンも出さない。
 * 直す所は保存した下書きと照らして決まるので、開いたときに保存していない入力を保存する。
 * 反映は保存と同じ枠で送る（lib/autosave.ts の applySuggestion）。見送りと対応済みは、下書きもバージョン番号も変えないので、ここから直に送る。
 * 保存に失敗したか、ほかの画面で書かれていたら、わけと次の操作を画面に出すので、ダイアログは閉じる
 */
export function NoteSuggestions({
  state,
  writer,
  disabled,
  uploading,
  fire,
  finalFocus,
}: {
  state: AutosaveState;
  /** 書いている人のユーザー ID */
  writer: string;
  disabled: boolean;
  /** 添付を送っている間は、終わると本文に入るので、反映と競わせない */
  uploading: boolean;
  fire: (event: AutosaveEvent) => void;
  /** 決めていない提案がなくなって開くボタンが消えたときに、フォーカスを移す所 */
  finalFocus: () => HTMLElement | null | undefined;
}) {
  const t = useTranslations('Suggestions');
  const errorText = useApiErrorText();
  const [open, setOpen] = useState<SuggestionKind | null>(null);
  const [opening, setOpening] = useState(0);
  const [decided, setDecided] = useState<readonly DecidedSuggestion[]>([]);
  const [closing, setClosing] = useState<Readonly<Record<string, Closing>>>({});
  const { kind } = state.status;
  if (open !== null && (disabled || kind === 'error' || kind === 'conflict')) setOpen(null);

  const note = createdNote(state);
  const last = state.lastSuggestion;
  const { list, failed, reread } = useSuggestionList(
    note?.id,
    writer,
    opening,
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
  const listed = list?.suggestions ?? [];
  const rows = suggestionRows(listed, decided, opening);
  const applied =
    last?.failure === null &&
    rows.find(({ suggestion, outcome }) => suggestion.id === last.id && outcome === null);
  if (applied) decide(applied.suggestion, 'applied');

  const close = async (suggestion: ListedSuggestion, outcome: 'declined' | 'handled') => {
    if (note === null) return;
    const { id } = suggestion;
    setClosing((now) => ({ ...now, [id]: 'sending' }));
    const { error } = await safe(
      browserApi.suggestions.close(
        { id: note.id, suggestionId: id, outcome },
        { context: { writer } },
      ),
    );
    if (error === null) decide(suggestion, outcome);
    else if (
      isDefinedError(error) &&
      error.code === 'SUGGESTION_CLOSED' &&
      error.data.suggestion.status !== 'open'
    ) {
      decide(suggestion, error.data.suggestion.status);
    } else {
      const failure = requestFailure(error, t('unsettled'), errorText);
      setClosing((now) => ({ ...now, [id]: failure }));
    }
  };

  const failure = last?.failure === 'kept' ? { message: t('kept') } : (last?.failure ?? null);
  // 断られたあとに一覧を読み直すと、もう閉じていた提案は消えるので、わけは一覧の上に出す
  const lost = failure !== null && !rows.some(({ suggestion }) => suggestion.id === last?.id);
  return (
    <>
      {KINDS.map(({ kind: of, Icon }) => {
        const shown = rows.filter(({ suggestion }) => suggestion.content.kind === of);
        const count = shown.filter(({ outcome }) => outcome === null).length;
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
                  <ul className="m-0 grid min-h-0 list-none grid-cols-[minmax(0,1fr)] content-start gap-6 overflow-y-auto overscroll-contain p-0">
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
                                    suggestion: { id, ...fix },
                                  });
                                }
                              : undefined
                          }
                          onClose={(outcome) => void close(row.suggestion, outcome)}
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
  saving: boolean,
) {
  const [reads, setReads] = useState(0);
  useEffect(() => {
    const returned = () => setReads((n) => n + 1);
    window.addEventListener('focus', returned);
    return () => window.removeEventListener('focus', returned);
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 画面に戻ったときと、開いたときと、下書きに合わせたときに読み直す
  const read = useMemo(
    () =>
      id === undefined
        ? null
        : async () => ({
            value: await browserApi.suggestions.list({ id }, { context: { writer } }),
          }),
    [id, writer, reads, opening],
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

/** 提案を下書きに入れると替わる本文の 1 か所 */
type Fix = Omit<PlacedSuggestion, 'id'>;
/** 関係は本文の外に付く。本文の替わらない反映として、ほかは修正提案と同じに扱う */
const NO_FIX: Fix = { at: 0, original: '', replacement: '' };

/** 提案 1 件。何を、なぜ変えるかと、決める操作。決めたら操作の代わりに結果を出す */
function Suggestion({
  row: { suggestion, outcome },
  published,
  busy,
  failure,
  onApply,
  onClose,
}: {
  row: SuggestionRow;
  published: boolean;
  /** この提案の操作を送っている */
  busy: boolean;
  failure: { message: string; loginRequired?: boolean } | null;
  /** 下書きに入れる。いま入れられなければ undefined */
  onApply: ((fix: Fix) => void) | undefined;
  onClose: (outcome: 'declined' | 'handled') => void;
}) {
  const t = useTranslations('Suggestions');
  const relationText = useRelationText();
  const { content, reason, category, priority, evidence, origin, state, at, relation } = suggestion;
  const url = evidence && evidenceUrl(evidence);
  const { kind } = content;
  const isText = kind === 'text';
  const name = isText
    ? content.original
    : relationText({ ...content.relation, note: relation?.note ?? null });
  const fix = !isText
    ? NO_FIX
    : at !== null && { at, original: content.original, replacement: content.replacement };
  const ready = state === 'ready' && fix;
  const named = (action: string) => t('of', { action, text: name });
  return (
    <li className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="wrap-anywhere m-0 text-body">
          {isText ? content.headingText || t('noHeading') : name}
        </h3>
        {category && <span className={badge}>{t(`category.${category}`)}</span>}
        {priority && <span className={badge}>{t(`priority.${priority}`)}</span>}
        {outcome === null && state === 'needs_review' && (
          <span className={outdatedBadge}>{t('needsReview')}</span>
        )}
      </div>
      {isText ? <TextChange content={content} /> : <RelationEvidence relation={content.relation} />}
      {outcome === null && relation?.problem && (
        <p className="m-0 text-danger">{t('problem', { reason: relation.problem })}</p>
      )}
      <p className="wrap-anywhere m-0">{reason}</p>
      <p className={`wrap-anywhere m-0 ${hint}`}>
        {t('from', { name: origin.tokenName })}
        {evidence && (
          <span className="block">
            {t('evidence')}
            {url ? (
              <a href={url} target="_blank" rel="noopener noreferrer" className={textLink}>
                {url}
              </a>
            ) : (
              evidence
            )}
          </span>
        )}
      </p>
      {outcome === null ? (
        <div className={actions} data-agent-confirm={t(`${kind}.agent`)}>
          {ready && (
            <Button
              size="small"
              aria-label={named(t(`${kind}.apply`))}
              disabled={busy || onApply === undefined}
              onClick={() => onApply?.(ready)}
            >
              {t(`${kind}.apply`)}
            </Button>
          )}
          {isText && !ready && (
            <CopyButton size="small" value={content.replacement} label={named(t('copy'))}>
              {t('copy')}
            </CopyButton>
          )}
          <Button
            size="small"
            aria-label={named(t('decline'))}
            disabled={busy}
            onClick={() => onClose('declined')}
          >
            {t('decline')}
          </Button>
          {isText && (
            <Button
              size="small"
              aria-label={named(t('handle'))}
              disabled={busy}
              onClick={() => onClose('handled')}
            >
              {t('handle')}
            </Button>
          )}
        </div>
      ) : (
        <Decided>
          {outcome === 'applied'
            ? t(`${kind}.applied`, { published: String(published) })
            : t(`outcome.${outcome}`)}
        </Decided>
      )}
      {failure && outcome === null && !busy && (
        <Failure className="m-0" loginRequired={failure.loginRequired}>
          {failure.message}
        </Failure>
      )}
    </li>
  );
}

/** 本文のどこを、どう直すか */
function TextChange({ content }: { content: ContentOf<'text'> }) {
  const t = useTranslations('Suggestions');
  const { before, after } = aroundOriginal(content);
  return (
    <p className="wrap-anywhere m-0 rounded-control bg-subtle-bg px-3 py-2">
      {before}
      <span className="sr-only">{t('before')}</span>
      <del className="bg-danger-bg text-danger">{content.original}</del>
      <span className="sr-only">{t('after')}</span>
      <ins className="bg-added-bg text-added no-underline">{content.replacement}</ins>
      {after}
    </p>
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
        href={
          target.heading === null
            ? `/notes/${encodeURIComponent(target.noteId)}`
            : sectionLinkPath(target.noteId, { ...target, heading: target.heading })
        }
        target="_blank"
        rel="noopener"
        className={`w-fit text-meta ${textLink}`}
      >
        {t('openOther')}
      </a>
    </div>
  );
}

/** 決めた結果。押したボタンと入れ替わるので、フォーカスを受け継いで読み上げる。ほかの提案へ移っていたら、そのまま続けてもらう */
function Decided({ children }: { children: string }) {
  const message = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (document.activeElement === document.body) message.current?.focus();
  }, []);
  return (
    <p ref={message} tabIndex={-1} className="m-0 font-semibold">
      {children}
    </p>
  );
}
