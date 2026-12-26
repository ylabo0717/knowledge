import Link from 'next/link';
import type { NoteSummary } from '../lib/api';
import { userPath } from '../lib/note-display';
import { useNoteWords } from '../lib/use-note-words';
import { authorLink } from './styles';
import { UserAvatar } from './user-avatar';

/**
 * 書いた人のアイコンと名前。人のページへのリンク。
 * 題のリンクをカード全体に広げた所（cardLink）でも、その上に重なって押せる
 */
export function AuthorLink({ user }: { user: NoteSummary['author'] }) {
  const { authorName } = useNoteWords();
  return (
    <Link
      href={userPath(user.handle)}
      className={`${authorLink} relative inline-flex items-center gap-1.5`}
    >
      <UserAvatar user={user} />
      {authorName(user)}
    </Link>
  );
}
