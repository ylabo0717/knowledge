import { cookies, headers } from 'next/headers';
import { getRequestConfig } from 'next-intl/server';
import { serverApi } from '../lib/api-server';
import { LOCALE_COOKIE, screenLocale } from '../lib/locale';
import { DEFAULT_TIME_ZONE } from '../lib/site-time';
import en from '../messages/en.json';
import ja from '../messages/ja.json';

const messages = { ja, en };

/** 全体設定の時間帯。ログインしていないか読めなければ、初期値で出す（その失敗は、ページが読む API で分かる） */
const siteTimeZone = async (): Promise<string> =>
  (await serverApi()).me.get().then(
    ({ timeZone }) => timeZone,
    () => DEFAULT_TIME_ZONE,
  );

/** 画面の文言の言語と、日時の時間帯。1 回の要求で何度使っても、next-intl が 1 回だけ呼ぶ */
export default getRequestConfig(async () => {
  const [jar, header, timeZone] = await Promise.all([cookies(), headers(), siteTimeZone()]);
  const locale = screenLocale(jar.get(LOCALE_COOKIE)?.value, header.get('accept-language'));
  return { locale, messages: messages[locale], timeZone };
});
