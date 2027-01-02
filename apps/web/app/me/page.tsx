import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getLocale, getTimeZone, getTranslations } from 'next-intl/server';
import { type ReactNode, Suspense } from 'react';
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
import { keepMailMark } from '../../lib/visit';
import { announcedYear, writtenYears, yearReviewPath } from '../../lib/year-review';
import { EmptyState } from '../empty-state';
import { ScrollArea } from '../scroll-area';
import { ItemName } from '../settings/item-name';
import { SkeletonWhenSlow } from '../skeleton-when-slow';
import {
  actionLink,
  columnHeader,
  dataCell,
  hint,
  linkButton,
  numberCell,
  numberColumnHeader,
  rowHeader,
  table,
  touchTarget,
} from '../styles';
import { UserAvatar } from '../user-avatar';
import { ContributionGraph } from './contribution-graph';
import { MonthBars } from './month-bars';
import { OwnNoteTitle } from './own-note-title';
import { RankedTable } from './ranked-table';
import { RollupNotice } from './rollup-notice';

export const generateMetadata = headingTitle('MyPage');

type SearchParams = Promise<{ via?: string | string[] }>;

/**
 * マイページ。自分の名前とアイコン、（12 月と 1 月だけ）年間ふりかえりへのリンク、今月の読者数と 12 か月の棒、公開したノートごとの数、草と年ごとのふりかえりへのリンクを出す。
 * 中身は GET /me/insights で、本人の数字だけ。誰が読んだかは出さない。表示名などを変えるのは設定の画面（/settings）。ログインが要る
 */
export default function MyPage({ searchParams }: { searchParams: SearchParams }) {
  const t = useTranslations('MyPage');
  return (
    <main>
      <h1 className="sr-only">{t('title')}</h1>
      <Suspense fallback={null}>
        <Profile searchParams={searchParams} />
      </Suspense>
      <SkeletonWhenSlow kind="page" content={Insights(searchParams)} />
    </main>
  );
}

