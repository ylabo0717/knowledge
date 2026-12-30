import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { Note } from '../../../../lib/api';
import { staleNotice, textLink } from '../../../styles';
import { OutdatedMessage } from '../outdated-message';

/** 当時の原文と現在の注意を分ける。後継は今の読み手に許されたものだけを使い、履歴では変更させない。 */
export function CurrentNoteNotice({
  id,
  current,
}: {
  id: string;
  current: Pick<Note, 'status' | 'successor'> | null;
}) {
  const t = useTranslations('Revisions');
  return (
    <>
      {current?.status === 'outdated' && (
        <div role="note" className={staleNotice}>
          <OutdatedMessage successor={current.successor} />
        </div>
      )}
      <p>
        <Link className={textLink} href={`/notes/${encodeURIComponent(id)}`}>
          {t('openCurrent')}
        </Link>
      </p>
    </>
  );
}
