import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { UsageDistribution, UsageRetention } from '../../../lib/api';
import { forAdminPage, serverApi } from '../../../lib/api-server';
import { getUsageWords } from '../../../lib/get-usage-words';
import { usageTitle } from '../../../lib/page-title';
import {
  nextMonthReturns,
  percent,
  recentTotals,
  seriesRange,
  signed,
  usagePath,
  usageView,
} from '../../../lib/usage-display';
import { useUsageWords } from '../../../lib/use-usage-words';
import { EmptyState } from '../../empty-state';
import { ScrollArea } from '../../scroll-area';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import {
  columnHeader,
  dataCell,
  numberCell,
  numberColumnHeader,
  rowHeader,
  table,
} from '../../styles';
import { Bars, RateLines, StackedColumns } from './charts';
import { Cohorts } from './panels';
import { dayBefore, FixedPeriod, Panel, Periods, periodNames, Tabs, Tile } from './parts';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export const generateMetadata = usageTitle('all');

/**
 * 利用状況。使う人が増えて定着しているか、読む人が書く人になっているかを見る。
 * 管理者だけが開ける。出すのは人数と割合だけで、だれのものかは出さない
 */
export default async function UsagePage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('UsageParts');
  return (
    <main data-layout="wide">
      <h1>{t('title')}</h1>
      <SkeletonWhenSlow kind="page" content={Usage({ searchParams })} />
    </main>
  );
}

async function Usage({ searchParams }: { searchParams: SearchParams }) {
  const [t, tParts, words] = await Promise.all([
    getTranslations('UsageOverall'),
    getTranslations('UsageParts'),
    getUsageWords(),
  ]);
  const view = usageView(await searchParams);
  const path = usagePath('/admin/usage', view);
  const api = await serverApi();
  const range = { unit: view.unit, ...seriesRange(view) };
  const [active, frequency, distribution, retention] = await Promise.all([
    forAdminPage(path, api.usage.series({ metric: 'active_users', ...range })),
    forAdminPage(path, api.usage.series({ metric: 'frequency', ...range })),
    forAdminPage(path, api.usage.distribution({})),
    forAdminPage(path, api.usage.retention()),
  ]);
  if (active.metric !== 'active_users' || frequency.metric !== 'frequency') {
    // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
    throw new Error('頼んだ指標と違う推移が返った');
  }
  if (active.recordedSince === null) {
    return <EmptyState>{tParts('empty')}</EmptyState>;
  }
  const { recent } = distribution;
  const [before, now] = await Promise.all([
    forAdminPage(path, api.usage.distribution({ to: dayBefore(recent.from) })),
    forAdminPage(
      path,
      api.usage.series({ metric: 'frequency', unit: 'day', from: recent.to, to: recent.to }),
    ),
  ]);
  return (
    <>
      <Tabs page="/admin/usage" view={view} />
      <FixedPeriod range={recent} recordedSince={active.recordedSince} />
      <Tiles
        distribution={distribution}
        // 前の 28 日がまるごと記録にあるときだけ比べる
        before={before.recent.from >= active.recordedSince ? before : null}
        frequency={now.metric === 'frequency' ? now.points[0] : undefined}
        retention={retention}
      />

      <Periods cutoff={recent.to} page="/admin/usage" view={view} series={active} />
      <Panel title={t('growth.title')} note={t('growth.note')}>
        <StackedColumns
          slim
          names={[t('growth.continuing'), t('growth.returning'), t('growth.first')]}
          columns={active.points.map((p, i) => ({
            ...periodNames(words, active, i),
            values: [p.continuing, p.returning, p.first],
          }))}
        />
      </Panel>
      <Panel title={t('frequency.title')} note={t('frequency.note')}>
        <RateLines
          names={[t('frequency.weekly'), t('frequency.daily')]}
          points={frequency.points.map((p, i) => ({
            ...periodNames(words, frequency, i),
            rates: [p.weekly, p.daily],
          }))}
        />
      </Panel>
      <DaysUsed distribution={distribution} />
      {active.recordedSince <= recent.to ? (
        <Segments distribution={distribution} />
      ) : (
        <FixedPeriod range={recent} recordedSince={active.recordedSince} />
      )}
      <div className="grid gap-x-4 md:grid-cols-2">
        <Steps steps={retention.steps} />
        <Weekly weekly={retention.weekly} />
      </div>
      <Cohorts
        title={t('cohorts.title')}
        note={t('cohorts.note')}
        started={t('cohorts.started')}
        empty={t('cohorts.empty')}
        cohorts={retention.cohorts}
      />
    </>
  );
}

