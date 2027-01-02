import { useLocale, useTimeZone, useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { type NoteWords, noteWords } from './note-display';
import { DEFAULT_TIME_ZONE } from './site-time';

/**
 * 部品で使う、画面の言語でのノートと人の見せ方。ブラウザーで動く部品と、async でないサーバーの部品で使う。
 * 言語か時間帯が変わるまで同じものを返す（エフェクトの依存に入れられる）
 */
export function useNoteWords(): NoteWords {
  const t = useTranslations('NoteWords');
  const locale = useLocale();
  const timeZone = useTimeZone() ?? DEFAULT_TIME_ZONE;
  return useMemo(() => noteWords(t, locale, timeZone), [t, locale, timeZone]);
}
