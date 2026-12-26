import { useTranslations } from 'next-intl';
import type { NoteSummary } from '../lib/api';
import { outdatedBadge } from './styles';

/** 書いた人が「この情報は古い」としたノートに付ける「古い情報」の印。ほかのノートでは何も出さない */
export function OutdatedMark({ id, status }: Pick<NoteSummary, 'status'> & { id?: string }) {
  const t = useTranslations('NoteWords');
  return (
    status === 'outdated' && (
      <span id={id} className={outdatedBadge}>
        {t('outdated')}
      </span>
    )
  );
}
