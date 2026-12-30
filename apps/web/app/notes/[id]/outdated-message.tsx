import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import type { Note } from '../../../lib/api';
import { useNoteWords } from '../../../lib/use-note-words';
import { OutdatedMark } from '../../outdated-mark';

/** 読めない後継は API が null にする。後継がない場合と同じ案内にして、存在も知らせない。 */
export function OutdatedMessage({
  successor,
  children,
}: {
  successor: Note['successor'];
  children?: ReactNode;
}) {
  const t = useTranslations('Note');
  const { displayTitle } = useNoteWords();
  const showLink = successor && !successor.stop;
  return (
    <div className="grid min-w-0 grow gap-2">
      <p className="m-0">{t(showLink ? 'outdatedReplaced' : 'outdated')}</p>
      {successor?.stop && (
        <p className="m-0 wrap-anywhere">
          {t(successor.stop === 'cycle' ? 'outdatedCycle' : 'outdatedLimit', {
            title: displayTitle(successor.title),
          })}
        </p>
      )}
      {showLink && (
        <p className="m-0 wrap-anywhere font-semibold">
          <Link href={`/notes/${encodeURIComponent(successor.id)}`}>
            {displayTitle(successor.title)}
          </Link>{' '}
          <OutdatedMark status={successor.status} />
        </p>
      )}
      {showLink && successor.current && (
        <p className="m-0 wrap-anywhere">
          {t('outdatedCurrent')}{' '}
          <Link href={`/notes/${encodeURIComponent(successor.current.id)}`}>
            {displayTitle(successor.current.title)}
          </Link>
        </p>
      )}
      {children}
    </div>
  );
}
