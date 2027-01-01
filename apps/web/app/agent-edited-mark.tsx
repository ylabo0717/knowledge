import { useTranslations } from 'next-intl';
import type { NoteDraft } from '../lib/api';
import { aiBadge } from './styles';

/** 次に公開する下書きに、AI が直接書いた内容が入っている印。入っていなければ何も出さない。「AI」だけの印（本文の半分以上を AI が書いたという申告）とは別のもの */
export function AgentEditedMark({
  hasUnpublishedAgentEdits,
}: Pick<NoteDraft, 'hasUnpublishedAgentEdits'>) {
  const t = useTranslations('NoteWords');
  return (
    hasUnpublishedAgentEdits && (
      <span className={aiBadge} title={t('agentEditedHint')}>
        {t('agentEdited')}
      </span>
    )
  );
}
