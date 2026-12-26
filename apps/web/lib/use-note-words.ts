import { useLocale, useTranslations } from 'next-intl';
import { useMemo } from 'react';
import { type NoteWords, noteWords } from './note-display';

/**
 * 部品で使う、画面の言語でのノートと人の見せ方。ブラウザーで動く部品と、async でないサーバーの部品で使う。
 * 言語が変わるまで同じものを返す（エフェクトの依存に入れられる）
 */
export function useNoteWords(): NoteWords {
  const t = useTranslations('NoteWords');
  const locale = useLocale();
  return useMemo(() => noteWords(t, locale), [t, locale]);
}
