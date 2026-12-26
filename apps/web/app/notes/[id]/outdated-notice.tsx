import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { Note } from '../../../lib/api';
import { useNoteWords } from '../../../lib/use-note-words';
import { FreshOnOpen } from '../../fresh-on-open';
import { OutdatedMark } from '../../outdated-mark';
import { SuccessorPicker } from './successor-picker';

/**
 * 書いた人が「この情報は古い」としたノートの、本文の上の知らせの中身。代わりに読む新しいノートを、読む人が読めるならリンクで出す。
 * 読めなければ API が successor を null にするので、選んでいないときと同じ文だけになり、新しいノートがあることも知らせない。
 * 持ち主（manages）には、新しいノートを選ぶ欄も出す
 */
export function OutdatedNotice({
  id,
  successor,
  manages,
}: {
  id: string;
  successor: Note['successor'];
  manages: boolean;
}) {
  const t = useTranslations('Note');
  const { displayTitle } = useNoteWords();
  return (
    <div className="grid min-w-0 grow gap-2">
      <p className="m-0">{t(successor ? 'outdatedReplaced' : 'outdated')}</p>
      {successor && (
        <p className="m-0 wrap-anywhere font-semibold">
          <Link href={`/notes/${encodeURIComponent(successor.id)}`}>
            {displayTitle(successor.title)}
          </Link>{' '}
          <OutdatedMark status={successor.status} />
        </p>
      )}
      {manages && (
        <FreshOnOpen>
          <SuccessorPicker id={id} successorId={successor?.id ?? null} />
        </FreshOnOpen>
      )}
    </div>
  );
}