function Tiles({
  distribution,
  before,
  frequency,
  retention,
}: {
  distribution: UsageDistribution;
  before: UsageDistribution | null;
  frequency: { weekly: number | null; daily: number | null } | undefined;
  retention: UsageRetention;
}) {
  const t = useTranslations('UsageOverall');
  const { periodLabel } = useUsageWords();
  const totals = recentTotals(distribution);
  const recorded =
    distribution.recordedSince !== null && distribution.recordedSince <= distribution.recent.to;
  const share = { people: totals.people, percent: percent(totals.used, totals.people) };
  const [latest, previous] = nextMonthReturns(retention.cohorts);
  const rate = (value: number | null | undefined) =>
    value === null || value === undefined ? '−' : percent(value, 1);
  const signedUp = ({ month, people }: { month: string; people: number }) => ({
    month: periodLabel('month', month, month),
    people,
  });
  return (
    <dl className="m-0 mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile
        label={t('used.label')}
        value={recorded ? t('used.count', { count: totals.used }) : '−'}
      >
        {!recorded
          ? null
          : before === null
            ? t('used.share', share)
            : t('used.shareCompared', {
                ...share,
                diff: signed(totals.used - recentTotals(before).used),
              })}
      </Tile>
      <Tile label={t('rate.label')} value={rate(frequency?.weekly)}>
        {t('rate.daily', { daily: rate(frequency?.daily) })}
      </Tile>
      <Tile
        label={t('readersPublishers.label')}
        value={
          !recorded
            ? '−'
            : t.rich('readersPublishers.count', {
                readers: totals.readers,
                publishers: totals.publishers,
                span: (count) => <span className="whitespace-nowrap">{count}</span>,
              })
        }
      >
        {recorded &&
          t('readersPublishers.share', {
            readers: percent(totals.readers, totals.used),
            publishers: percent(totals.publishers, totals.used),
          })}
      </Tile>
      <Tile
        label={t('retention.label')}
        value={latest === undefined ? '−' : percent(latest.returned, latest.people)}
      >
        {latest === undefined
          ? t('retention.empty')
          : previous === undefined
            ? t('retention.latest', signedUp(latest))
            : t('retention.latestAndPrevious', {
                ...signedUp(latest),
                previousMonth: periodLabel('month', previous.month, previous.month),
                previousRate: percent(previous.returned, previous.people),
              })}
      </Tile>
    </dl>
  );
}

function DaysUsed({ distribution: { people, daysUsed } }: { distribution: UsageDistribution }) {
  const t = useTranslations('UsageOverall');
  const { binLabel, daysUsedNote, rangeLabel } = useUsageWords();
  return (
    <Panel
      title={t('daysUsed.title')}
      note={t('daysUsed.note', { daysUsed: rangeLabel(daysUsed), people })}
    >
      <StackedColumns
        names={[t('daysUsed.before'), t('daysUsed.within')]}
        columns={daysUsed.bins.map((bin) => ({
          key: String(bin.min),
          label: binLabel(bin, 'days'),
          note: daysUsedNote(bin),
          values: [bin.registeredBefore, bin.registeredWithin],
        }))}
      />
    </Panel>
  );
}

function Segments({ distribution }: { distribution: UsageDistribution }) {
  const t = useTranslations('UsageOverall');
  const { binLabel, entranceLabel, rangeLabel, segmentName } = useUsageWords();
  const { reads } = recentTotals(distribution);
  const count = (people: number) => t('segments.count', { count: people });
  return (
    <Panel
      title={t('segments.title')}
      note={t('segments.note', { recent: rangeLabel(distribution.recent) })}
    >
      <ScrollArea label={t('segments.title')} className="mt-3">
        <table className={table}>
          <thead>
            <tr>
              <th scope="col" className={columnHeader}>
                {t('segments.group')}
              </th>
              {(['people', 'reads', 'readers', 'publishers', 'found'] as const).map((name) => (
                <th key={name} scope="col" className={numberColumnHeader}>
                  {t(`segments.${name}`)}
                </th>
              ))}
              <th scope="col" className={`${columnHeader} pl-6`}>
                {t('segments.entrance')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('segments.newcomers')}
              </th>
            </tr>
          </thead>
          <tbody>
            {distribution.recent.segments.map((s) => {
              const used = s.min > 0;
              return (
                <tr key={s.min}>
                  <th scope="row" className={rowHeader}>
                    {segmentName(s)}
                    <span className="ml-1 whitespace-nowrap font-normal text-muted">
                      {binLabel(s, 'days')}
                    </span>
                  </th>
                  <td className={numberCell}>{count(s.people)}</td>
                  <td className={numberCell}>{used ? percent(s.reads, reads) : '−'}</td>
                  <td className={numberCell}>{used ? count(s.readers) : '−'}</td>
                  <td className={numberCell}>{used ? count(s.publishers) : '−'}</td>
                  <td className={numberCell}>{percent(s.found, s.quests)}</td>
                  <td className={`${dataCell} pl-6`}>
                    {s.topEntrance === null ? '−' : entranceLabel(s.topEntrance)}
                  </td>
                  <td className={numberCell}>{count(s.newcomers)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </ScrollArea>
    </Panel>
  );
}

function Steps({ steps }: { steps: UsageRetention['steps'] }) {
  const t = useTranslations('UsageOverall');
  return (
    <Panel title={t('steps.title')} note={t('steps.note')}>
      {steps.people === 0 ? (
        <EmptyState>{t('steps.empty')}</EmptyState>
      ) : (
        <Bars
          rows={[
            { name: t('steps.registered'), people: steps.people },
            { name: t('steps.read'), people: steps.read },
            { name: t('steps.published'), people: steps.published },
            { name: t('steps.reacted'), people: steps.reacted },
            { name: t('steps.publishedTwice'), people: steps.publishedTwice },
          ].map(({ name, people }, i) => ({
            name,
            values: [people],
            text: t('steps.count', { count: people }),
            ...(i > 0 && { note: percent(people, steps.people) }),
          }))}
        />
      )}
    </Panel>
  );
}

function Weekly({ weekly: { people, returned } }: { weekly: UsageRetention['weekly'] }) {
  const t = useTranslations('UsageOverall');
  return (
    <Panel title={t('weekly.title')} note={t('weekly.note', { people })}>
      {people === 0 ? (
        <EmptyState>{t('weekly.empty')}</EmptyState>
      ) : (
        <RateLines
          names={[t('weekly.used')]}
          points={returned.map((count, i) => ({
            key: String(i),
            label: t('weekly.week', { week: i + 1 }),
            rates: [count / people],
          }))}
        />
      )}
    </Panel>
  );
}
