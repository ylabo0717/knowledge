import { taskAssignee } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import { CheckSquareIcon } from '../../../../components/ui/icons';
import { ClientMessages } from '../../../../i18n/client-messages';
import { forPage, serverApi } from '../../../../lib/api-server';
import { draftHeading } from '../../../../lib/draft-display';
import { getNoteWords } from '../../../../lib/get-note-words';
import { listPage } from '../../../../lib/list-page';
import {
  openTasksPath,
  ownNotesPath,
  ownNotesQuery,
  ownNoteTime,
  taskAssigneeIn,
} from '../../../../lib/own-notes';
import { sectionData } from '../../../../lib/page-failure';
import { headingTitle } from '../../../../lib/page-title';
import { EmptyState } from '../../../empty-state';
import { PageHeader } from '../../../page-header';
import { PagedList } from '../../../paged-list';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { actionLink, card, currentTab, noteMeta, otherTab } from '../../../styles';
import { NoteTasks } from './note-tasks';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const generateMetadata = headingTitle('Tasks');

/**
 * 未完了タスク（自分のノートの「未完了タスク」）。自分のノートの済んでいない `- [ ]` と、ほかの人のノートで自分を @ で呼んでいるものを、
 * ノートごとに更新の新しい順に並べる。担当で絞り込め、書けるノートではその場で完了にでき、項目を押すと元のノートのその行から書ける。
 * 本人だけが見る。ログインが要る
 */
export default function OpenTasksPage({ searchParams }: { searchParams: SearchParams }) {
  return (
    <main data-layout="list">
      <Suspense fallback={<TasksHeader />}>
        <Header searchParams={searchParams} />
      </Suspense>
      <SkeletonWhenSlow kind="list" content={OpenTasks({ searchParams })} />
    </main>
  );
}

async function Header({ searchParams }: { searchParams: SearchParams }) {
  return <TasksHeader tag={ownNotesQuery(await searchParams).tag} />;
}

function TasksHeader({ tag }: { tag?: string }) {
  const t = useTranslations('Tasks');
  return (
    <PageHeader
      title={t('title')}
      back={{ href: ownNotesPath({ state: 'all', tag }), label: t('ownNotes') }}
      backExtra={
        tag && (
          <Link href={openTasksPath()} className={actionLink}>
            {t('clearTag', { tag })}
          </Link>
        )
      }
    />
  );
}

async function OpenTasks({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('Tasks');
  const words = await getNoteWords();
  const { formatDateTime } = words;
  const locale = await getLocale();
  const params = await searchParams;
  const { cursor, tag } = ownNotesQuery(params);
  const assignee = taskAssigneeIn(params);
  const pathOf = (cursor?: string) => openTasksPath(cursor, tag, assignee);
  const api = await serverApi();
  const data = await forPage(pathOf(cursor), sectionData(api.me.tasks({ cursor, tag, assignee })));
  const now = new Date();
  return (
    <>
      <nav aria-label={t('filters')}>
        <ul className="m-0 mb-3 flex list-none flex-wrap gap-1 p-0">
          {([undefined, ...taskAssignee.options] as const).map((value) => (
            <li key={value ?? 'all'}>
              <Link
                href={openTasksPath(undefined, tag, value)}
                aria-current={value === assignee ? 'page' : undefined}
                className={value === assignee ? currentTab : otherTab}
              >
                {t(`assignee.${value ?? 'all'}`)}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <PagedList
        words={{
          label: t('title'),
          more: t('more'),
          end: t('end'),
        }}
        firstPath={pathOf()}
        nextPath={pathOf}
        page={listPage(cursor, data && { items: data.notes, nextCursor: data.nextCursor })}
        none={
          <EmptyState icon={<CheckSquareIcon />}>{t(assignee ? 'noMatches' : 'none')}</EmptyState>
        }
      >
        {(items) =>
          items.map(({ taskDetails, moreTasks, version, ...note }) => {
            const path =
              version === null
                ? `/notes/${encodeURIComponent(note.id)}`
                : ownNotesPath(
                    note.owner ? { state: 'co_editing' } : { state: 'all', tag },
                    note.id,
                  );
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
                {note.owner && (
                  <p className={`${noteMeta} my-0`}>
                    {t('owner', { name: words.authorName(note.owner) })}
                  </p>
                )}
                {taskDetails === null ? (
                  <p className="mt-1 mb-0 text-meta text-muted">{t('secrets')}</p>
                ) : (
                  <ClientMessages names={['Tasks']}>
                    <NoteTasks
                      id={note.id}
                      version={version}
                      published={note.published}
                      tasks={taskDetails}
                      moreTasks={moreTasks}
                      path={path}
                    />
                  </ClientMessages>
                )}
              </li>
            );
          })
        }
      </PagedList>
    </>
  );
}
