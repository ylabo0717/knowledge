import { useLocale, useTranslations } from 'next-intl';
import { useMemo } from 'react';
import type { BodyWords } from './note-display';
import { useNoteWords } from './use-note-words';

/** 部品で使う、画面の言語で本文のカードなどを埋める言葉。useNoteWords と同じく、言語が変わるまで同じものを返す */
export function useBodyWords(): BodyWords {
  const note = useNoteWords();
  const cards = useTranslations('BodyCards');
  const body = useTranslations('BodyWords');
  const locale = useLocale();
  return useMemo(() => ({ note, cards, body, locale }), [note, cards, body, locale]);
}
