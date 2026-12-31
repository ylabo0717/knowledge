import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getLocale, getTranslations } from 'next-intl/server';
import { Suspense } from 'react';
import {
  ArrowRightIcon,
  NotebookIcon,
  PenIcon,
  SettingsIcon,
  ShieldIcon,
} from '../../components/ui/icons';
import { ClientMessages } from '../../i18n/client-messages';
import type { MyInsights } from '../../lib/api';
import { forPage, serverApi } from '../../lib/api-server';
import {
  contributionGraph,
  formatCount,
  insightSummary,
  type MonthRow,
  monthRows,
  rankedNotes,
} from '../../lib/insights-display';
import { commentsPath } from '../../lib/note-sections';
import { ownNotesPath } from '../../lib/own-notes';
import { headingTitle } from '../../lib/page-title';
import { announcedYear, writtenYears, yearReviewPath } from '../../lib/year-review';
import { EmptyState } from '../empty-state';
import { ScrollArea } from '../scroll-area';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import {
  actionLink,
  columnHeader,
  dataCell,
  linkButton,
  numberCell,
  numberColumnHeader,
  rowHeader,
  table,
} from '../styles';
import { SummaryTile } from '../summary-tile';
import { UserAvatar } from '../user-avatar';
import { ContributionGraph } from './contribution-graph';
import { Counting } from './counting';
import { DownloadNotes } from './download-notes';
import { OwnNoteTitle } from './own-note-title';
import { RankedTable } from './ranked-table';
import { RollupNotice } from './rollup-notice';

export const generateMetadata = headingTitle('MyPage');

/**
 * マイページ。自分の名前とアイコン、（12 月と 1 月だけ）年間ふりかえりへのリンク、今月の数、草と年ごとのふりかえりへのリンク、月ごとの読者数と AI 参照回数、公開したノートごとの数を出す。
 * 中身は GET /me/insights で、本人の数字だけ。誰が読んだかは出さない。表示名などを変えるのは設定の画面（/settings）。ログインが要る
 */
export default function MyPage() {
  const t = useTranslations('MyPage');
  return (
    <main>
      <h1 className="sr-only">{t('title')}</h1>
      <Suspense fallback={null}>
        <Profile />
      </Suspense>
      <SkeletonWhenSlow kind="page" content={Insights()} />
    </main>
  );
}

/** 自分の名前とアイコン、自分のノートの一覧（下書きと非公開も並ぶ。狭い画面だけ）と設定へのリンク。管理者には管理画面へのリンクも出す */
async function Profile() {
  const t = await getTranslations('MyPage');
  const api = await serverApi();
  const me = await forPage('/me', api.me.get());
  return (
    <div className="flex flex-wrap items-center gap-4">
      <UserAvatar user={me} size="large" />
      {/* 名前の幅が足りなければ、ボタンの行を次の行へ送る（名前を 1 文字ずつ折らない） */}
      <div className="min-w-0 flex-1 basis-40">
        <p className="m-0 wrap-anywhere font-bold text-title">{me.displayName}</p>
        <p className="m-0 text-meta text-muted">@{me.handle}</p>
      </div>
      <div className="m-0 flex flex-wrap gap-2">
        {/* 広い画面では、ヘッダーに同じリンクがいつも出ている */}
        <Link
          href={ownNotesPath({ state: 'all' })}
          className={`${linkButton('default', 'small')} sm:hidden`}
        >
          <NotebookIcon />
          {t('ownNotes')}
        </Link>
        <ClientMessages names={['DownloadNotes', 'OwnNotes']}>
          <DownloadNotes key={me.id} />
        </ClientMessages>
        <Link href="/settings" className={linkButton('default', 'small')}>
          <SettingsIcon />
          {t('settings')}
        </Link>
        {me.role === 'admin' && (
          <Link href="/admin" className={linkButton('default', 'small')}>
            <ShieldIcon />
            {t('admin')}
          </Link>
        )}
      </div>
      {/* 数を見るときに毎回は読まないので、読み上げにだけ出す */}
      <p className="sr-only">{t('private')}</p>
    </div>
  );
}

