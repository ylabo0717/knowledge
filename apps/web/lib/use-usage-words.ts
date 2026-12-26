import { useLocale, useTranslations } from 'next-intl';
import { type UsageWords, usageWords } from './usage-words';

/** async でないサーバーの部品で使う、画面の言語での利用の統計の値の名前 */
export function useUsageWords(): UsageWords {
  return usageWords(useTranslations('UsageWords'), useLocale());
}
