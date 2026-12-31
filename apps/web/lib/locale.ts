import type { Locale } from 'next-intl';

/**
 * 画面とメールに表示する言語。
 * 正本は users.locale で、画面サーバーは要求のたびに API を呼ばないよう、写しの Cookie を読む
 */

/** 選べる言語と、その言語で書いた名前。画面の言語によらず同じ名前を出すので、文言には入れない */
export const localeNames: Record<Locale, string> = {
  // biome-ignore lint/plugin: 言語の名前は、どの画面の言語でもその言語で書く
  ja: '日本語',
  en: 'English',
};

export const locales = Object.keys(localeNames) as Locale[];

/** この端末で選んだ言語か、ログインしている人が選んだ言語の写し。ログインの画面から読むので、ログアウトしても残す */
export const LOCALE_COOKIE = 'knowledge-locale';

/** 選んだ言語を残す秒数（1 年） */
export const LOCALE_MAX_AGE = 60 * 60 * 24 * 365;

/** document.cookie に書く文字列 */
export const localeCookie = (locale: Locale, secure: boolean): string =>
  `${LOCALE_COOKIE}=${locale}; Path=/; Max-Age=${LOCALE_MAX_AGE}; SameSite=Lax${secure ? '; Secure' : ''}`;

/** ブラウザーの Cookie に写す。次に読み込む画面から効く */
export function rememberLocale(locale: Locale): void {
  // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store API は、まだ使えないブラウザーがある
  document.cookie = localeCookie(locale, location.protocol === 'https:');
}

/** Cookie の値の、選んだ言語。選んでいないか、知らない値なら undefined */
const chosenLocale = (cookie: string | undefined): Locale | undefined =>
  locales.find((locale) => locale === cookie);

/** 画面の言語。選んだ言語、ブラウザーの言語（Accept-Language）の順に見て、どちらでも決まらなければ日本語 */
export const screenLocale = (cookie: string | undefined, acceptLanguage: string | null): Locale =>
  chosenLocale(cookie) ?? acceptedLocale(acceptLanguage ?? '') ?? 'ja';

/** ブラウザーの中で決める画面の言語。画面サーバーに尋ねられないとき（画面の全体が落ちたとき）に使い、サーバーと同じ順に見る */
export const browserLocale = (documentCookie: string, languages: readonly string[]): Locale => {
  const prefix = `${LOCALE_COOKIE}=`;
  const cookie = documentCookie.split('; ').find((item) => item.startsWith(prefix));
  return screenLocale(cookie?.slice(prefix.length), languages.join(','));
};

/** Accept-Language（en-US,en;q=0.9,ja;q=0.8）のうち、出せる言語でいちばん優先の高いもの。q が同じなら先に書いたもの */
function acceptedLocale(header: string): Locale | undefined {
  return header
    .split(',')
    .map((entry) => {
      const [tag = '', ...params] = entry.split(';').map((part) => part.trim());
      const q = params.find((param) => param.startsWith('q='));
      return {
        locale: chosenLocale(tag.split('-')[0]?.toLowerCase()),
        q: q === undefined ? 1 : Number(q.slice(2)),
      };
    })
    .filter(({ locale, q }) => locale !== undefined && q > 0)
    .toSorted((a, b) => b.q - a.q)[0]?.locale;
}
