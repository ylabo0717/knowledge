'use client';

import { RELATION_EVIDENCE_MAX_LENGTH } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTextTrigger,
  DialogTitle,
} from '../../components/ui/dialog';
import { LinkIcon, PlusIcon } from '../../components/ui/icons';
import { browserApi, type DraftRelation } from '../../lib/api';
import {
  type AutosaveEvent,
  type AutosaveState,
  additionFailed,
  canChangeRelations,
  createdNote,
  removalFailed,
} from '../../lib/autosave';
import { wholeChars } from '../../lib/body-quote';
import { typedLabel } from '../../lib/connection-display';
import { useCheck } from '../../lib/use-check';
import { useNoteWords } from '../../lib/use-note-words';
import { actionButton, actions, alert, hint } from '../styles';
import { ReceivedRelation } from './[id]/received-relation';
import { isUnseen, useRelationText } from './draft-relations';
import { useDraftRelations } from './publish-dialog';
import { RelationForm, type RelationInput, relationOf } from './relation-form';

/**
 * 書く画面で、下書きに付いているほかのノートとの関係を確かめて、付け、外すダイアログ。まだ作っていないノートでは、開くボタンも出さない。
 * 根拠の文は、いまの下書きと相手の公開中の版にあるかを照らして出すので、開いたときに保存していない入力を保存する。
 * 変えるのは下書きだけで、公開するまで読者の見え方は変わらない。変更は保存と同じ枠で送る（lib/autosave.ts の changeRelations）。
 * 保存に失敗したか、ほかの画面で書かれていたら、わけと次の操作を画面に出すので、ダイアログは閉じる。
 * 付ける関係の書きかけは、閉じても残す（根拠の文を本文から写すために閉じることがある）。
 * ほかのノートが付けた関係のうち、持ち主がこのノートから外したものも、ここで元に戻せる。こちらは下書きではないので、すぐ読者に見える
 */
