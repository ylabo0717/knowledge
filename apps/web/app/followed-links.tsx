import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { MyFollows } from '../lib/api';
import { userPath } from '../lib/note-display';
import { useNoteWords } from '../lib/use-note-words';
import { authorLink, tagList } from './styles';
import { TagLink } from './tag-link';

/** フォローしているタグと人のリンクの並び。行き先のページでフォローをやめられる。無効になった人は名前を「利用を終了したユーザー」にして、やめられるよう残す */
export function FollowedLinks({ follows }: { follows: Pick<MyFollows, 'tags' | 'authors'> }) {
  const t = useTranslations('FollowedLinks');
  const { authorName } = useNoteWords();
  return (
    <ul aria-label={t('label')} className={`${tagList} m-0`}>
      {follows.tags.map((tag) => (
        <li key={`tag-${tag.name}`}>
          <TagLink tag={tag.name} />
        </li>
      ))}
      {follows.authors.map((author) => (
        <li key={`author-${author.id}`}>
          <Link href={userPath(author.handle)} className={authorLink}>
            {authorName(author)}
          </Link>
        </li>
      ))}
    </ul>
  );
}
