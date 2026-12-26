import { useTranslations } from 'next-intl';
import type { SearchWords } from './search-display';

/** 検索の結果のページの、async でないサーバーの部品で使う、検索の条件の名前と結果の文 */
export function useSearchWords(): SearchWords {
  return {
    condition: useTranslations('SearchConditions'),
    text: useTranslations('SearchDisplay'),
  };
}
