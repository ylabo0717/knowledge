import Form from 'next/form';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import type { ReactNode } from 'react';
import { Button } from '../../../components/ui/button';
import { Field, FieldLabel } from '../../../components/ui/field';
import { Input } from '../../../components/ui/input';
import { segments } from '../../../components/ui/surface';
import type { UsageSeries } from '../../../lib/api';
import {
  type Period,
  partialReason,
  type Trend,
  USAGE_PAGES,
  type UsagePage,
} from '../../../lib/usage-display';
import {
  type DayRange,
  OLDEST_DAY,
  PERIOD_DAYS,
  type UsagePeriod,
  type UsageView,
  usagePath,
} from '../../../lib/usage-period';
import type { UsageWords } from '../../../lib/usage-words';
import { useUsageWords } from '../../../lib/use-usage-words';
import { EmptyState } from '../../empty-state';
import { ItemName } from '../../settings/item-name';
import { hint, segmentLink } from '../../styles';

/** 利用状況の画面で共通の部品 */

/** 推移の i 番目の期間の、グラフと表での名前。range は、選んだ期間 */
export function periodNames(
  { periodLabel, rangeLabel }: UsageWords,
  { unit, points }: { unit: UsageSeries['unit']; points: Period[] },
  i: number,
  range: DayRange,
) {
  const point = points[i] as Period;
  const { from, to } = point;
  const label = periodLabel(unit, from, points[i - 1]?.from);
  return {
    key: from,
    label,
    title: unit === 'week' ? rangeLabel({ from, to }) : periodLabel(unit, from),
    partial: partialReason(point, range),
  };
}

export function Panel({
  title,
  note,
  help,
  children,
}: {
  title: string;
  note?: string;
  /** 読み違えやすい数え方。見出しの横の「?」に入れる */
  help?: string;
  children: ReactNode;
}) {
  return (
    <section className="mt-4 min-w-0 rounded-card border border-border px-5 py-4">
      <ItemName label={title} help={help}>
        <h2 className="mt-0 mb-1 text-body">{title}</h2>
      </ItemName>
      {note !== undefined && <p className={`m-0 ${hint}`}>{note}</p>}
      {children}
    </section>
  );
}

/** 画面の上の数字。押すと、下の推移がその数字のものに替わる */
export function Tile({
  trend,
  choice: { page, view, trend: shown },
  value,
  help,
  children,
}: {
  trend: Trend;
  choice: Choice;
  value: ReactNode;
  help?: string;
  children?: ReactNode;
}) {
  const t = useTranslations('UsageTrend');
  const label = t(`name.${trend}`);
  return (
    <div className="relative rounded-card border border-transparent bg-canvas px-4 py-3 hover:border-border-strong has-aria-[current=true]:border-accent">
      <dt className="text-meta text-muted [&_button]:relative [&_button]:z-10">
        <ItemName label={label} help={help}>
          {/* リンクを ::after でタイル全体に広げ、フォーカスの枠も全体に出す。「?」のボタンは、その上に出さないと押せない */}
          <Link
            href={usagePath(page, { ...view, trend })}
            scroll={false}
            aria-current={trend === shown}
            className="text-muted no-underline outline-none after:absolute after:inset-0 after:rounded-card hover:no-underline focus-visible:after:outline-2 focus-visible:after:outline-accent aria-[current=true]:font-bold aria-[current=true]:text-accent"
          >
            {label}
          </Link>
        </ItemName>
      </dt>
      <dd className="m-0">
        <b className="block text-title tabular-nums">{value}</b>
        <span className="text-label text-muted">{children}</span>
      </dd>
    </div>
  );
}

/** 期間を選ぶ部品に渡すもの。today は全体設定の時間帯の今日 */
export interface Choice {
  page: UsagePage;
  view: UsageView;
  today: string;
  period: UsagePeriod;
  /** 推移に出している数字 */
  trend: Trend;
}

/** どの画面でも上に置く、画面の切り替えと期間の選択 */
export function UsageTop(choice: Choice) {
  return (
    <>
      <Tabs {...choice} />
      <PeriodPicker {...choice} />
    </>
  );
}

