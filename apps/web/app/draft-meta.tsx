import type { DraftItem } from '../lib/api';
import { draftHeading, draftStateLabel } from '../lib/draft-display';

import { useNoteWords } from '../lib/use-note-words';
import { aiBadge, badge, noteMeta } from './styles';

/**
 * 自分の下書きの 1 件の題と、通し番号・下書きを更新した日時・印の行（ヘッダーのメニューと検索の候補、検索の結果など）。
 * 題のない下書きは、仮見出しか「無題」を弱い色で出し、番号と日時で見分ける
 */
export function DraftSummary({ draft }: { draft: DraftItem }) {
  const words = useNoteWords();
  const { t, aiLabel, formatDateTime } = words;
  const heading = draftHeading(draft, words);
  const ai = aiLabel(draft);
  return (
    <>
      <span
        className={`block truncate font-semibold ${heading.untitled ? 'text-muted' : 'text-fg'}`}
      >
        {heading.text}
      </span>
      <span className={`${noteMeta} mt-0.5`}>
        <span className="tabular-nums">#{draft.number}</span>
        <time dateTime={draft.updatedAt}>{formatDateTime(draft.updatedAt)}</time>
        {heading.untitled && heading.text !== t('untitled') && (
          <span className={badge}>{t('untitled')}</span>
        )}
        <span className={badge}>{t(draftStateLabel(draft))}</span>
        {ai && (
          <span className={aiBadge} title={ai}>
            AI
          </span>
        )}
      </span>
    </>
  );
}
