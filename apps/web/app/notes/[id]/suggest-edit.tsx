'use client';

import { SUGGESTION_REASON_MAX_LENGTH, SUGGESTION_TEXT_MAX_LENGTH } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { Dialog, DialogClose, DialogContent, DialogTitle } from '../../../components/ui/dialog';
import { Field, FieldLabel } from '../../../components/ui/field';
import { OneLineTextarea, Textarea } from '../../../components/ui/textarea';
import { browserApi } from '../../../lib/api';
import { useApiErrorText } from '../../../lib/api-error-message';
import type { SuggestedPassage } from '../../../lib/reader-suggestion';
import { requestFailure } from '../../../lib/request-failure';
import { ClientForm } from '../../client-form';
import { Failure } from '../../failure-message';
import { actions, hint } from '../../styles';

/** 修正提案を送る先のノートと、書いている人の ID */
export interface SuggestionTarget {
  noteId: string;
  writer: string;
}

/** 修正提案の書きかけ */
export interface EditInput {
  replacement: string;
  reason: string;
}

/** この画面の言葉で、次にすることまで書く断り。ほかは共通の文（ApiErrors）で出す */
const REFUSED = [
  'REVISION_CHANGED',
  'TEXT_NOT_UNIQUE',
  'ORIGINAL_NOT_PLAIN',
  'REPLACEMENT_NOT_PLAIN',
  'PARAGRAPH_TOO_LONG',
  'TOO_MANY_SUGGESTIONS',
] as const;

type Sending = 'idle' | 'sending' | 'sent' | { message: string; loginRequired: boolean };

/**
 * 読む画面の本文から選んだ 1 か所の文（passage）の直し方を書いて、書き手に送るダイアログ。送っても、下書きも公開中の版も変わらない。
 * 書きかけ（input）は呼ぶ側が持ち、閉じても、送れなくても残す。送っている間は、どの文の結果か分からなくならないよう閉じず、書き足した分だけ届かずに消えないよう書かせない。
 * 本文が公開し直されていたら、最新の本文に読み直してから、もう一度押して送ってもらう。見ていない版に、黙って送り直さない
 */
export function SuggestEdit({
  to: { noteId, writer },
  revision,
  passage,
  input,
  onInput,
  onSent,
  onClose,
  finalFocus,
}: {
  to: SuggestionTarget;
  /** いま出している公開中の版の番号 */
  revision: number;
  passage: SuggestedPassage;
  input: EditInput;
  onInput: (input: EditInput) => void;
  /** 送り終えた。書きかけを捨てる */
  onSent: () => void;
  onClose: () => void;
  finalFocus: () => HTMLElement | null;
}) {
  const t = useTranslations('SuggestEdit');
  const errorText = useApiErrorText();
  const router = useRouter();
  const form = useId();
  const [sending, setSending] = useState<Sending>('idle');
  const { exact, prefix, suffix } = passage;
  const replacement = input.replacement.trim();
  const tooLong = replacement.length > SUGGESTION_TEXT_MAX_LENGTH;
  const ready = replacement !== '' && replacement !== exact && !tooLong && sending !== 'sending';

  const send = async () => {
    if (!ready) return;
    setSending('sending');
    const reason = input.reason.trim() || null;
    const { error, data } = await safe(
      browserApi.readerSuggestions.create(
        { id: noteId, exact, prefix, suffix, revision, replacement, reason },
        { context: { writer } },
      ),
    );
    if (data?.original === exact && data.replacement === replacement) {
      // 同じ直し方を前に送っていると、新しくは預からず、前の案が返る。理由が違うか、もう決められていたら、今回の分は届いていない
      if (data.reason !== reason || data.status !== 'open') {
        setSending({ message: t('alreadySent'), loginRequired: false });
        return;
      }
      setSending('sent');
      onSent();
      // 題の下に「送った修正提案」を出す
      router.refresh();
      return;
    }
    setSending(
      requestFailure(error, t('unsettled'), (refusal) => {
        const code = REFUSED.find((known) => known === refusal.code);
        return code ? t(`refused.${code}`) : errorText(refusal);
      }),
    );
    if (isDefinedError(error) && error.code === 'REVISION_CHANGED') router.refresh();
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && sending !== 'sending') onClose();
      }}
    >
      <DialogContent finalFocus={finalFocus}>
        <DialogTitle>{t('title')}</DialogTitle>
        {sending === 'sent' ? (
          <p role="status" className="m-0">
            {t('sent')}
          </p>
        ) : (
          <ClientForm
            id={form}
            className="-mx-1 grid min-h-0 content-start gap-4 overflow-y-auto overscroll-contain p-1"
            onSubmit={(event) => {
              event.preventDefault();
              void send();
            }}
          >
            <div className="grid gap-1">
              <span>{t('original')}</span>
              <p className="wrap-anywhere m-0 rounded-control bg-subtle-bg px-3 py-2 text-muted">
                {lastLine(prefix)}
                <mark className="bg-accent-soft text-fg">{exact}</mark>
                {firstLine(suffix)}
              </p>
            </div>
            <Field>
              <FieldLabel>{t('replacement')}</FieldLabel>
              <OneLineTextarea
                value={input.replacement}
                onValueChange={(next) => onInput({ ...input, replacement: next })}
                rows={3}
                aria-invalid={tooLong}
                readOnly={sending === 'sending'}
              />
              {tooLong && (
                <Failure className="m-0">
                  {t('tooLong', { max: SUGGESTION_TEXT_MAX_LENGTH })}
                </Failure>
              )}
            </Field>
            <Field>
              <FieldLabel>{t('reason')}</FieldLabel>
              <Textarea
                value={input.reason}
                onValueChange={(reason) => onInput({ ...input, reason })}
                rows={2}
                maxLength={SUGGESTION_REASON_MAX_LENGTH}
                readOnly={sending === 'sending'}
              />
            </Field>
            <p className={`m-0 ${hint}`}>{t('audience')}</p>
            {typeof sending === 'object' && (
              <Failure className="m-0" loginRequired={sending.loginRequired}>
                {sending.message}
              </Failure>
            )}
          </ClientForm>
        )}
        <div className={`${actions} justify-end`}>
          <DialogClose>{t('close')}</DialogClose>
          {sending !== 'sent' && (
            <Button
              tone="primary"
              type="submit"
              form={form}
              disabled={!ready}
              data-agent-confirm={t('agent')}
            >
              {t(sending === 'sending' ? 'sending' : 'send')}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** 選んだ文のある段落の、前後の文字だけを見せる */
const lastLine = (text: string) => text.slice(text.lastIndexOf('\n') + 1);
const firstLine = (text: string) => text.split('\n', 1)[0];
