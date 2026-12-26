import { useTranslations } from 'next-intl';
import type { NoteDraft, RevisionSummary } from '../../../../lib/api';
import { closedOf } from '../../../../lib/note-display';
import { revisionAiLabel, revisionTriggerLabel } from '../../../../lib/revision-display';
import { useNoteWords } from '../../../../lib/use-note-words';
import { AuthorLink } from '../../../author-link';
import { aiBadge, badge, noteMeta } from '../../../styles';

/**
 * 版の題の下の行。書いた人、きっかけ、編集を終えた日時、前の版から足した・消した文字数、公開中の版なら「公開中」、AI が書いた版なら「AI」。
 * 版の履歴の一覧と版の全文の画面で使う
 */
export function RevisionMeta({
  revision,
  published,
  visibility,
  counts = true,
}: {
  revision: RevisionSummary;
  /** いま読む画面に出る版か。非公開のノートでは、ほかの人には見えない */
  published: boolean;
  /** いまの公開範囲。非公開なら「公開中」を「確定済み」と書く。持ち主と共同編集者のほかには分からず、下書きを取れなかったときも分からないので undefined（「公開中」と書く） */
  visibility: NoteDraft['visibility'] | undefined;
  /** 前の版から足した・消した文字数を出すか。比べている 2 つの版を並べるときは、比べた差と取り違えないよう出さない */
  counts?: boolean;
}) {
  const t = useTranslations('Revisions');
  const { formatDateTime } = useNoteWords();
  const ai = revisionAiLabel(revision, t);
  return (
    <div className={noteMeta}>
      <AuthorLink user={revision.author} />
      <span>{revisionTriggerLabel(revision.trigger, t)}</span>
      <time dateTime={revision.endedAt}>{formatDateTime(revision.endedAt)}</time>
      {counts && (
        <span className="tabular-nums" title={t('charsHint')}>
          <span className="text-added">+{revision.charsAdded}</span>{' '}
          <span className="text-danger">−{revision.charsRemoved}</span>
        </span>
      )}
      {published && <span className={badge}>{t('published', closedOf(visibility))}</span>}
      {ai && (
        <span className={aiBadge} title={ai}>
          AI
        </span>
      )}
    </div>
  );
}
