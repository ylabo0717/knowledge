import { getLocale, getTranslations } from 'next-intl/server';
import { type BodyWords, type NoteWords, noteWords } from './note-display';

/** async のサーバーの部品で使う、画面の言語でのノートと人の見せ方 */
export async function getNoteWords(): Promise<NoteWords> {
  const [t, locale] = await Promise.all([getTranslations('NoteWords'), getLocale()]);
  return noteWords(t, locale);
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
