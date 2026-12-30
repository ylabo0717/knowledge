import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { forPage, serverApi } from '../../../../lib/api-server';
import { draftHeading } from '../../../../lib/draft-display';
import { getNoteWords } from '../../../../lib/get-note-words';
import { listPage } from '../../../../lib/list-page';
import { openTasksPath, ownNotesPath, ownNotesQuery, ownNoteTime } from '../../../../lib/own-notes';
import { sectionData } from '../../../../lib/page-failure';
import { headingTitle } from '../../../../lib/page-title';
import { EmptyState } from '../../../empty-state';
import { PagedList } from '../../../paged-list';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { actionLink, card, noteMeta, touchTarget } from '../../../styles';

type SearchParams = Promise<{ cursor?: string | string[]; tag?: string | string[] }>;

export const generateMetadata = headingTitle('Tasks');

/**
 * 未完了タスク（自分のノートの「未完了タスク」）。自分のノートの済んでいない `- [ ]` を、ノートごとに更新の新しい順に並べ、
 * 項目を押すと元のノートのその行から書ける。本人だけが見る。ログインが要る
 */
export default function OpenTasksPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('Tasks');
  return (
    <main data-layout="list">
      <div className="flex flex-wrap items-center gap-x-4">
        <Suspense
          fallback={
            <Link href="/me/notes" className={actionLink}>
              {t('ownNotes')}
            </Link>
          }
        >
          <TaskLinks searchParams={searchParams} />
        </Suspense>
      </div>
      <h1>{t('title')}</h1>
      <SkeletonWhenSlow kind="list" content={OpenTasks({ searchParams })} />
    </main>
  );
}

async function TaskLinks({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Tasks');
  const { tag } = ownNotesQuery(await searchParams);
  return (
    <>
      <Link href={ownNotesPath({ state: 'all', tag })} className={actionLink}>
        {t('ownNotes')}
      </Link>
      {tag && (
        <Link href={openTasksPath()} className={actionLink}>
          {t('clearTag', { tag })}
        </Link>
      )}
    </>
  );
}

async function OpenTasks({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Tasks');
  const words = await getNoteWords();
  const { formatDateTime } = words;
  const locale = await getLocale();
  const { cursor, tag } = ownNotesQuery(await searchParams);
  const pathOf = (cursor?: string) => openTasksPath(cursor, tag);
  const api = await serverApi();
  const data = await forPage(pathOf(cursor), sectionData(api.me.tasks({ cursor, tag })));
  const now = new Date();
  return (
    <PagedList
      words={{
        label: t('title'),
        more: t('more'),
        end: t('end'),
      }}
      firstPath={pathOf()}
      nextPath={pathOf}
      page={listPage(cursor, data && { items: data.notes, nextCursor: data.nextCursor })}
      none={<EmptyState>{t('none')}</EmptyState>}
    >
      {(items) =>
        items.map(({ taskDetails, moreTasks, version, ...note }) => {
          const path = ownNotesPath({ state: 'all', tag }, note.id);
          const heading = draftHeading(note, words);
          return (
            <li key={note.id} className={card}>
              <div className="flex items-baseline gap-3">
                <Link
                  href={path}
                  className={`min-w-0 truncate font-semibold ${heading.untitled ? 'text-muted' : 'text-fg'}`}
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
              {taskDetails === null ? (
                <p className="mt-1 mb-0 text-meta text-muted">{t('secrets')}</p>
              ) : (
                <details open>
                  <summary className="cursor-pointer text-meta">
                    {t(moreTasks ? 'countOver' : 'count', { count: taskDetails.length })}
                  </summary>
                  <ul className="mt-1 mb-0 grid list-disc gap-1 pl-5">
                    {taskDetails.map(({ line, text, heading, parent, continuation, quoted }) => (
                      <li key={line} className="wrap-anywhere">
                        <Link
                          className={`block ${touchTarget}`}
                          href={`${path}#task-${version}-${line}`}
                        >
                          {(quoted || heading || parent) && (
                            <span className="block text-meta text-muted">
                              {[quoted && t('quoted'), heading, parent].filter(Boolean).join(' / ')}
                            </span>
                          )}
                          {text}{' '}
                          {continuation && (
                            <span className="block">
                              {t('continuation', { text: continuation })}
                            </span>
                          )}
                          <span className="text-meta whitespace-nowrap text-muted">
                            {t('line', { line })}
                          </span>
                        </Link>
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </li>
          );
        })
      }
    </PagedList>
  );
}
