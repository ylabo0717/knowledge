import { USAGE_FOLLOW_DAYS } from '@knowledge/contract';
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

/** 公開や確認のあとを追う数字。追い終わった分だけを数えるよう、上の数字と同じく、選んだ期間をその日数だけ前へずらす */
const FOLLOWED: readonly Trend[] = ['publish_checks', 'well_read_notes'];

/** 上の数字と同じ範囲の推移を読む */
export async function readTrend(
  api: Awaited<ReturnType<typeof serverApi>>,
  path: string,
  { trend, period: { from, to, unit } }: Choice,
): Promise<TrendData> {
  const back = FOLLOWED.includes(trend) ? USAGE_FOLLOW_DAYS : 0;
  const range = { from: shiftDay(from, -back), to: shiftDay(to, -back) };
  const metric = trend === 'read_notes' ? 'reads' : trend;
  return { range, series: await forAdminPage(path, api.usage.series({ metric, unit, ...range })) };
}

export interface TrendData {
  range: DayRange;
  series: UsageSeries;
}

/** 上で選んだ数字の推移。数字と推移を別々に読み解かなくてよいよう、範囲はタイルとそろえる。数え方もそろえるが、
 * 全体と読むの人数だけは、いまは無効にした人の分、タイルのほうが少ないことがある */
export function TrendPanel({ range, series, ...choice }: Choice & TrendData) {
  const t = useTranslations('UsageTrend');
  const { recordGap } = useUsageWords();
  const { trend } = choice;
  const gap = series.recordedSince === null ? undefined : recordGap(range, series.recordedSince);
  return (
    <Panel title={t('title', { name: t(`name.${trend}`) })} note={t(`note.${trend}`)}>
      <Units {...choice} />
      {series.points.length === 0 ? (
        <EmptyState>{gap ?? t('empty')}</EmptyState>
      ) : (
        <>
          <Chart trend={trend} series={series} range={range} />
          {gap !== undefined && <p className="m-0 mt-2 text-label text-muted">{gap}</p>}
        </>
      )}
    </Panel>
  );
}

function Chart({ trend, series, range }: TrendData & { trend: Trend }) {
  const t = useTranslations('UsageTrend');
  const tTable = useTranslations('UsageTable');
  const words = useUsageWords();
  const names = [t(`name.${trend}`)];
  const at = (i: number) => periodNames(words, series, i, range);
  const bars = (values: (number | null)[], format?: (value: number) => string) => (
    <StackedColumns
      slim
      names={names}
      {...(format !== undefined && { format })}
      columns={values.map((value, i) => ({ ...at(i), values: [value] }))}
    />
  );
  const ratios = (points: { rate: number | null; of: number }[]) => (
    <RateLines
      names={names}
      points={points.map(({ rate, of }, i) => ({ ...at(i), rates: [rate], of }))}
    />
  );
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
      return ratios(
        series.points.map(({ quests, found }) => ({
          rate: quests === 0 ? null : found / quests,
          of: quests,
        })),
      );
    case 'publish_checks':
    case 'well_read_notes':
      return ratios(series.points.map(({ value, of }) => ({ rate: value, of: of ?? 0 })));
    case 'reads':
      return trend === 'reads'
        ? bars(
            series.points.map((p) => p.reads),
            (count) => t('reads', { count }),
          )
        : bars(
            series.points.map((p) => p.notes),
            notes,
          );
    case 'visits':
      // 人の内訳と並べて、people.tsx の欄で見せる
      return null;
    default: {
      const format = {
        readers: undefined,
        stumbled_readers: undefined,
        published_notes: notes,
        likes: (count: number) => t('likes', { count }),
        viewing_time: (seconds: number) => duration(seconds, tTable),
      }[series.metric];
      return bars(
        series.points.map(({ value }) => value && Math.round(value)),
        format,
      );
    }
  }
}
