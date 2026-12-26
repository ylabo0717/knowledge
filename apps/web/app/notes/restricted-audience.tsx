import { useTranslations } from 'next-intl';
import type { NoteDraft } from '../../lib/api';
import { restrictedAudience } from '../../lib/restricted-audience';
import { useNoteWords } from '../../lib/use-note-words';

export function RestrictedAudience({
  readers,
  coEditors,
}: Pick<NoteDraft, 'readers' | 'coEditors'>) {
  const t = useTranslations('Readers');
  const { authorName } = useNoteWords();
  const people = restrictedAudience(readers, coEditors);
  if (people.length === 0) return null;
  return (
    <section aria-label={t('breakdown')} aria-live="polite" className="grid gap-1 text-meta">
      <p className="m-0">{t('audience', { count: people.length })}</p>
      <ul className="m-0 grid list-none gap-1 p-0">
        {people.map(({ person, role }) => (
          <li key={person.id} className="flex flex-wrap items-baseline gap-x-2">
            <span className="wrap-anywhere min-w-0">
              {authorName(person)} @{person.handle}
            </span>
            <span className="text-muted">{t(role)}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
