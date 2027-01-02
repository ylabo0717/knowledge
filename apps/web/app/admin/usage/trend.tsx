import { useTranslations } from 'next-intl';
import type { UsageSeries } from '../../../lib/api';
import { forAdminPage, type serverApi } from '../../../lib/api-server';
import { shiftDay } from '../../../lib/insights-display';
import { duration, type Trend } from '../../../lib/usage-display';
import type { DayRange } from '../../../lib/usage-period';
import { useUsageWords } from '../../../lib/use-usage-words';
import { EmptyState } from '../../empty-state';
import { RateLines, StackedColumns } from './charts';
import { type Choice, Panel, periodNames, Units } from './parts';

/** 公開や確認のあと 7 日を追う数字は、追い終わった分だけを数えるよう、選んだ期間より 7 日前で数える */
const FOLLOW_DAYS = 7;
const FOLLOWED: readonly Trend[] = ['publish_checks', 'well_read_notes'];

/** 上の数字と同じ範囲の推移を読む */
export async function readTrend(
  api: Awaited<ReturnType<typeof serverApi>>,
  path: string,
  { trend, period: { from, to, unit } }: Choice,
): Promise<TrendData> {
  const back = FOLLOWED.includes(trend) ? FOLLOW_DAYS : 0;
  const range = { from: shiftDay(from, -back), to: shiftDay(to, -back) };
  const metric = trend === 'read_notes' ? 'reads' : trend;
  return { range, series: await forAdminPage(path, api.usage.series({ metric, unit, ...range })) };
}

export interface TrendData {
  range: DayRange;
  series: UsageSeries;
}

/** 上で選んだ数字の推移。数字と推移を別々に読み解かなくてよいよう、数え方と範囲はタイルとそろえる */
export function TrendPanel({ range, series, ...choice }: Choice & TrendData) {
  const t = useTranslations('UsageTrend');
  const { rangeLabel, recordGap } = useUsageWords();
  const { trend } = choice;
  const gap = series.recordedSince === null ? undefined : recordGap(range, series.recordedSince);
  return (
    <Panel
      title={t('title', { name: t(`name.${trend}`) })}
      note={t(`note.${trend}`, { range: rangeLabel(range) })}
    >
      <Units {...choice} />
      {series.points.length === 0 ? (
        <EmptyState>{gap ?? t('empty')}</EmptyState>
      ) : (
        <>
          <Chart trend={trend} series={series} />
          {gap !== undefined && <p className="m-0 mt-2 text-label text-muted">{gap}</p>}
        </>
      )}
    </Panel>
  );
}

function Chart({ trend, series }: { trend: Trend; series: UsageSeries }) {
  const t = useTranslations('UsageTrend');
  const tTable = useTranslations('UsageTable');
  const words = useUsageWords();
  const name = t(`name.${trend}`);
  const at = (i: number) => periodNames(words, series, i);
  const notes = (count: number) => t('notes', { count });
  switch (series.metric) {
    case 'active_users':
    case 'publishers':
      return (
        <StackedColumns
          slim
          names={[
            t(series.metric === 'publishers' ? 'published' : 'used'),
            t('returning'),
            t('first'),
          ]}
          columns={series.points.map((p, i) => ({
            ...at(i),
            values: [p.continuing, p.returning, p.first],
          }))}
        />
      );
    case 'frequency':
      return (
        <RateLines
          names={[t('weekly'), t('daily')]}
          points={series.points.map((p, i) => ({ ...at(i), rates: [p.weekly, p.daily] }))}
        />
      );
    case 'quests':
      return (
        <RateLines
          names={[name]}
          points={series.points.map(({ quests, found }, i) => ({
            ...at(i),
            rates: [quests === 0 ? null : found / quests],
            of: quests,
          }))}
        />
      );
    case 'publish_checks':
    case 'well_read_notes':
      return (
        <RateLines
          names={[name]}
          points={series.points.map(({ value, of }, i) => ({
            ...at(i),
            rates: [value],
            of: of ?? 0,
          }))}
        />
      );
    case 'reads':
      return (
        <StackedColumns
          slim
          names={[name]}
          format={trend === 'reads' ? (count) => t('reads', { count }) : notes}
          columns={series.points.map((p, i) => ({
            ...at(i),
            values: [trend === 'reads' ? p.reads : p.notes],
          }))}
        />
      );
    default: {
      const format = {
        readers: undefined,
        stumbled_readers: undefined,
        published_notes: notes,
        likes: (count: number) => t('likes', { count }),
        viewing_time: (seconds: number) => duration(seconds, tTable),
      }[series.metric];
      return (
        <StackedColumns
          slim
          names={[name]}
          {...(format !== undefined && { format })}
          columns={series.points.map(({ value }, i) => ({
            ...at(i),
            values: [value === null ? null : Math.round(value)],
          }))}
        />
      );
    }
  }
}
