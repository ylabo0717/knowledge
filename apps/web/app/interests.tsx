import { useTranslations } from 'next-intl';
import type { Introduction } from '../lib/api';
import { interestsMonth } from '../lib/introduction';
import { useNoteWords } from '../lib/use-note-words';
import { hint, plainChip } from './styles';

/**
 * 自己紹介の「最近の興味」。最後に変えた月を添えて並べる。書いていなければ何も出さない（人のページと、読む画面の「書いた人」）。
 * 題は、人のページでは見出し（h2）、読む画面では記事やコメントの見出しに混ざらないように p にする
 */
export function Interests({
  introduction,
  titleAs: Title,
}: {
  introduction: Introduction;
  titleAs: 'h2' | 'p';
}) {
  const t = useTranslations('Interests');
  const { locale, timeZone } = useNoteWords();
  const { interests, interestsUpdatedAt } = introduction;
  if (interests.length === 0) return null;
  return (
    <div>
      <Title className={`${hint} m-0 font-normal`}>
        {interestsUpdatedAt === null
          ? t('title')
          : t('titleWithMonth', { month: interestsMonth(interestsUpdatedAt, locale, timeZone) })}
      </Title>
      <ul className="m-0 mt-1 flex list-none flex-wrap gap-2 p-0" aria-label={t('title')}>
        {interests.map((interest) => (
          <li key={interest} className={plainChip}>
            {interest}
          </li>
        ))}
      </ul>
    </div>
  );
}
