import { useTranslations } from 'next-intl';
import type { DraftRelation } from '../../lib/api';
import { useNoteWords } from '../../lib/use-note-words';
import { hint } from '../styles';

/** 下書きに付いている、ほかのノートとの関係の一覧。外して 1 つもなくなったら「なし」と出す */
export function DraftRelations({ relations }: { relations: readonly DraftRelation[] }) {
  const t = useTranslations('Publish');
  const { displayTitle } = useNoteWords();
  if (relations.length === 0) return <p className="m-0">{t('none')}</p>;
  return (
    <ul className="m-0 grid gap-1 pl-5">
      {relations.map(({ id, kind, condition, note, source, target }) => {
        const relation = t(`relations.kind.${kind}`, {
          note: note
            ? t('relations.title', { title: displayTitle(note.title) })
            : t('relations.hidden'),
        });
        return (
          <li key={id} className="wrap-anywhere">
            {condition === null ? relation : t('relations.when', { relation, condition })}
            {!(source.found && target?.found) && (
              <span className={`block ${hint}`}>{t('relations.unseen')}</span>
            )}
          </li>
        );
      })}
    </ul>
  );
}
