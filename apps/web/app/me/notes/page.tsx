import { useTranslations } from 'next-intl';
import { ownNotesQuery } from '../../../lib/own-notes';
import { headingTitle } from '../../../lib/page-title';
import { PageHeader } from '../../page-header';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import { ownNotesView } from './own-notes';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const generateMetadata = headingTitle('OwnNotes');

/**
 * 自分のノート（ヘッダーとメニューの「自分のノート」）。公開しないまま置いているメモも、公開したノートも、更新の新しい順に並べ、
 * 公開の状態と自分のタグで絞り、題と本文の言葉で探せる。押すと一覧の右で開いて書ける（[id]/page.tsx）。本人だけが見る。ログインが要る
 */
export default function OwnNotesPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('OwnNotes');
  return (
    <main data-layout="list" className="max-w-(--page-width)">
      <PageHeader title={t('title')} />
      <SkeletonWhenSlow kind="list" content={OwnNotes({ searchParams })} />
    </main>
  );
}

async function OwnNotes({ searchParams }: { searchParams: SearchParams }) {
  const { search, filters, list } = await ownNotesView(ownNotesQuery(await searchParams));
  return (
    <>
      {search}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-[13rem_minmax(0,1fr)] md:gap-6">
        <div>{filters}</div>
        <div>{list}</div>
      </div>
    </>
  );
}
