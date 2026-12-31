import { useTranslations } from 'next-intl';
import { useNoteWords } from '../../lib/use-note-words';
import { hint } from '../styles';

/** 表の数がいつの時点のものか。「集計待ち」のノートがあるとき（pending）だけ、その意味も添える */
export function RollupNotice({
  startedAt,
  pending,
}: {
  startedAt: string | null;
  pending: boolean;
}) {
  const t = useTranslations('MyPage');
  const { formatDateTime } = useNoteWords();
  return (
    <p className={`${hint} mt-3 mb-0`}>
      {startedAt === null
        ? t('rollupUnknown')
        : t('rollupTime', { time: formatDateTime(startedAt) })}
      {pending && <span className="block">{t('pendingGuide')}</span>}
    </p>
  );
}
