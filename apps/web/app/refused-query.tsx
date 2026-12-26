import { SEARCH_QUERY_MAX_LENGTH, SEARCH_TERMS_MAX, type SearchMatch } from '@knowledge/contract';
import { useTranslations } from 'next-intl';
import type { RefusedText } from '../lib/note-display';
import { ListLink } from './list-start';
import { textLink } from './styles';

/** 言葉が契約の上限より長く、API が断る検索の案内 */
export function QueryTooLong() {
  const t = useTranslations('Search');
  return <p>{t('tooLong', { max: SEARCH_QUERY_MAX_LENGTH })}</p>;
}

/** 語が契約の上限より多く、API が断る検索の案内。literalPath は、同じ言葉と絞り込みで連続一致で探すパス */
export function TooManyTerms({ match, literalPath }: { match: SearchMatch; literalPath: string }) {
  const t = useTranslations('Search');
  const tCondition = useTranslations('SearchConditions');
  return (
    <p>
      {t.rich('tooManyTerms', {
        match: tCondition(`match.${match}`),
        count: SEARCH_TERMS_MAX,
        literal: tCondition('match.literal'),
        a: (text) => (
          <ListLink href={literalPath} className={textLink}>
            {text}
          </ListLink>
        ),
      })}
    </p>
  );
}

/** API が断った、すべての語で探す言葉の案内。わけごとに QueryTooLong か TooManyTerms を出す */
export function RefusedQuery({
  reason,
  literalPath,
}: {
  reason: RefusedText;
  literalPath: string;
}) {
  switch (reason) {
    case 'tooLong':
      return <QueryTooLong />;
    case 'tooManyTerms':
      return <TooManyTerms match="all" literalPath={literalPath} />;
  }
}
