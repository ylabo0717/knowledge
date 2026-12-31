'use client';

import { PICKED_NOTES_MAX } from '@knowledge/contract';
import { isDefinedError, safe } from '@orpc/client';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { PinIcon } from '../../../components/ui/icons';
import { Toggle } from '../../../components/ui/toggle';
import { Tooltip } from '../../../components/ui/tooltip';
import { browserApi, type NoteSummary } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { userPath } from '../../../lib/note-display';
import { useNoteWords } from '../../../lib/use-note-words';
import { FailureMessage } from '../../failure-message';
import { actions, textLink } from '../../styles';

/**
 * 持ち主が、このノートを自分のページの「まず読んでほしいノート」に選ぶ・外すボタン。
 * 選び直しは全体を置き換えるので、押したときのいまの並びを取り直してから、このノートだけを足すか外す
 */
export function PickNoteButton({
  id,
  handle,
  picked,
  onChange,
}: {
  id: string;
  /** 持ち主のユーザー名 */
  handle: string;
  picked: boolean;
  /** 確定した、選んでいるかを知らせる */
  onChange: (picked: boolean) => void;
}) {
  const t = useTranslations('PickNote');
  const errorMessage = useApiErrorMessage();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { displayTitle } = useNoteWords();
  const trigger = useRef<HTMLButtonElement>(null);
  const [choices, setChoices] = useState<NoteSummary[]>([]);
  const [remove, setRemove] = useState<string | null>(null);
  const cancel = () => {
    if (choices.length > 0) trigger.current?.focus();
    setChoices([]);
    setRemove(null);
    setError(null);
  };
  const toggle = async (replace: string | null = null) => {
    setPending(true);
    setError(null);
    try {
      const { pickedNotes } = await browserApi.users.get({ handle });
      if (replace !== null && pickedNotes.some((note) => note.id === id)) {
        cancel();
        onChange(true);
        return;
      }
      const baseNoteIds = pickedNotes.map((note) => note.id);
      if (replace === null && baseNoteIds.includes(id) !== picked) {
        onChange(!picked);
        return;
      }
      const others = baseNoteIds.filter((noteId) => noteId !== id);
      if (
        replace !== null &&
        (pickedNotes.length !== choices.length ||
          pickedNotes.some((note, i) => note.id !== choices[i]?.id))
      ) {
        cancel();
        setError(t('changed'));
        return;
      }
      if (!picked && replace === null && others.length >= PICKED_NOTES_MAX) {
        setChoices(pickedNotes);
        return;
      }
      const noteIds =
        replace !== null
          ? others.map((other) => (other === replace ? id : other))
          : picked
            ? others
            : [...others, id];
      const result = await safe(browserApi.me.pickNotes({ noteIds, baseNoteIds }));
      if (isDefinedError(result.error) && result.error.code === 'CONFLICT') {
        cancel();
        setError(t('changed'));
        return;
      }
      if (result.error !== null) throw result.error;
      const saved = result.data;
      cancel();
      // 選んだ状態は、押したときではなく API が返した並びから出す
      onChange(saved.pickedNotes.some((note) => note.id === id));
    } catch (e) {
      setError(errorMessage(e, t(picked ? 'removeFailed' : 'failed')));
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <Tooltip
        tip={t('guide', { count: PICKED_NOTES_MAX })}
        trigger={
          <Toggle
            ref={trigger}
            tone="accent"
            size="small"
            pressed={picked}
            onPressedChange={() => toggle()}
            disabled={pending || choices.length > 0}
            data-agent-confirm={t('agent')}
          >
            <PinIcon className={picked ? 'fill-current' : undefined} />
            {t('pick')}
          </Toggle>
        }
      />
      {choices.length > 0 && (
        <fieldset className="order-last my-3 grid basis-full justify-items-start gap-2">
          <legend className="mb-2">{t('full', { count: PICKED_NOTES_MAX })}</legend>
          {choices.map((note) => (
            <Toggle
              key={note.id}
              pressed={remove === note.id}
              onPressedChange={() => setRemove(note.id)}
              disabled={pending}
            >
              <span className="whitespace-normal wrap-anywhere">
                #{note.number} {displayTitle(note.title)}
              </span>
            </Toggle>
          ))}
          <div className={actions}>
            <Button
              type="button"
              disabled={pending || remove === null}
              onClick={() => toggle(remove)}
              data-agent-confirm={t('agent')}
            >
              {t('replace')}
            </Button>
            <Button type="button" disabled={pending} onClick={cancel}>
              {t('cancel')}
            </Button>
          </div>
        </fieldset>
      )}
      {error !== null && (
        <p role="alert" className="order-last m-0 basis-full text-danger">
          <FailureMessage>{error}</FailureMessage>{' '}
          <Link href={userPath(handle)} className={textLink}>
            {t('page')}
          </Link>
        </p>
      )}
    </>
  );
}
