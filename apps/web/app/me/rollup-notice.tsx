import { useTranslations } from 'next-intl';
import { useNoteWords } from '../../lib/use-note-words';

export function RollupNotice({ startedAt }: { startedAt: string | null }) {
  const t = useTranslations('MyPage');
  const { formatDateTime } = useNoteWords();
  return (
    <p className="text-meta text-muted">
      <span className="block">
        {startedAt === null
          ? t('rollupUnknown')
          : t('rollupTime', { time: formatDateTime(startedAt) })}
      </span>
      {t('update')}
    </p>
  );
}