async function Insights() {
  const t = await getTranslations('MyPage');
  const api = await serverApi();
  const [tGraph, tMonth, locale] = await Promise.all([
    getTranslations('ContributionGraph'),
    getTranslations('MonthRow'),
    getLocale(),
  ]);
  const insights = await forPage('/me', api.me.insights());
  const graph = contributionGraph(
    insights.contributions,
    insights.contributionPeriod,
    tGraph,
    locale,
  );
  const summary = insightSummary(insights);
  const reviewYear = announcedYear(insights.contributionPeriod.to);
  // 上で知らせている年は、草の下の並びにくり返さない
  const years = writtenYears(insights.notes).filter((year) => Number(year) !== reviewYear);
  return (
    <>
      {reviewYear !== null && insights.notes.length > 0 && (
        <Link
          href={yearReviewPath(reviewYear)}
          className="mt-6 flex items-center justify-between gap-3 rounded-card bg-accent-soft px-5 py-4 font-bold"
        >
          {t('yearReviewReady', { year: reviewYear })}
          <ArrowRightIcon />
        </Link>
      )}
      <section aria-labelledby="summary" className="mt-8">
        <h2 id="summary" className="sr-only">
          {t('summary')}
        </h2>
        <dl className="m-0 grid grid-cols-2 gap-3 sm:grid-cols-4">
          <SummaryTile label={t('readersThisMonth')} value={summary.readersThisMonth} />
          <SummaryTile label={t('aiThisMonth')} value={summary.aiReferencesThisMonth} />
          <SummaryTile label={t('published')} value={summary.notes} />
          <SummaryTile label={t('likes')} value={summary.likes} />
        </dl>
        <p className="text-meta">
          {t('ownership', {
            created: insights.notes.length - insights.inheritedCount,
            inherited: insights.inheritedCount,
            open: insights.notes.filter((n) => n.visibility === 'public').length,
          })}
        </p>
        <p className="text-meta text-muted">{t('attribution')}</p>
      </section>
      <section aria-labelledby="contributions">
        <h2 id="contributions">{t('activity')}</h2>
        <ContributionGraph graph={graph} />
        <Counting>{t('activityGuide')}</Counting>
        {years.length > 0 && (
          <p className="mt-3 mb-0 flex flex-wrap items-center gap-x-4 text-meta">
            <span className="text-muted">{t('yearReviews')}</span>
            {years.map((year) => (
              <Link
                key={year}
                href={yearReviewPath(year)}
                aria-label={t('yearReviewOf', { year })}
                className={actionLink}
              >
                {t('year', { year })}
              </Link>
            ))}
          </p>
        )}
      </section>
      <section aria-labelledby="months">
        <h2 id="months">{t('months')}</h2>
        <MonthTable rows={monthRows(insights.months, tMonth, locale)} />
        <Counting>{t('monthsGuide')}</Counting>
      </section>
      <section aria-labelledby="note-insights">
        <h2 id="note-insights">{t('byNote')}</h2>
        {insights.notes.length === 0 ? (
          <EmptyState
            icon={<NotebookIcon />}
            action={{ href: '/notes/new', icon: <PenIcon />, label: t('write') }}
          >
            {t('none')}
          </EmptyState>
        ) : (
          <ClientMessages names={['RankedTable']}>
            {/* API の更新前に届いた応答にも時刻はない。 */}
            <RollupNotice startedAt={insights.rollupStartedAt ?? null} />
            <NoteTable notes={insights.notes} />
          </ClientMessages>
        )}
      </section>
    </>
  );
}

function MonthTable({ rows }: { rows: MonthRow[] }) {
  const t = useTranslations('MyPage');
  return (
    <ScrollArea label={t('monthTable')}>
      <table className={table}>
        <thead>
          <tr>
            <th scope="col" className={columnHeader}>
              {t('month')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('readerDays')}
            </th>
            <th scope="col" className={columnHeader}>
              {t('aiReferences')}
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.month}>
              <th scope="row" className={`${dataCell} font-normal`}>
                {row.label}
              </th>
              <td className={dataCell}>
                <Bar value={row.readers} percent={row.readersPercent} />
              </td>
              <td className={dataCell}>
                <Bar value={row.aiReferences} percent={row.aiReferencesPercent} ai />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollArea>
  );
}

/** 数と、その長さの棒。棒は数を目で比べるためだけのもの */
function Bar({ value, percent, ai = false }: { value: number; percent: number; ai?: boolean }) {
  return (
    <span className="flex items-center gap-2">
      <span className="min-w-[2.5em] text-right tabular-nums">{formatCount(value)}</span>
      <span className="h-2 min-w-10 flex-1 rounded-tag bg-subtle-bg" aria-hidden="true">
        <span
          className={`block h-full rounded-tag forced-color-adjust-none ${ai ? 'bg-ai' : 'bg-accent'}`}
          style={{ width: `${percent}%` }}
        />
      </span>
    </span>
  );
}

function NoteTable({ notes }: { notes: MyInsights['notes'] }) {
  const t = useTranslations('MyPage');
  const { top, rest } = rankedNotes(notes);
  return (
    <>
      <RankedTable
        label={t('noteTable')}
        head={
          <thead>
            <tr>
              <th scope="col" className={`${columnHeader} sticky left-0 bg-bg`}>
                {t('note')}
              </th>
              <th scope="col" aria-sort="descending" className={numberColumnHeader}>
                {t('readers')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('views')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('aiReferences')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('likes')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('comments')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('backlinks')}
              </th>
            </tr>
          </thead>
        }
        top={<NoteRows notes={top} />}
        rest={rest.length === 0 ? null : { count: rest.length, rows: <NoteRows notes={rest} /> }}
      />
      <Counting>{t('byNoteGuide')}</Counting>
    </>
  );
}

function NoteRows({ notes }: { notes: MyInsights['notes'] }) {
  const t = useTranslations('MyPage');
  return notes.map((note) => (
    <tr key={note.id}>
      <th scope="row" className={`${rowHeader} sticky left-0 max-w-[11em] bg-bg font-normal`}>
        <OwnNoteTitle note={note} />
      </th>
      <td className={numberCell}>
        {note.readersPending ? t('pending') : formatCount(note.readers)}
      </td>
      <td className={numberCell}>{note.readersPending ? t('pending') : formatCount(note.views)}</td>
      <td className={numberCell}>{formatCount(note.aiReferences)}</td>
      <td className={numberCell}>{formatCount(note.likeCount)}</td>
      <td className={numberCell}>
        {note.commentCount > 0 ? (
          <Link
            className={actionLink}
            href={commentsPath(note.id)}
            aria-label={t('conversation', {
              number: String(note.number),
              count: note.commentCount,
            })}
          >
            {formatCount(note.commentCount)}
          </Link>
        ) : (
          0
        )}
      </td>
      <td className={numberCell}>{formatCount(note.backlinks)}</td>
    </tr>
  ));
}
