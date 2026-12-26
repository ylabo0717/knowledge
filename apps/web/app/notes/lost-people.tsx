'use client';

import { useTranslations } from 'next-intl';
import type { ChosenPeople } from '../../lib/audience';
import { useNoteWords } from '../../lib/use-note-words';

/** 公開範囲の変更を確定する前に、読めなくなる人と、共同編集者でなくなる人の数と名前を出す（lib/audience.ts の lostPeople）。いなければ何も出さない */
export function LostPeople({ readers, coEditors }: ChosenPeople) {
  const t = useTranslations('PeoplePicker.lost');
  const { authorName } = useNoteWords();
  if (readers.length === 0 && coEditors.length === 0) return null;
  const words = (people: ChosenPeople['readers']) => ({
    count: people.length,
    names: people.map(authorName).join(t('separator')),
  });
  return (
    <ul className="wrap-anywhere m-0 pl-5 text-danger">
      {readers.length > 0 && <li>{t('readers', words(readers))}</li>}
      {coEditors.length > 0 && <li>{t('coEditors', words(coEditors))}</li>}
    </ul>
  );
}
