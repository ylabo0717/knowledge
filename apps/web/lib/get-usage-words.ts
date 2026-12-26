import { getLocale, getTranslations } from 'next-intl/server';
import { type UsageWords, usageWords } from './usage-words';

/** async のサーバーの部品で使う、画面の言語での利用の統計の値の名前 */
export async function getUsageWords(): Promise<UsageWords> {
  const [t, locale] = await Promise.all([getTranslations('UsageWords'), getLocale()]);
  return usageWords(t, locale);
}
