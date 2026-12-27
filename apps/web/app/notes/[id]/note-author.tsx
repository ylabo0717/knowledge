import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { NoteSummary, UserProfile } from '../../../lib/api';
import { userPath } from '../../../lib/note-display';
import { useNoteWords } from '../../../lib/use-note-words';
import { AuthorLink } from '../../author-link';
import { Interests } from '../../interests';
import { hint } from '../../styles';
import { UserAvatar } from '../../user-avatar';

/**
 * 記事の終わりの「書いた人」。読み終えた人が、書いた人がどんな人かを知り、人のページへ移れるようにする。
 * 中身は本人が書いた自己紹介だけ。何も書いていない人と無効になった人には出さない（名前は題の下にある）
 */
export function NoteAuthor({ user, inherited }: { user: UserProfile; inherited?: boolean }) {
  const note = useTranslations('Note');
  const t = useTranslations('NoteAuthor');
  const { authorName } = useNoteWords();
  const { introduction } = user;
  if (introduction === null) return null;
  const { affiliation, bio, interests } = introduction;
  if (affiliation === '' && bio === '' && interests.length === 0) return null;
  return (
    <section
      aria-label={inherited ? note('currentOwner') : t('title')}
      className="my-12 flex items-start gap-4 rounded-card border border-border px-5 py-5"
    >
      <UserAvatar user={user} size="large" />
      <div className="grid min-w-0 gap-3">
        <p className="wrap-anywhere m-0 flex flex-wrap items-baseline gap-x-3">
          <Link href={userPath(user.handle)} className="font-bold text-fg">
            {authorName(user)}
          </Link>
          {affiliation !== '' && <span className={hint}>{affiliation}</span>}
        </p>
        {bio !== '' && <p className="wrap-anywhere m-0">{bio}</p>}
        <Interests introduction={introduction} titleAs="p" />
      </div>
    </section>
  );
}

/** 初めて公開した人と現在の担当が違うとき、担当へのリンクだと分かるようにする */
export function NoteByline({
  user,
  inherited,
}: {
  user: NoteSummary['author'];
  inherited?: boolean;
}) {
  const t = useTranslations('Note');
  return (
    <>
      {inherited && <span>{t('currentOwner')}</span>}
      <AuthorLink user={user} />
    </>
  );
}
