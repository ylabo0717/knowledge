'use client';

import { PICKED_NOTES_MAX } from '@knowledge/contract';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useId, useRef, useState } from 'react';
import { Button } from '../../../components/ui/button';
import { PinIcon } from '../../../components/ui/icons';
import { Toggle } from '../../../components/ui/toggle';
import { browserApi, type NoteSummary } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { userPath } from '../../../lib/note-display';
import { useServerValue } from '../../../lib/server-value';
import { useNoteWords } from '../../../lib/use-note-words';
import { FailureMessage } from '../../failure-message';
import { actions, describedAction, describedActionGuide, textLink } from '../../styles';

/**
 * 持ち主が、このノートを自分のページの「まず読んでほしいノート」に選ぶ・外すボタン。
 * 選び直しは全体を置き換えるので、押したときのいまの並びを取り直してから、このノートだけを足すか外す
 */
export function PickNoteButton({
  id,
  handle,
  initial,
}: {
  id: string;
  /** 持ち主のユーザー名 */
  handle: string;
  initial: boolean;
}) {
  const t = useTranslations('PickNote');
  const errorMessage = useApiErrorMessage();
  const router = useRouter();
  const [picked, setPicked] = useServerValue(initial);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { displayTitle } = useNoteWords();
  const guideId = useId();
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
        setPicked(true);
        router.refresh();
        return;
      }
      const others = pickedNotes.map((note) => note.id).filter((noteId) => noteId !== id);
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
      const saved = await browserApi.me.pickNotes({ noteIds });
      cancel();
      // 選んだ状態は、押したときではなく API が返した並びから出す
      setPicked(saved.pickedNotes.some((note) => note.id === id));
      // 「戻る」で自分のページに来たときに、選ぶ前の並びを残さない
      router.refresh();
    } catch (e) {
      setError(errorMessage(e, t(picked ? 'removeFailed' : 'failed')));
    } finally {
      setPending(false);
    }
  };

  return (
    <div className={describedAction}>
      <Toggle
        ref={trigger}
        tone="accent"
        pressed={picked}
        onPressedChange={() => toggle()}
        disabled={pending || choices.length > 0}
        aria-describedby={guideId}
        data-agent-confirm={t('agent')}
      >
        <PinIcon className={picked ? 'fill-current' : undefined} />
        {t('pick')}
      </Toggle>
      <p className={describedActionGuide}>
        <span id={guideId}>{t('guide', { count: PICKED_NOTES_MAX })}</span>{' '}
        {picked && (
          <Link href={userPath(handle)} className={`${textLink} inline-block`}>
            {t('page')}
          </Link>
        )}
      </p>
      {choices.length > 0 && (
        <fieldset className="col-span-full my-3 grid justify-items-start gap-2">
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
        <p role="alert" className="col-span-full m-0 text-danger">
          <FailureMessage>{error}</FailureMessage>{' '}
          <Link href={userPath(handle)} className={textLink}>
            {t('page')}
          </Link>
        </p>
      )}
    </div>
  );
}
