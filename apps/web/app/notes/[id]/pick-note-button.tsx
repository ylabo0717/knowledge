'use client';

import { PICKED_NOTES_MAX } from '@knowledge/contract';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { PinIcon } from '../../../components/ui/icons';
import { Toggle } from '../../../components/ui/toggle';
import { browserApi } from '../../../lib/api';
import { useApiErrorMessage } from '../../../lib/api-error-message';
import { userPath } from '../../../lib/note-display';
import { useServerValue } from '../../../lib/server-value';
import { FailureMessage } from '../../failure-message';
import { textLink } from '../../styles';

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

  const toggle = async () => {
    setPending(true);
    setError(null);
    try {
      const { pickedNotes } = await browserApi.users.get({ handle });
      const others = pickedNotes.map((note) => note.id).filter((noteId) => noteId !== id);
      if (!picked && others.length >= PICKED_NOTES_MAX) {
        setError(t('full', { count: PICKED_NOTES_MAX }));
        return;
      }
      const saved = await browserApi.me.pickNotes({ noteIds: picked ? others : [...others, id] });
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
    <div>
      <Toggle
        tone="accent"
        pressed={picked}
        onPressedChange={toggle}
        disabled={pending}
        title={t('guide', { count: PICKED_NOTES_MAX })}
        data-agent-confirm={t('agent')}
      >
        <PinIcon className={picked ? 'fill-current' : undefined} />
        {t('pick')}
      </Toggle>
      {error !== null && (
        <p role="alert" className="m-0 text-danger">
          <FailureMessage>{error}</FailureMessage>{' '}
          <Link href={userPath(handle)} className={textLink}>
            {t('page')}
          </Link>
        </p>
      )}
    </div>
  );
}
