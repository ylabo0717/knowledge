import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { LOCALE_COOKIE, screenLocale } from '../lib/locale';
import en from '../messages/en.json';
import ja from '../messages/ja.json';

const messages = { ja, en };

/** 画面の文言の言語 */
export default getRequestConfig(async () => {
  const [jar, header] = await Promise.all([cookies(), headers()]);
  const locale = screenLocale(jar.get(LOCALE_COOKIE)?.value, header.get('accept-language'));
  return { locale, messages: messages[locale], timeZone: 'Asia/Tokyo' };
});
