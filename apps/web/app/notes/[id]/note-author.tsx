import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { MyFollows, NoteSummary, UserProfile } from '../../../lib/api';
import { followChoice } from '../../../lib/follows';
import { userPath } from '../../../lib/note-display';
import { useNoteWords } from '../../../lib/use-note-words';
import { AuthorLink } from '../../author-link';
import { FollowButtons } from '../../follow-buttons';
import { Interests } from '../../interests';
import { hint } from '../../styles';
import { UserAvatar } from '../../user-avatar';

/**
 * 現在の持ち主を紹介する。引き継いだ記事では、書いた人と区別して今の担当を示す。
 * 自己紹介を書いていなくても名前から人のページへ移れ、フォローできる。無効になった人には出さない
 */
export function NoteAuthor({
  user,
  inherited,
  readerId,
  follows,
}: {
  user: UserProfile;
  inherited?: boolean;
  readerId?: string;
  follows?: MyFollows | null;
}) {
  const note = useTranslations('Note');
  const t = useTranslations('NoteAuthor');
  const { authorName } = useNoteWords();
  const { introduction } = user;
  if (introduction === null) return null;
  const { affiliation, bio } = introduction;
  const target = { kind: 'author', handle: user.handle } as const;
  return (
    <section
      aria-label={inherited ? note('currentOwner') : t('title')}
      className="mt-12 grid grid-cols-[minmax(0,1fr)] gap-3 rounded-card border border-border bg-bg p-4 xl:mt-0 xl:max-h-[50dvh] xl:overflow-y-auto xl:html-only:mt-12 xl:html-only:max-h-none"
    >
      <Link
        href={userPath(user.handle)}
        className="flex min-w-0 items-center gap-3 font-bold text-fg"
      >
        <UserAvatar user={user} size="large" />
        <span className="wrap-anywhere">{authorName(user)}</span>
      </Link>
      {affiliation !== '' && <p className={`${hint} wrap-anywhere m-0`}>{affiliation}</p>}
      {readerId && readerId !== user.id && follows && (
        <FollowButtons
          key={user.id}
          target={target}
          initial={followChoice(follows, target)}
          mode="follow"
        />
      )}
      {bio !== '' && <p className="wrap-anywhere m-0 text-meta">{bio}</p>}
      <Interests introduction={introduction} titleAs="p" />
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
