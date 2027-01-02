import { createTranslator, type Locale, type Messages, NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { apiErrorText } from '../lib/api-error-message';
import { type BodyWords, noteWords } from '../lib/note-display';
import { DEFAULT_TIME_ZONE } from '../lib/site-time';
import en from '../messages/en.json';
import ja from '../messages/ja.json';
import type { Words } from './words';

/** テストで使う文言。画面が使うものと同じファイルを、読み込みの仕組みを通さずに引く */
const messages = { ja, en };

/** 名前 namespace の文言を引く関数（useTranslations・getTranslations と同じ） */
export const wordsIn = <N extends keyof Messages>(namespace: N, locale: Locale = 'ja'): Words<N> =>
  createTranslator({ locale, messages: messages[locale], namespace }) as unknown as Words<N>;

/** 日本語の、ノートと人の見せ方（useNoteWords・getNoteWords と同じ） */
export const jaNoteWords = noteWords(wordsIn('NoteWords'), 'ja', DEFAULT_TIME_ZONE);

/** 日本語の、API のエラーの説明（useApiErrorText と同じ） */
export const jaErrorText = apiErrorText(wordsIn('ApiErrors'));

/** 日本語の、本文のカードなどを埋める言葉（useBodyWords・getBodyWords と同じ） */
export const jaBodyWords: BodyWords = {
  note: jaNoteWords,
  cards: wordsIn('BodyCards'),
  body: wordsIn('BodyWords'),
  locale: 'ja',
};

/** 部品をテストで描くときに、すべての文言を渡す */
export function WithMessages({
  locale = 'ja',
  timeZone = DEFAULT_TIME_ZONE,
  children,
}: {
  locale?: Locale;
  timeZone?: string;
  children: ReactNode;
}) {
  return (
    <NextIntlClientProvider locale={locale} messages={messages[locale]} timeZone={timeZone}>
      {children}
    </NextIntlClientProvider>
  );
}
