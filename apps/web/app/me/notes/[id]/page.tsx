import type { Metadata } from 'next';
import Link from 'next/link';
import { redirect } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { ownNotesPath, ownNotesQuery } from '../../../../lib/own-notes';
import { dataTitle, editTitle } from '../../../../lib/page-title';
import { editView } from '../../../notes/[id]/edit/edit-view';
import { WriterOnly } from '../../../notes/writer-only';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { actionLink } from '../../../styles';
import { ownNotesView } from '../own-notes';
import { ListPane } from './list-pane';

type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return dataTitle(editTitle((await params).id));
}

/**
 * 自分のノートを一覧の右で開いて書く画面。左から絞り込み・検索欄と一覧・書く画面の 3 列で、検索しても絞り込みを替えても書いているノートは開いたままにする。
 * 3 列に足りない幅では書く画面だけを出し、一覧へ戻るリンクを添える。自分のノートでなければ一覧へ移す
 */
export default function OwnNotePage({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const t = useTranslations('OwnNotes');
  return (
    <main data-layout="list" className="max-w-7xl">
      <h1 className="sr-only">{t('title')}</h1>
      <SkeletonWhenSlow kind="page" content={OwnNoteView({ params, searchParams })} />
    </main>
  );
}

async function OwnNoteView({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const t = await getTranslations('OwnNotes');
  const { id } = await params;
  const query = ownNotesQuery(await searchParams);
  const [{ search, filters, list }, { editor, userId }] = await Promise.all([
    ownNotesView(query, id),
    editView(ownNotesPath(query, id), id, { besideList: true }),
  ]);
  if (editor === null) redirect(ownNotesPath(query));
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] items-start gap-6 lg:grid-cols-[10rem_17rem_minmax(0,1fr)]">
      <WriterOnly userId={userId}>
        <ListPane name="filters">{filters}</ListPane>
        <ListPane name="list" view={ownNotesPath(query)}>
          {search}
          {list}
        </ListPane>
      </WriterOnly>
      <div className="min-w-0 only:col-span-full">
        <WriterOnly userId={userId}>
          <Link href={ownNotesPath(query)} className={`${actionLink} mb-2 lg:hidden`}>
            {t('back')}
          </Link>
        </WriterOnly>
        <div className="rounded-card bg-bg px-4 py-5 sm:px-8 sm:py-6">{editor}</div>
      </div>
    </div>
  );
}