/** 利用状況の画面を切り替える。選んだ期間と推移の単位と数字は持ち越す */
function Tabs({ page, view }: Choice) {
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

/** 数える期間を選ぶ。画面の数字・推移・内訳は、ここで選んだ 1 つの期間にそろう */
function PeriodPicker({ page, view, period, today }: Choice) {
  const t = useTranslations('UsageParts');
  const { rangeLabel } = useUsageWords();
  const custom = 'from' in view;
  const chosen = view.trend !== undefined && { trend: view.trend };
  return (
    <section
      aria-label={t('period')}
      className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-2 text-meta"
    >
      <nav aria-label={t('lengths')} className={segments}>
        {([...PERIOD_DAYS, 'all'] as const).map((days) => (
          <Link
            key={days}
            href={usagePath(page, { days, ...chosen })}
            scroll={false}
            aria-current={!custom && view.days === days}
            className={segmentLink}
          >
            {days === 'all' ? t('all') : days === 365 ? t('oneYear') : t('days', { days })}
          </Link>
        ))}
      </nav>
      <ItemName
        label={t('period')}
        help={
          period.before === null
            ? t('notCompared')
            : t('compared', { before: rangeLabel(period.before) })
        }
      >
        <nav aria-label={t('move')} className="inline-flex flex-wrap items-center gap-3">
          <Move page={page} to={period.previous} label={t('previous')}>
            ‹
          </Move>
          <b className="tabular-nums">{rangeLabel(period)}</b>
          <Move page={page} to={period.next} label={t('next')}>
            ›
          </Move>
        </nav>
      </ItemName>
      {/* 期間が替わったら作り直し、欄を閉じて、いまの期間を入れておく */}
      <details key={`${period.from} ${period.to}`} className="open:basis-full">
        <summary className="w-fit text-accent">{t('dates')}</summary>
        <Form action={page} scroll={false} className="mt-2 flex flex-wrap items-end gap-3">
          {chosen && <input type="hidden" name="trend" value={chosen.trend} />}
          {(['from', 'to'] as const).map((name) => (
            <Field key={name}>
              <FieldLabel>{t(name)}</FieldLabel>
              <Input
                name={name}
                type="date"
                className="min-w-0 max-w-full"
                min={OLDEST_DAY}
                max={today}
                required
                defaultValue={period[name]}
              />
            </Field>
          ))}
          <Button type="submit">{t('show')}</Button>
        </Form>
      </details>
    </section>
  );
}

/** range の記録がそろっていないときだけ、いつからの記録かを示す。0 を実測の数と読み違えないようにする */
export function RecordGap({ range, recordedSince }: { range: DayRange; recordedSince: string }) {
  const { recordGap } = useUsageWords();
  const text = recordGap(range, recordedSince);
  return text === undefined ? null : <p className={`mt-4 mb-0 ${hint}`}>{text}</p>;
}

/** 選んだ期間に記録が 1 日もないときに、数字の代わりに出す。0 を実測の数と読み違えないようにする */
export function NoRecords({ recordedSince, ...choice }: Choice & { recordedSince: string | null }) {
  const t = useTranslations('UsageParts');
  const { recordGap } = useUsageWords();
  return (
    <>
      <UsageTop {...choice} />
      <div className="mt-4">
        <EmptyState>
          {recordedSince === null ? t('empty') : recordGap(choice.period, recordedSince)}
        </EmptyState>
      </div>
    </>
  );
}

/** 推移の単位を選ぶ。選べる単位が 1 つなら出さない */
export function Units({ page, view, period: { unit: current, units } }: Choice) {
  const t = useTranslations('UsageParts');
  const { unitLabel } = useUsageWords();
  if (units.length < 2) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 text-meta">
      <ItemName label={t('units')} help={current === 'day' ? undefined : t('unitsHelp')}>
        {t('units')}
      </ItemName>
      <nav aria-label={t('units')} className={segments}>
        {units.map((unit) => (
          <Link
            key={unit}
            href={usagePath(page, { ...view, unit })}
            scroll={false}
            aria-current={unit === current}
            className={segmentLink}
          >
            {unitLabel(unit)}
          </Link>
        ))}
      </nav>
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
