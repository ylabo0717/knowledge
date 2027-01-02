import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import { NotebookIcon, PenIcon } from '../../../../components/ui/icons';
import type { YearReview } from '../../../../lib/api';
import { forPage, serverApi } from '../../../../lib/api-server';
import { getNoteWords } from '../../../../lib/get-note-words';
import { contributionGraph } from '../../../../lib/insights-display';
import { DEFAULT_NOTE_EMOJI } from '../../../../lib/note-emoji';
import { dataTitle, notFoundTitle } from '../../../../lib/page-title';
import { parseReviewYear, yearReviewPath } from '../../../../lib/year-review';
import { EmptyState } from '../../../empty-state';
import { PageHeader } from '../../../page-header';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { hint } from '../../../styles';
import { SummaryTile } from '../../../summary-tile';
import { ContributionGraph } from '../../contribution-graph';
import { Counting } from '../../counting';
import { OwnNoteTitle } from '../../own-note-title';

type Params = Promise<{ year: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const year = parseReviewYear((await params).year);
  if (year === null) return notFoundTitle();
  const t = await getTranslations('YearReview');
  const api = await serverApi();
  return dataTitle(api.me.yearReview({ year }).then(() => t('heading', { year })));
}

/**
 * 年間ふりかえり。自分の 1 年のノート・年間の読者数（重複なし）・いいね・草をまとめて見せる。
 * 中身は GET /me/years/{year} で、本人の数字だけ。誰が読んだかは出さない。0 の数と中身のない節は並べない。
 * まだ来ていない年と、契約の範囲の西暦でない年は 404 の画面にする。ログインが要る
 */
export default function YearReviewPage({ params }: { params: Params }) {
  return (
    <main>
      <SkeletonWhenSlow kind="page" content={Review({ params })} />
    </main>
  );
}

async function Review({ params }: { params: Params }) {
  const year = parseReviewYear((await params).year);
  if (year === null) notFound();
  const api = await serverApi();
  const [t, tMyPage, tGraph, { locale, zone }, review] = await Promise.all([
    getTranslations('YearReview'),
    getTranslations('MyPage'),
    getTranslations('ContributionGraph'),
    getNoteWords(),
    forPage(yearReviewPath(year), api.me.yearReview({ year })),
  ]);
  const tiles = [
    { label: t('written'), value: review.notes.length },
    { label: t('readers'), value: review.readers },
    { label: tMyPage('likes'), value: review.likes },
    { label: tMyPage('aiReferences'), value: review.aiReferences },
  ].filter(({ value }) => value > 0);
  return (
    <>
      <PageHeader title={t('heading', { year })} back={{ href: '/me', label: t('back') }} />
      {tiles.length === 0 && review.contributions.length === 0 && (
        <EmptyState
          icon={<NotebookIcon />}
          action={{ href: '/notes/new', icon: <PenIcon />, label: tMyPage('write') }}
        >
          {t('none', { year })}
        </EmptyState>
      )}
      {tiles.length > 0 && (
        <section aria-labelledby="summary">
          <h2 id="summary" className="sr-only">
            {tMyPage('summary')}
          </h2>
          <dl className="m-0 grid grid-cols-2 gap-3 sm:grid-cols-4">
            {tiles.map((tile) => (
              <SummaryTile key={tile.label} {...tile} />
            ))}
          </dl>
          {review.inheritedCount > 0 && (
            <p className={hint}>
              {tMyPage('ownership', {
                created: review.notes.length - review.inheritedCount,
                inherited: review.inheritedCount,
                open: review.notes.filter((n) => n.visibility === 'public').length,
              })}
            </p>
          )}
          <Counting>{t('guide', { zone })}</Counting>
        </section>
      )}
      {review.topNotes.length > 0 && (
        <section aria-labelledby="top-notes">
          <h2 id="top-notes">{t('topNotes')}</h2>
          <ReadNotes notes={review.topNotes} />
        </section>
      )}
      {review.longRead !== null && (
        <section aria-labelledby="long-read">
          <h2 id="long-read">{t('longRead')}</h2>
          <ReadNotes notes={[review.longRead]} />
        </section>
      )}
      {review.contributions.length > 0 && (
        <section aria-labelledby="contributions">
          <h2 id="contributions">{tMyPage('activity')}</h2>
          <ContributionGraph
            graph={contributionGraph(review.contributions, review.period, tGraph, locale)}
            year={year}
          />
          <Counting>{tMyPage('activityGuide')}</Counting>
        </section>
      )}
    </>
  );
}

/** 読まれたノートと、この年に読んだ人の数 */
function ReadNotes({ notes }: { notes: YearReview['topNotes'] }) {
  const t = useTranslations('YearReview');
  return (
    <ul className="m-0 grid list-none gap-2 p-0">
      {notes.map((note) => (
        <li key={note.id} className="flex items-center gap-3 rounded-card bg-canvas px-4 py-3">
          <span aria-hidden="true" className="text-emoji leading-none">
            {note.emoji ?? DEFAULT_NOTE_EMOJI}
          </span>
          {/* 並べる幅がなければ（文字を大きくしたとき）、人の数を題の下に折り返す */}
          <span className="flex min-w-0 grow flex-wrap items-center gap-x-3">
            <span className="wrap-anywhere min-w-0 grow basis-28">
              <OwnNoteTitle note={note} />
            </span>
            <span className="font-bold tabular-nums">
              {t('readerCount', { readers: note.readers })}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}
