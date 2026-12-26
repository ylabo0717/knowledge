import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { forPage, serverApi } from '../../../../lib/api-server';
import { draftHeading } from '../../../../lib/draft-display';
import { getNoteWords } from '../../../../lib/get-note-words';
import { listPage } from '../../../../lib/list-page';
import { openTasksPath, ownNotesPath, ownNoteTime } from '../../../../lib/own-notes';
import { sectionData } from '../../../../lib/page-failure';
import { headingTitle } from '../../../../lib/page-title';
import { EmptyState } from '../../../empty-state';
import { PagedList } from '../../../paged-list';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { actionLink, card, noteMeta } from '../../../styles';

type SearchParams = Promise<{ cursor?: string | string[] }>;

export const generateMetadata = headingTitle('Tasks');

/**
 * 未完了タスク（自分のノートの「未完了タスク」）。自分のノートの済んでいない `- [ ]` を、ノートごとに更新の新しい順に並べ、
 * 押すと元のノートを開いて書ける。本人だけが見る。ログインが要る
 */
export default function OpenTasksPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('Tasks');
  return (
    <main data-layout="list">
      <Link href="/me/notes" className={actionLink}>
        {t('ownNotes')}
      </Link>
      <h1>{t('title')}</h1>
      <SkeletonWhenSlow kind="list" content={OpenTasks({ searchParams })} />
    </main>
  );
}

async function OpenTasks({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Tasks');
  const words = await getNoteWords();
  const { formatDateTime } = words;
  const locale = await getLocale();
  const { cursor: given } = await searchParams;
  const cursor = typeof given === 'string' && given !== '' ? given : undefined;
  const api = await serverApi();
  const data = await forPage(openTasksPath(cursor), sectionData(api.me.tasks({ cursor })));
  const now = new Date();
  return (
    <PagedList
      words={{
        label: t('title'),
        more: t('more'),
        end: t('end'),
      }}
      firstPath={openTasksPath()}
      nextPath={openTasksPath}
      page={listPage(cursor, data && { items: data.notes, nextCursor: data.nextCursor })}
      none={<EmptyState>{t('none')}</EmptyState>}
    >
      {(items) =>
        items.map(({ tasks, ...note }) => {
          const heading = draftHeading(note, words);
          return (
            <li
              key={note.id}
              className={`relative transition-colors hover:border-accent/50 ${card}`}
            >
              <div className="flex items-baseline gap-3">
                {/* リンクを ::after でカード全体に広げる。フォーカスの枠もカード全体に出す */}
                <Link
                  href={ownNotesPath({ state: 'all' }, note.id)}
                  className={`min-w-0 truncate font-semibold no-underline outline-none after:absolute after:inset-0 after:rounded-card hover:no-underline focus-visible:after:outline-2 focus-visible:after:outline-accent ${heading.untitled ? 'text-muted' : 'text-fg'}`}
                >
                  {heading.text}
                </Link>
                <time
                  dateTime={note.updatedAt}
                  title={formatDateTime(note.updatedAt)}
                  className={`${noteMeta} ml-auto shrink-0`}
                >
                  {ownNoteTime(note.updatedAt, now, locale)}
                </time>
              </div>
              {tasks === null ? (
                <p className="mt-1 mb-0 text-meta text-muted">{t('secrets')}</p>
              ) : (
                <ul className="mt-1 mb-0 grid list-disc gap-1 pl-5">
                  {tasks.map((task, index) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: 同じ文のタスクがいくつもありうる。並べるだけで状態を持たない
                    <li key={index} className="wrap-anywhere">
                      {task}
                    </li>
                  ))}
                </ul>
              )}
            </li>
          );
        })
      }
    </PagedList>
  );
}