export function NoteRelations({
  state,
  disabled,
  fire,
  selectedText,
}: {
  state: AutosaveState;
  disabled: boolean;
  fire: (event: AutosaveEvent) => void;
  /** 本文で選んでいる文。付ける関係の根拠の初めの値にする */
  selectedText: () => string;
}) {
  const t = useTranslations('Relations');
  const [open, setOpen] = useState(false);
  const { relationIds } = state.target;
  const { kind } = state.status;
  if (open && (disabled || kind === 'error' || kind === 'conflict')) setOpen(false);
  const notRemoved = removalFailed(state) && t('removeFailed');
  const { relationToAdd } = state;
  const [input, setInput] = useState<RelationInput | null>(null);
  // 送った書きかけが付いたか、やめたので、消して一覧に戻す。送ったあとに書き直したものと、画面が作り直されたあとに書いたものは残す
  const [sent, setSent] = useState<RelationInput | null>(null);
  if (sent && relationToAdd === undefined) {
    setSent(null);
    if (input === sent) setInput(null);
  }
  const notAdded = additionFailed(state) && (relationToAdd?.refused ?? t('addFailed'));
  const outcome = notRemoved || notAdded;
  // 書いている間は、その関係のことだけを知らせる
  const told = input ? notAdded : outcome;
  const form = useId();
  const noteId = state.note.id;
  if (noteId === null) return null;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) fire({ type: 'saveNow' });
        setOpen(next);
      }}
    >
      <DialogTextTrigger
        className={`${actionButton} data-disabled:cursor-default data-disabled:opacity-60`}
        // 食い違いのわけを出して閉じたときに、フォーカスを失わない
        focusableWhenDisabled
        disabled={disabled || kind === 'conflict'}
      >
        <LinkIcon />
        {t('open', { count: relationIds.length })}
      </DialogTextTrigger>
      {outcome && !open && (
        <p role="alert" className="m-0 text-danger">
          {outcome}
        </p>
      )}
      <DialogContent>
        <DialogTitle>{t(input ? 'add' : 'title')}</DialogTitle>
        {/* ダイアログで縮むのは真ん中の 1 段だけなので、知らせと一覧を 1 段にまとめ、一覧だけをスクロールさせる */}
        <div className="flex min-h-0 flex-col gap-3">
          {told && (
            <p role="alert" className={`m-0 shrink-0 ${alert}`}>
              {told}
            </p>
          )}
          {input && (
            <RelationForm
              id={form}
              noteId={noteId}
              input={input}
              onChange={setInput}
              onSubmit={() => {
                const relation = relationOf(input);
                if (relation && canChangeRelations(state)) {
                  fire({ type: 'addRelation', relation });
                  setSent(input);
                }
              }}
            />
          )}
          {/* 付けるフォームに替えて戻っても、元に戻した関係が一覧から消えないよう、読んだ一覧は残して隠す */}
          <div
            className={`${input ? 'hidden' : 'grid'} min-h-0 content-start gap-6 overflow-y-auto overscroll-contain`}
          >
            {!input && <RelationList state={state} fire={fire} />}
            <HiddenRelations noteId={noteId} />
          </div>
        </div>
        {input ? (
          <div className={`${actions} justify-end`}>
            <Button
              onClick={() => {
                setInput(null);
                fire({ type: 'additionDropped' });
              }}
            >
              {t('cancel')}
            </Button>
            <Button
              type="submit"
              form={form}
              tone="primary"
              disabled={input.note === null || !canChangeRelations(state)}
            >
              {t('apply')}
            </Button>
          </div>
        ) : (
          <div className={`${actions} justify-between`}>
            <Button
              onClick={() => {
                // 画面が作り直されて書きかけがなくなり、付けられなかったわけだけが残っていた。新しく書く関係のことではない
                if (notAdded) fire({ type: 'additionDropped' });
                setInput({
                  note: null,
                  kind: 'supplements',
                  condition: '',
                  // 行ごと選ぶと、後ろの改行も入る。長さで切って半分になった絵文字は送れないので落とす
                  here: wholeChars(selectedText().trim().slice(0, RELATION_EVIDENCE_MAX_LENGTH)),
                  other: '',
                });
              }}
            >
              <PlusIcon />
              {t('add')}
            </Button>
            <DialogClose>{t('close')}</DialogClose>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function RelationList({
  state,
  fire,
}: {
  state: AutosaveState;
  fire: (event: AutosaveEvent) => void;
}) {
  const t = useTranslations('Relations');
  const relationText = useRelationText();
  const { relationIds } = state.target;
  const read = useDraftRelations(createdNote(state), relationIds);
  // 外したあとの読み直しを待つ間も、残りの一覧を見せておく。画面を開いたあとにほかで付いた関係は relationIds にまだないので、
  // relationIds にないだけでは隠さず、読んだときの relationIds（ids）にあって、なくなったものだけを除く
  const [shown, setShown] = useState<{
    relations: readonly DraftRelation[];
    ids: readonly string[];
  } | null>(null);
  if (read?.kind === 'ready' && read.value !== shown?.relations)
    setShown({ relations: read.value, ids: relationIds });
  const count = relationIds.length;
  const rows =
    count === 0
      ? []
      : shown?.relations.filter(({ id }) => relationIds.includes(id) || !shown.ids.includes(id));

  // 外すと押したボタンが消えるので、次の「外す」に、なければ前の「外す」か一覧にフォーカスを移す
  const root = useRef<HTMLDivElement>(null);
  const removed = useRef(-1);
  // biome-ignore lint/correctness/useExhaustiveDependencies: 外れて件数が変わったときに移す
  useEffect(() => {
    const buttons = root.current?.querySelectorAll('button') ?? [];
    (buttons[Math.min(removed.current, buttons.length - 1)] ?? root.current)?.focus();
  }, [count]);

  const gone = ({ found }: { found: boolean }) => (found ? undefined : t('lost'));
  return (
    <div ref={root} tabIndex={-1}>
      {read?.kind === 'failed' ? (
        <div role="alert" className={alert}>
          <p className="mt-0 mb-2">{t('failed')}</p>
          <Button onClick={read.retry}>{t('retry')}</Button>
        </div>
      ) : rows === undefined ? (
        <p role="status" className={`m-0 ${hint}`}>
          {t('loading')}
        </p>
      ) : rows.length === 0 ? (
        <p className="m-0">{t('none')}</p>
      ) : (
        <ul className="m-0 grid list-none gap-5 p-0">
          {rows.map((relation, index) => {
            const { id, source, target } = relation;
            const text = relationText(relation);
            return (
              <li
                key={id}
                className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-3 gap-y-1"
              >
                <p className="wrap-anywhere m-0 self-center font-semibold">{text}</p>
                <Button
                  size="small"
                  aria-label={t('remove', { relation: text })}
                  disabled={!canChangeRelations(state)}
                  onClick={() => {
                    removed.current = index;
                    fire({ type: 'removeRelation', id });
                  }}
                >
                  {t('removeShort')}
                </Button>
                <dl className="col-span-2 m-0 grid gap-1 text-meta">
                  <Evidence name={t('here')} evidence={source.evidence} lost={gone(source)} />
                  {target && (
                    <Evidence name={t('other')} evidence={target.evidence} lost={gone(target)} />
                  )}
                </dl>
                {isUnseen(relation) && (
                  <p className="col-span-2 m-0 text-meta text-danger">{t('unseen')}</p>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * ほかのノートが付けた関係のうち、このノートから外してあるもの。付いている関係とは別に、開いたときに 1 度だけ読む。
 * 付いている関係を変えても読み直さないので、元に戻した関係も一覧に残り、押し間違えたらその場でまた外せる。
 * 題と種類が同じものも見分けられるよう、書いた人と、両方のノートの根拠の文を添える
 */
function HiddenRelations({ noteId }: { noteId: string }) {
  const t = useTranslations('Relations');
  const tConnections = useTranslations('Connections');
  const { displayTitle, authorName } = useNoteWords();
  const heading = useId();
  const read = useCheck(
    useCallback(
      async () => ({
        value: (await browserApi.notes.listHiddenRelations({ id: noteId })).relations,
      }),
      [noteId],
    ),
  );
  if (read?.kind === 'failed')
    return (
      <div role="alert" className={alert}>
        <p className="mt-0 mb-2">{t('removedFailed')}</p>
        <Button onClick={read.retry}>{t('retry')}</Button>
      </div>
    );
  // ほとんどのノートでは何も出さないので、読み込み中は目に見せず、読み上げだけで伝える
  if (read?.kind !== 'ready')
    return (
      <p role="status" className="sr-only">
        {t('loading')}
      </p>
    );
  if (read.value.length === 0) return null;
  const gone = ({ found }: { found: boolean }) => (found ? undefined : t('removedLost'));
  return (
    <section aria-labelledby={heading} className="grid gap-3 border-t border-t-border pt-4">
      <h3 id={heading} className="m-0 text-meta font-bold text-muted">
        {t('removedHere')}
      </h3>
      <ul className="m-0 grid list-none gap-4 p-0">
        {read.value.map(({ id, kind, condition, note, source, target }) => (
          <li key={id} className="grid gap-1">
            <a
              href={`/notes/${encodeURIComponent(note.id)}`}
              target="_blank"
              rel="noopener"
              className="w-fit wrap-anywhere font-semibold"
            >
              {displayTitle(note.title)}
            </a>
            <p className="wrap-anywhere m-0 text-meta text-muted">{authorName(note.author)}</p>
            <p className="wrap-anywhere m-0 text-meta">
              {typedLabel({ kind, condition, direction: 'incoming' }, 'note', tConnections)}
            </p>
            <dl className="m-0 grid gap-1 text-meta">
              <Evidence name={t('here')} evidence={target.evidence} lost={gone(target)} />
              <Evidence name={t('other')} evidence={source.evidence} lost={gone(source)} />
            </dl>
            {!(source.found && target.found) && (
              <p className="m-0 text-meta text-danger">{t('removedUnseen')}</p>
            )}
            <ReceivedRelation id={noteId} relationId={id} initiallyHidden />
          </li>
        ))}
      </ul>
    </section>
  );
}

/** 関係の根拠の文。いまはその文がなければ、そのことの知らせ（lost）も出す */
export function Evidence({
  name,
  evidence,
  lost,
}: {
  name: string;
  evidence: string;
  lost?: string;
}) {
  const t = useTranslations('Relations');
  return (
    <div>
      <dt className="text-muted">{name}</dt>
      <dd className="wrap-anywhere m-0">
        {t('evidence', { evidence })}
        {lost && <span className="block text-danger">{lost}</span>}
      </dd>
    </div>
  );
}
