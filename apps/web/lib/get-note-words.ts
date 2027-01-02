import { getLocale, getTimeZone, getTranslations } from 'next-intl/server';
import { type BodyWords, type NoteWords, noteWords } from './note-display';

/** async のサーバーの部品で使う、画面の言語でのノートと人の見せ方 */
export async function getNoteWords(): Promise<NoteWords> {
  const [t, locale, timeZone] = await Promise.all([
    getTranslations('NoteWords'),
    getLocale(),
    getTimeZone(),
  ]);
  return noteWords(t, locale, timeZone);
}

/** async のサーバーの部品で使う、画面の言語で本文のカードなどを埋める言葉 */
export async function getBodyWords(): Promise<BodyWords> {
  const [note, cards, body, locale] = await Promise.all([
    getNoteWords(),
    getTranslations('BodyCards'),
    getTranslations('BodyWords'),
    getLocale(),
  ]);
  return { note, cards, body, locale };
}
