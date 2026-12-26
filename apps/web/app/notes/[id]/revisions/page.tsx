import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { findForPage, forPage, serverApi } from '../../../../lib/api-server';
import { getNoteWords } from '../../../../lib/get-note-words';
import { sectionData } from '../../../../lib/page-failure';
import { dataTitle, historyTitle } from '../../../../lib/page-title';
import { publicationAudience } from '../../../../lib/restricted-audience';
import { historyNoteTitle } from '../../../../lib/revision-display';
import { EmptyState } from '../../../empty-state';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { actionLink, card, hint, noteList } from '../../../styles';
import { RereadIfTrashed } from '../../../trashed-note';
import { RevisionMeta } from './revision-meta';

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  return dataTitle(historyTitle((await params).id));
}

/**
 * 版の履歴。新しい版から順に並べ、それぞれ版の全文と差分の画面へのリンクにする。ログインが要る。
 * 持ち主と共同編集者にはすべての版を、ほかの人にはほかの人に見せた版だけを出す（どれを見せるかは API が決める）
 */
export default function RevisionsPage({ params }: { params: Params }) {
  return (
    <main data-layout="list">
      <SkeletonWhenSlow kind="list" content={RevisionList({ params })} />
    </main>
  );
}

async function RevisionList({ params }: { params: Params }) {
  const t = await getTranslations('Revisions');
  const { displayTitle } = await getNoteWords();
  const { id } = await params;
  const notePath = `/notes/${encodeURIComponent(id)}`;
  const path = `${notePath}/revisions`;
  const api = await serverApi();
  const [{ publishedRevision, revisions }, draft] = await Promise.all([
    forPage(path, api.revisions.list({ id })),
    // 下書きを読めるのは持ち主と共同編集者だけ。その人への説明と、まだ版のないノートの題に使う。取れなければ説明を出さない
    findForPage(path, sectionData(api.notes.getDraft({ id }))),
  ]);
  const closed = draft ? publicationAudience(draft).closed : 'no';
  const title = historyNoteTitle(draft, revisions);

  return (
    <>
      <RereadIfTrashed id={id} />
      <p className="mt-0">
        <Link href={notePath} className={`${actionLink} wrap-anywhere`}>
          {displayTitle(title)}
        </Link>
      </p>
      <h1>{t('title')}</h1>
      {draft && <p className={hint}>{t('guide')}</p>}
      {revisions.length === 0 ? (
        <EmptyState>{t('none')}</EmptyState>
      ) : (
        <ol className={noteList}>
          {revisions.map((revision) => (
            <li key={revision.number} className={card}>
              <Link href={`${path}/${revision.number}`}>
                <span className="font-semibold">{t('number', { number: revision.number })}</span>
                <span className="ml-2 wrap-anywhere">{displayTitle(revision.title)}</span>
              </Link>
              <RevisionMeta
                revision={revision}
                published={revision.number === publishedRevision}
                closed={closed}
              />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}
