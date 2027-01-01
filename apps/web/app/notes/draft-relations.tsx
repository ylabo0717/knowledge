import { useTranslations } from 'next-intl';
import type { DraftRelation } from '../../lib/api';
import { useNoteWords } from '../../lib/use-note-words';
import { hint } from '../styles';

/** 関係の種類・相手・条件を 1 文にする */
export function useRelationText() {
  const t = useTranslations('Publish');
  const { displayTitle } = useNoteWords();
  return ({ kind, condition, note }: Pick<DraftRelation, 'kind' | 'condition' | 'note'>) => {
    const relation = t(`relations.kind.${kind}`, {
      note: note
        ? t('relations.title', { title: displayTitle(note.title) })
        : t('relations.hidden'),
    });
    return condition === null ? relation : t('relations.when', { relation, condition });
  };
}

/** 根拠の文が、下書きか相手の公開中の版にないので、公開しても読者には見えない関係か */
export const isUnseen = ({ source, target }: DraftRelation): boolean =>
  !(source.found && target?.found);

/** 下書きに付いている、ほかのノートとの関係の一覧。外して 1 つもなくなったら「なし」と出す */
export function DraftRelations({ relations }: { relations: readonly DraftRelation[] }) {
  const t = useTranslations('Publish');
  const relationText = useRelationText();
  if (relations.length === 0) return <p className="m-0">{t('none')}</p>;
  return (
    <ul className="m-0 grid gap-1 pl-5">
      {relations.map((relation) => (
        <li key={relation.id} className="wrap-anywhere">
          {relationText(relation)}
          {isUnseen(relation) && <span className={`block ${hint}`}>{t('relations.unseen')}</span>}
        </li>
      ))}
    </ul>
  );
}