/** 自分の名前とアイコン、自分のノートの一覧（下書きと非公開も並ぶ。狭い画面だけ）と設定へのリンク。管理者には管理画面へのリンクも出す */
async function Profile({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('MyPage');
  const api = await serverApi();
  const me = await forPage(keepMailMark('/me', (await searchParams).via), api.me.get());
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

async function Insights(searchParams: SearchParams) {
  const t = await getTranslations('MyPage');
  const api = await serverApi();
  const [tGraph, tMonth, locale] = await Promise.all([
    getTranslations('ContributionGraph'),
    getTranslations('MonthRow'),
    getLocale(),
  ]);
  const insights = await forPage(keepMailMark('/me', (await searchParams).via), api.me.insights());
  const graph = contributionGraph(
    insights.contributions,
    insights.contributionPeriod,
    tGraph,
    locale,
  );
  const summary = insightSummary(insights);
  const months = monthRows(insights.months, tMonth, locale);
  const reviewYear = announcedYear(insights.contributionPeriod.to);
  // 上で知らせている年は、草の下の並びにくり返さない
  const years = writtenYears(insights.notes, await getTimeZone()).filter(
    (year) => Number(year) !== reviewYear,
  );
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
        <div className="grid items-end gap-x-10 gap-y-6 sm:grid-cols-[auto_minmax(0,1fr)]">
          <div>
            <ItemName label={t('readersThisMonth')} help={t('monthsGuide')}>
              <span className="text-meta text-muted">{t('readersThisMonth')}</span>
            </ItemName>
            <p className="m-0 font-bold">
              {t.rich('readerCount', {
                count: summary.readersThisMonth,
                n: (number) => (
                  <span className="text-display leading-tight tabular-nums">{number}</span>
                ),
              })}
            </p>
          </div>
          {insights.months.some(({ readers }) => readers > 0) && <MonthBars rows={months} />}
        </div>
        <dl className="m-0 mt-6 flex flex-wrap gap-x-10 gap-y-3 border-border border-t pt-5">
          <Figure label={t('published')} help={t('publishedGuide')} value={summary.notes} />
          <Figure label={t('likes')} value={summary.likes} />
          <Figure label={t('aiThisMonth')} value={summary.aiReferencesThisMonth} />
        </dl>
        {insights.inheritedCount > 0 && (
          <p className={`${hint} mt-3 mb-0`}>
            {t('ownership', {
              created: insights.notes.length - insights.inheritedCount,
              inherited: insights.inheritedCount,
              open: insights.notes.filter((n) => n.visibility === 'public').length,
            })}
          </p>
        )}
        {insights.months.some((m) => m.readers > 0 || m.aiReferences > 0) && (
          <details className="mt-4">
            <summary>{t('monthsAsTable')}</summary>
            <MonthTable rows={months} />
          </details>
        )}
      </section>
      <section aria-labelledby="note-insights">
        <SectionHeading id="note-insights" label={t('byNote')} help={t('byNoteGuide')} />
        {insights.notes.length === 0 ? (
          <EmptyState
            icon={<NotebookIcon />}
            action={{ href: '/notes/new', icon: <PenIcon />, label: t('write') }}
          >
            {t('none')}
          </EmptyState>
        ) : (
          <ClientMessages names={['RankedTable']}>
            <NoteTable notes={insights.notes} />
            {/* API の更新前に届いた応答にも時刻はない。 */}
            <RollupNotice
              startedAt={insights.rollupStartedAt ?? null}
              pending={insights.notes.some((note) => note.readersPending)}
            />
          </ClientMessages>
        )}
      </section>
      <section aria-labelledby="contributions">
        <SectionHeading id="contributions" label={t('activity')} help={t('activityGuide')} />
        <ContributionGraph graph={graph} />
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
    </>
  );
}

/** 横に「?」を置く、節の見出し。間隔は、ほかの見出し（h2）と同じにする */
function SectionHeading({ id, label, help }: { id: string; label: string; help: string }) {
  return (
    <div className="mt-10 mb-3">
      <ItemName label={label} help={help}>
        <h2 id={id} className="m-0">
          {label}
        </h2>
      </ItemName>
    </div>
  );
}

/** 1 行に並べる、今月の読者数より小さく見せる数 */
function Figure({ label, help, value }: { label: string; help?: string; value: number }) {
  return (
    <div className="flex items-center gap-2">
      <dt>
        <ItemName label={label} help={help}>
          <span className="text-meta text-muted">{label}</span>
        </ItemName>
      </dt>
      <dd className="m-0 font-bold text-lead tabular-nums">{formatCount(value)}</dd>
    </div>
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
  );
}

function NoteRows({ notes }: { notes: MyInsights['notes'] }) {
  const t = useTranslations('MyPage');
  return notes.map((note) => (
    <tr key={note.id}>
      <th
        scope="row"
        className={`${rowHeader} sticky left-0 w-full min-w-[11em] bg-bg font-normal`}
      >
        <OwnNoteTitle note={note} />
      </th>
      <CountCell count={note.readersPending ? null : note.readers} />
      <CountCell count={note.readersPending ? null : note.views} />
      <CountCell count={note.aiReferences} />
      <CountCell count={note.likeCount} />
      <CountCell count={note.commentCount}>
        {note.commentCount > 0 && (
          <Link
            // 押しやすい大きさに広げても、数はほかの列と同じ右上に置く
            className={`inline-flex justify-end ${touchTarget}`}
            href={commentsPath(note.id)}
            aria-label={t('conversation', {
              number: String(note.number),
              count: note.commentCount,
            })}
          >
            {formatCount(note.commentCount)}
          </Link>
        )}
      </CountCell>
      <CountCell count={note.backlinks} />
    </tr>
  ));
}

/** 反応の数のセル。0 は薄くし、反応のあった数を目に入りやすくする。まだ数え終えていなければ null。children は、数の代わりに出すリンク */
function CountCell({ count, children }: { count: number | null; children?: ReactNode }) {
  const t = useTranslations('MyPage');
  if (count === null) return <td className={numberCell}>{t('pending')}</td>;
  return (
    <td className={`${numberCell} ${count === 0 ? 'text-muted' : 'font-bold'}`}>
      {children || formatCount(count)}
    </td>
  );
}
