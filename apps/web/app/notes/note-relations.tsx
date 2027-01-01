'use client';

import { useTranslations } from 'next-intl';
import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogTextTrigger,
  DialogTitle,
} from '../../components/ui/dialog';
import { LinkIcon } from '../../components/ui/icons';
import type { DraftRelation } from '../../lib/api';
import {
  type AutosaveEvent,
  type AutosaveState,
  canRemoveRelation,
  createdNote,
  removalFailed,
} from '../../lib/autosave';
import { actionButton, actions, alert, hint } from '../styles';
import { isUnseen, useRelationText } from './draft-relations';
import { useDraftRelations } from './publish-dialog';

/**
 * 書く画面で、下書きに付いているほかのノートとの関係を確かめて外すダイアログ。関係がなければ、開くボタンも出さない。
 * 根拠の文は、いまの下書きと相手の公開中の版にあるかを照らして出すので、開いたときに保存していない入力を保存する。
 * 外すのは下書きだけで、公開するまで読者の見え方は変わらない。変更は保存と同じ枠で送る（lib/autosave.ts の removeRelation）。
 * 保存に失敗したか、ほかの画面で書かれていたら、わけと次の操作を画面に出すので、ダイアログは閉じる
 */
export function NoteRelations({
  state,
  disabled,
  fire,
  finalFocus,
}: {
  state: AutosaveState;
  disabled: boolean;
  fire: (event: AutosaveEvent) => void;
  /** 関係がなくなって開くボタンが消えたときに、フォーカスを移す所 */
  finalFocus: () => HTMLElement | null | undefined;
}) {
  const t = useTranslations('Relations');
  const [open, setOpen] = useState(false);
  const { relationIds } = state.target;
  const { kind } = state.status;
  if (open && (disabled || kind === 'error' || kind === 'conflict')) setOpen(false);
  const count = relationIds.length;
  const failed = removalFailed(state);
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) fire({ type: 'saveNow' });
        setOpen(next);
      }}
    >
      {count > 0 && (
        <DialogTextTrigger
          className={`${actionButton} data-disabled:cursor-default data-disabled:opacity-60`}
          // 食い違いのわけを出して閉じたときに、フォーカスを失わない
          focusableWhenDisabled
          disabled={disabled || kind === 'conflict'}
        >
          <LinkIcon />
          {t('open', { count })}
        </DialogTextTrigger>
      )}
      {failed && !open && (
        <p role="alert" className="m-0 text-danger">
          {t('removeFailed')}
        </p>
      )}
      <DialogContent {...(count === 0 && { finalFocus })}>
        <DialogTitle>{t('title')}</DialogTitle>
        {/* ダイアログで縮むのは真ん中の 1 段だけなので、知らせと一覧を 1 段にまとめ、一覧だけをスクロールさせる */}
        <div className="flex min-h-0 flex-col gap-3">
          {failed && (
            <p role="alert" className={`m-0 shrink-0 ${alert}`}>
              {t('removeFailed')}
            </p>
          )}
          <RelationList state={state} fire={fire} />
        </div>
        <div className={`${actions} justify-end`}>
          <DialogClose>{t('close')}</DialogClose>
        </div>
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

  return (
    <div
      ref={root}
      tabIndex={-1}
      className="grid min-h-0 content-start gap-4 overflow-y-auto overscroll-contain"
    >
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
                  disabled={!canRemoveRelation(state)}
                  onClick={() => {
                    removed.current = index;
                    fire({ type: 'removeRelation', id });
                  }}
                >
                  {t('removeShort')}
                </Button>
                <dl className="col-span-2 m-0 grid gap-1 text-meta">
                  <Evidence name={t('here')} {...source} />
                  {target && <Evidence name={t('other')} {...target} />}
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

/** 関係の根拠の文と、いまは本文にないことの知らせ */
function Evidence({ name, evidence, found }: { name: string; evidence: string; found: boolean }) {
  const t = useTranslations('Relations');
  return (
    <div>
      <dt className="text-muted">{name}</dt>
      <dd className="wrap-anywhere m-0">
        {t('evidence', { evidence })}
        {!found && <span className="block text-danger">{t('lost')}</span>}
      </dd>
    </div>
  );
}
