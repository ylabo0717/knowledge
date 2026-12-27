import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { segments } from '../../../components/ui/surface';
import type { UsageSeries } from '../../../lib/api';
import {
  type Period,
  partialReason,
  USAGE_PAGES,
  USAGE_UNITS,
  type UsagePage,
  type UsageView,
  usagePath,
} from '../../../lib/usage-display';
import type { UsageWords } from '../../../lib/usage-words';
import { useUsageWords } from '../../../lib/use-usage-words';
import { hint, segmentLink } from '../../styles';

/** 利用状況の画面で共通の部品 */

export const dayBefore = (day: string) =>
  new Date(Date.parse(day) - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

/** 推移の i 番目の期間の、グラフと表での名前 */
export function periodNames(
  { periodLabel, rangeLabel }: UsageWords,
  { unit, points }: { unit: UsageSeries['unit']; points: Period[] },
  i: number,
) {
  const point = points[i] as Period;
  const { from, to } = point;
  const label = periodLabel(unit, from, points[i - 1]?.from);
  return {
    key: from,
    label,
    title: unit === 'week' ? rangeLabel({ from, to }) : periodLabel(unit, from),
    partial: partialReason(point),
  };
}

export function Panel({
  title,
  note,
  children,
}: {
  title: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <section className="mt-4 min-w-0 rounded-card border border-border px-5 py-4">
      <h2 className="mt-0 mb-1 text-body">{title}</h2>
      {note !== undefined && <p className={`m-0 ${hint}`}>{note}</p>}
      {children}
    </section>
  );
}

export function Tile({
  label,
  value,
  missing = false,
  children,
}: {
  label: string;
  value: ReactNode;
  missing?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className="rounded-card bg-canvas px-4 py-3">
      <dt className="text-meta text-muted">{label}</dt>
      <dd className="m-0">
        <b className="block text-title tabular-nums">{missing ? '−' : value}</b>
        <span className="text-label text-muted">{!missing && children}</span>
      </dd>
    </div>
  );
}

/** 利用状況の画面を切り替える。推移の単位と期間は持ち越す */
export function Tabs({ page, view }: { page: UsagePage; view: UsageView }) {
  const t = useTranslations('UsageParts');
  return (
    <nav aria-label={t('pages')} className={`${segments} mt-4 text-body`}>
      {USAGE_PAGES.map(([to, name]) => (
        <Link
          key={to}
          href={usagePath(to, view)}
          aria-current={to === page}
          className={segmentLink}
        >
          {t(`page.${name}`)}
        </Link>
      ))}
    </nav>
  );
}

export function FixedPeriod({
  range,
  recordedSince,
}: {
  range: { from: string; to: string };
  recordedSince?: string | undefined;
}) {
  const { fixedPeriod } = useUsageWords();
  return <p className="mt-4 text-meta">{fixedPeriod(range, recordedSince)}</p>;
}

/** 推移の単位と期間を選ぶ */
export function Periods({
  page,
  view,
  series,
  cutoff,
}: {
  page: UsagePage;
  view: UsageView;
  series: Pick<UsageSeries, 'unit' | 'previousTo' | 'nextTo'> & {
    points: { from: string; to: string }[];
  };
  cutoff: string;
}) {
  const t = useTranslations('UsageParts');
  const { rangeLabel, unitLabel } = useUsageWords();
  const to = (day: string | null) => (day === null ? null : { unit: view.unit, to: day });
  const [previous, next] = [to(series.previousTo), to(series.nextTo)];
  const [first, last] = [series.points[0], series.points.at(-1)];
  return (
    <div className="mt-8 flex flex-wrap items-center gap-x-4 gap-y-2 text-meta">
      <span>{t('units')}</span>
      <nav aria-label={t('units')} className={segments}>
        {USAGE_UNITS.map((unit) => (
          <Link
            key={unit}
            href={usagePath(page, { unit })}
            scroll={false}
            aria-current={unit === view.unit}
            className={segmentLink}
          >
            {unitLabel(unit)}
          </Link>
        ))}
      </nav>
      <nav aria-label={t('periods')} className="inline-flex flex-wrap items-center gap-3">
        <Move page={page} to={previous} label={t('previous')}>
          ‹
        </Move>
        {first && last && (
          <span className="tabular-nums">{rangeLabel({ from: first.from, to: last.to })}</span>
        )}
        <Move page={page} to={next} label={t('next')}>
          ›
        </Move>
        {view.unit === 'month' && (view.all || previous !== null || next !== null) && (
          <Link
            href={usagePath(page, view.all ? { unit: 'month' } : { unit: 'month', all: true })}
            scroll={false}
          >
            {t(view.all ? 'twelveMonths' : 'allTime')}
          </Link>
        )}
      </nav>
      <div className="basis-full text-muted">
        {t('scope')}{' '}
        {page === '/admin/usage/notes' ? t('topics') : last && last.to > cutoff && t('ongoing')}
      </div>
    </div>
  );
}

function Move({
  page,
  to,
  label,
  children,
}: {
  page: UsagePage;
  to: UsageView | null;
  label: string;
  children: ReactNode;
}) {
  if (to === null) return null;
  return (
    <Link
      href={usagePath(page, to)}
      scroll={false}
      aria-label={label}
      className="rounded-full border border-border px-3 py-0.5 font-bold no-underline hover:border-border-strong hover:no-underline"
    >
      {children}
    </Link>
  );
}
