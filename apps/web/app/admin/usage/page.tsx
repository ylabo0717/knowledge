import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { Words } from '../../../i18n/words';
import type { UsageDistribution, UsageRetention } from '../../../lib/api';
import { forAdminPage } from '../../../lib/api-server';
import { getUsageWords } from '../../../lib/get-usage-words';
import { usageTitle } from '../../../lib/page-title';
import { nextMonthReturns, percent, recentTotals, signed } from '../../../lib/usage-display';
import type { UsageWords } from '../../../lib/usage-words';
import { useUsageWords } from '../../../lib/use-usage-words';
import { EmptyState } from '../../empty-state';
import { ScrollArea } from '../../scroll-area';
import { ItemName } from '../../settings/item-name';
import { SkeletonWhenSlow } from '../../skeleton-when-slow';
import {
  columnHeader,
  dataCell,
  numberCell,
  numberColumnHeader,
  rowHeader,
  table,
} from '../../styles';
import { AdminHeader } from '../admin-header';
import { Bars, RateLines, StackedColumns } from './charts';
import { openUsage } from './open-usage';
import { Cohorts, PeoplePerCount } from './panels';
import { NoRecords, Panel, periodNames, Tile, Units, UsageTop } from './parts';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PAGE = '/admin/usage';

export const generateMetadata = usageTitle('all');

/**
 * 利用状況。使う人が増えて定着しているか、読む人が書く人になっているかを見る。
 * 管理者だけが開ける。出すのは人数と割合だけで、だれのものかは出さない
 */
export default async function UsagePage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('UsageParts');
  return (
    <main data-layout="wide">
      <AdminHeader title={t('title')} />
      <SkeletonWhenSlow kind="page" content={Usage({ searchParams })} />
    </main>
  );
}

async function Usage({ searchParams }: { searchParams: SearchParams }) {
  const [t, words] = await Promise.all([getTranslations('UsageOverall'), getUsageWords()]);
  const { api, path, recordedSince, period, choice } = await openUsage(PAGE, searchParams);
  if (recordedSince === null || recordedSince > period.to) {
    return (
      <>
        <UsageTop {...choice} period={period} />
        <NoRecords period={period} recordedSince={recordedSince} />
      </>
    );
  }
  const { before, from, to } = period;
  const range = { unit: period.unit, from, to };
  const [active, frequency, distribution, retention, distributionBefore, now] = await Promise.all([
    forAdminPage(path, api.usage.series({ metric: 'active_users', ...range })),
    forAdminPage(path, api.usage.series({ metric: 'frequency', ...range })),
    forAdminPage(path, api.usage.distribution({ from, to })),
    forAdminPage(path, api.usage.retention()),
    before && forAdminPage(path, api.usage.distribution(before)),
    forAdminPage(path, api.usage.series({ metric: 'frequency', unit: 'day', from: to, to })),
  ]);
  if (active.metric !== 'active_users' || frequency.metric !== 'frequency') {
    // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
    throw new Error('頼んだ指標と違う推移が返った');
  }
  return (
    <>
      <UsageTop {...choice} period={period} />
      <Tiles
        distribution={distribution}
        before={distributionBefore}
        frequency={now.metric === 'frequency' ? now.points[0] : undefined}
      />
      <Units {...choice} period={period} />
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
      <Segments distribution={distribution} />

      <h2 className="mt-10 mb-0">
        <ItemName label={t('lasting')} help={t('lastingHelp')}>
          {t('lasting')}
        </ItemName>
      </h2>
      <PeoplePerCount title={t('daysUsed.title')} counted="daysUsed" distribution={distribution} />
      <div className="grid gap-x-4 md:grid-cols-2">
        <Steps steps={retention.steps} />
        <Weekly weekly={retention.weekly} />
      </div>
      <Cohorts
        title={t('cohorts.title')}
        note={t('cohorts.note')}
        latest={latestReturns(retention.cohorts, t, words)}
        started={t('cohorts.started')}
        empty={t('cohorts.empty')}
        cohorts={retention.cohorts}
      />
    </>
  );
}

/** いちばん新しい月に登録した人の、翌月の定着率。翌月がまだ終わっていなければ undefined */
function latestReturns(
  cohorts: UsageRetention['cohorts'],
  t: Words<'UsageOverall'>,
  { periodLabel }: UsageWords,
): string | undefined {
  const [latest, previous] = nextMonthReturns(cohorts);
  if (latest === undefined) return undefined;
  const signedUp = {
    month: periodLabel('month', latest.month, latest.month),
    people: latest.people,
    rate: percent(latest.returned, latest.people),
  };
  return previous === undefined
    ? t('retention.latest', signedUp)
    : t('retention.latestAndPrevious', {
        ...signedUp,
        previousMonth: periodLabel('month', previous.month, previous.month),
        previousRate: percent(previous.returned, previous.people),
      });
}

function Tiles({
  distribution,
  before,
  frequency,
}: {
  distribution: UsageDistribution;
  before: UsageDistribution | null;
  frequency: { weekly: number | null; daily: number | null } | undefined;
}) {
  const t = useTranslations('UsageOverall');
  const totals = recentTotals(distribution);
  const totalsBefore = before && recentTotals(before);
  const rate = (value: number | null | undefined) =>
    value === null || value === undefined ? '−' : percent(value, 1);
  const registered = { people: totals.people, percent: percent(totals.used, totals.people) };
  return (
    <dl className="m-0 mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile label={t('used.label')} value={t('used.count', { count: totals.used })}>
        {totalsBefore === null
          ? t('used.share', registered)
          : t('used.shareCompared', {
              ...registered,
              diff: signed(totals.used - totalsBefore.used),
            })}
      </Tile>
      {(['readers', 'publishers'] as const).map((name) => {
        const share = { percent: percent(totals[name], totals.used) };
        return (
          <Tile
            key={name}
            label={t(`${name}.label`)}
            value={t(`${name}.count`, { count: totals[name] })}
          >
            {totalsBefore === null
              ? t(`${name}.share`, share)
              : t(`${name}.shareCompared`, {
                  ...share,
                  diff: signed(totals[name] - totalsBefore[name]),
                })}
          </Tile>
        );
      })}
      <Tile label={t('rate.label')} help={t('rate.help')} value={rate(frequency?.weekly)}>
        {t('rate.daily', { daily: rate(frequency?.daily) })}
      </Tile>
    </dl>
  );
}

function Segments({ distribution }: { distribution: UsageDistribution }) {
  const t = useTranslations('UsageOverall');
  const { binLabel, entranceLabel, segmentName } = useUsageWords();
  const { reads } = recentTotals(distribution);
  const count = (people: number) => t('segments.count', { count: people });
  return (
    <Panel title={t('segments.title')} note={t('segments.note')}>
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
              const used = s.group !== 'never';
              return (
                <tr key={s.group}>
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
