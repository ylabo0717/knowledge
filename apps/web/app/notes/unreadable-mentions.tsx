'use client';

import { useTranslations } from 'next-intl';
import { useLayoutEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import type { ChosenPeople } from '../../lib/audience';
import { useNoteWords } from '../../lib/use-note-words';
import { alert, hint } from '../styles';

type Person = ChosenPeople['readers'][number];

/**
 * 本文で呼んだのに、このノートを読めない人（lib/audience.ts の unreadableMentions）。呼ばれた人には何も届かないので、公開先を確定する前に
 * 呼んだ側へ知らせる。読める人に足すか、足さずに進めるかは選ばせる。足せない所では、足すボタンの代わりに案内を出す
 */
export function UnreadableMentions({
  people,
  busy,
  ...how
}: {
  people: readonly Person[];
  busy: boolean;
} & ({ onAdd: (person: Person) => void } | { guide: string })) {
  const t = useTranslations('PeoplePicker.mentions');
  const { authorName } = useNoteWords();
  const root = useRef<HTMLDivElement>(null);
  const [added, setAdded] = useState(0);
  // 足した人のボタンは消えるので、フォーカスを次の人のボタン（なければ、全員を足し終えた知らせ）へ移す
  useLayoutEffect(() => {
    if (added === 0) return;
    (root.current?.querySelector('button') ?? root.current)?.focus();
  }, [added]);
  if (people.length === 0) {
    return (
      added > 0 && (
        <div ref={root} role="status" tabIndex={-1} className={hint}>
          {t('allIncluded')}
        </div>
      )
    );
  }
  return (
    <div ref={root} role="note" className={alert}>
      <p className="mt-0 mb-2">{t('summary', { count: people.length })}</p>
      <ul className="m-0 grid list-none gap-2 p-0">
        {people.map((person) => (
          <li key={person.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <span className="wrap-anywhere min-w-0">
              {authorName(person)} <span className="text-muted">@{person.handle}</span>
            </span>
            {'onAdd' in how && (
              <Button
                size="small"
                disabled={busy}
                aria-label={t('addPerson', { name: authorName(person) })}
                onClick={() => {
                  how.onAdd(person);
                  setAdded(added + 1);
                }}
              >
                {t('add')}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {'guide' in how && <p className="mt-2 mb-0">{how.guide}</p>}
    </div>
  );
}
