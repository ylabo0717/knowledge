/** 画面とメールに表示する言語 */
export const locales = ['ja', 'en'] as const;
export type Locale = (typeof locales)[number];

/** メールに使う言語。受け取る人が選んだ言語、なければ fallback（ふつうは日本語） */
export const mailLocale = (
  recipient: { locale: Locale | null } | null,
  fallback: Locale = 'ja',
): Locale => recipient?.locale ?? fallback;
