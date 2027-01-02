import { INTEREST_SEPARATORS, introductionInput } from '@knowledge/contract';
import type { Locale } from 'next-intl';
import type { Words } from '../i18n/words';
import type { Introduction } from './api';
import { inputErrorText } from './input-error';
import { dateFormat } from './site-time';

/** 設定の自己紹介の欄の文字。最近の興味は 1 つの欄に「、」（英語の画面では , ）でつないで書く */
export interface IntroductionText {
  affiliation: string;
  bio: string;
  interests: string;
}

const SEPARATORS = new RegExp(`[${INTEREST_SEPARATORS}]`);

export const splitInterests = (text: string) =>
  text
    .split(SEPARATORS)
    .map((item) => item.trim())
    .filter(Boolean);

/** 最近の興味を欄の文字にする */
export const interestsText = (interests: readonly string[], locale: Locale): string =>
  interests.join(locale === 'ja' ? '、' : ', ');

/** 送る自己紹介。最近の興味を変えた日時は API が付ける */
export type SentIntroduction = Omit<Introduction, 'interestsUpdatedAt'>;

/** 欄の文字を、送る自己紹介にする。空の興味は除く。契約に合わなければ、わけを返す */
export function introductionFromText(
  text: IntroductionText,
  t: Words<'Introduction'>,
  tInput: Words<'InputErrors'>,
): { introduction: SentIntroduction } | { error: string } {
  const parsed = introductionInput.safeParse({
    ...text,
    interests: splitInterests(text.interests),
  });
  return parsed.success
    ? { introduction: parsed.data }
    : { error: inputErrorText(parsed.error, tInput) ?? t('invalid') };
}

/** 最近の興味を最後に変えた月（「2026年12月」） */
export const interestsMonth = (iso: string, locale: Locale, timeZone: string): string =>
  dateFormat(locale, timeZone, { year: 'numeric', month: 'long' }).format(new Date(iso));
