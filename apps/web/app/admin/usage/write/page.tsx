import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { UsageDistribution, UsageWriting } from '../../../../lib/api';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { getUsageWords } from '../../../../lib/get-usage-words';
import { usageTitle } from '../../../../lib/page-title';
import {
  checkTotals,
  notesReadBy,
  percent,
  recentTotals,
  seriesRange,
  signed,
  usagePath,
  usageView,
} from '../../../../lib/usage-display';
import { useUsageWords } from '../../../../lib/use-usage-words';
import { EmptyState } from '../../../empty-state';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { Bars, StackedColumns } from '../charts';
import { Cohorts, Features, PeoplePerCount, Stumbles } from '../panels';
import { dayBefore, FixedPeriod, Panel, Periods, periodNames, Tabs, Tile } from '../parts';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PAGE = '/admin/usage/write';

export const generateMetadata = usageTitle('write');

/**
 * 利用状況の「書く」。書く人が増えて続いているか、公開の手前で止まっていないか、
 * 書いたノートが読まれて反応をもらっているかを見る。管理者だけが開ける
 */
export default async function UsageWritePage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('UsageParts');
  return (
    <main data-layout="wide">
      <h1>{t('title')}</h1>
      <SkeletonWhenSlow kind="page" content={Write({ searchParams })} />
    </main>
  );
}

async function Write({ searchParams }: { searchParams: SearchParams }) {
  const [t, tParts, words] = await Promise.all([
    getTranslations('UsageWrite'),
    getTranslations('UsageParts'),
    getUsageWords(),
  ]);
  const view = usageView(await searchParams);
  const path = usagePath(PAGE, view);
  const api = await serverApi();
  // 前の 28 日は、今回の始まりの日が分かりしだい読む
  const writing = forAdminPage(path, api.usage.writing({}));
  const before = writing.then(({ from }) =>
    forAdminPage(path, api.usage.writing({ to: dayBefore(from) })),
  );
  const [series, distribution, retention, now, writingBefore] = await Promise.all([
    forAdminPage(
      path,
      api.usage.series({ metric: 'publishers', unit: view.unit, ...seriesRange(view) }),
    ),
    forAdminPage(path, api.usage.distribution({})),
    forAdminPage(path, api.usage.retention()),
    writing,
    before,
  ]);
  // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
  if (series.metric !== 'publishers') throw new Error('頼んだ指標と違う推移が返った');
  if (series.recordedSince === null) {
    return (
      <>
        <Tabs page={PAGE} view={view} />
        <EmptyState>{tParts('empty')}</EmptyState>
      </>
    );
  }
  return (
    <>
      <Tabs page={PAGE} view={view} />
      <FixedPeriod range={now} recordedSince={series.recordedSince} />
      <Tiles
        distribution={distribution}
        writing={now}
        before={writingBefore}
        recordedSince={series.recordedSince}
      />

      <Periods cutoff={distribution.recent.to} page={PAGE} view={view} series={series} />
      <Panel title={t('growth.title')} note={t('growth.note')}>
        <StackedColumns
          slim
          names={[t('growth.continuing'), t('growth.returning'), t('growth.first')]}
          columns={series.points.map((p, i) => ({
            ...periodNames(words, series, i),
            values: [p.continuing, p.returning, p.first],
          }))}
        />
      </Panel>
      <PeoplePerCount
        title={t('perPerson')}
        counted="published"
        people={distribution.people}
        distribution={distribution.published}
      />
      <div className="grid gap-x-4 md:grid-cols-2">
        <div className="min-w-0">
          <FixedPeriod range={now.followed} recordedSince={series.recordedSince} />
          <Checks followed={now.followed} />
        </div>
        <div className="min-w-0">
          <FixedPeriod range={now} recordedSince={series.recordedSince} />
          <Stumbles title={t('stumbles.title')} note={t('stumbles.note')} stumbles={now.stumbles} />
        </div>
        <Readers followed={now.followed} />
        <Reactions followed={now.followed} />
      </div>
      <Cohorts
        title={t('cohorts.title')}
        note={t('cohorts.note')}
        started={t('cohorts.started')}
        empty={t('cohorts.empty')}
        cohorts={retention.publishers}
      />
      <Features title={t('features')} features={now.features} />
    </>
  );
}

function Tiles({
  distribution,
  writing: { publications, followed, to },
  before,
  recordedSince,
}: {
  distribution: UsageDistribution;
  writing: UsageWriting;
  before: UsageWriting;
  recordedSince: string;
}) {
  const t = useTranslations('UsageWrite');
  const missing = recordedSince > to;
  const { rangeLabel } = useUsageWords();
  const { used } = recentTotals(distribution);
  const checks = checkTotals(followed.checks);
  // 前の 28 日がまるごと記録にあるときだけ比べる
  const publishedBefore = before.from >= recordedSince ? before.publications.people : null;
  const readBefore = before.followed.from >= recordedSince ? before.followed : null;
  const share = { percent: percent(publications.people, used) };
  return (
    <dl className="m-0 mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile
        missing={missing}
        label={t('publishers.label')}
        value={t('publishers.count', { count: publications.people })}
      >
        {publishedBefore === null
          ? t('publishers.share', share)
          : t('publishers.shareCompared', {
              ...share,
              diff: signed(publications.people - publishedBefore),
            })}
      </Tile>
      <Tile
        missing={missing}
        label={t('published.label')}
        value={t('published.count', { count: publications.count })}
      >
        {publications.people > 0 &&
          t('published.perPerson', {
            count: (publications.count / publications.people).toFixed(1),
          })}
      </Tile>
      <Tile
        missing={recordedSince > followed.to && checks.all === 0}
        label={t('checked.label')}
        value={percent(checks.published, checks.all)}
      >
        {rangeLabel(followed)}{' '}
        {t('checked.ratio', { all: checks.all, published: checks.published })}
      </Tile>
      <Tile label={t('readBy.label')} value={percent(notesReadBy(3, followed), followed.notes)}>
        {rangeLabel(followed)}{' '}
        {readBefore === null || readBefore.notes === 0
          ? t('readBy.period')
          : t('readBy.periodCompared', {
              percent: percent(notesReadBy(3, readBefore), readBefore.notes),
            })}
      </Tile>
    </dl>
  );
}

function Checks({ followed: { checks, ...range } }: { followed: UsageWriting['followed'] }) {
  const t = useTranslations('UsageWrite');
  const { rangeLabel } = useUsageWords();
  const { all } = checkTotals(checks);
  const rows = [
    [t('checks.direct'), checks.direct],
    [t('checks.reopened'), checks.reopened],
    [t('checks.unpublished'), checks.unpublished],
  ] as const;
  return (
    <Panel title={t('checks.title')} note={t('checks.note', { range: rangeLabel(range) })}>
      {all === 0 ? (
        <EmptyState>{t('checks.empty')}</EmptyState>
      ) : (
        <Bars
          rows={rows.map(([name, count]) => ({
            name,
            values: [count],
            text: t('checks.count', { count }),
            note: percent(count, all),
          }))}
        />
      )}
    </Panel>
  );
}

function Readers({
  followed: { notes, readers, ...range },
}: {
  followed: UsageWriting['followed'];
}) {
  const t = useTranslations('UsageWrite');
  const { binLabel, rangeLabel } = useUsageWords();
  return (
    <Panel title={t('readers.title')} note={t('readers.note', { range: rangeLabel(range), notes })}>
      {notes === 0 ? (
        <EmptyState>{t('readers.empty')}</EmptyState>
      ) : (
        <Bars
          rows={readers.map((bin) => ({
            name: binLabel(bin, 'people'),
            values: [bin.notes],
            text: t('readers.count', { count: bin.notes }),
            note: percent(bin.notes, notes),
          }))}
        />
      )}
    </Panel>
  );
}

function Reactions({
  followed: { notes, reactions, ...range },
}: {
  followed: UsageWriting['followed'];
}) {
  const t = useTranslations('UsageWrite');
  const { rangeLabel, reactionLabel } = useUsageWords();
  const rows = [
    ...reactions.days.map((bin) => ({ name: reactionLabel(bin), count: bin.notes })),
    { name: t('reactions.none'), count: reactions.none },
  ];
  return (
    <Panel
      title={t('reactions.title')}
      note={t('reactions.note', { range: rangeLabel(range), notes })}
    >
      {notes === 0 ? (
        <EmptyState>{t('reactions.empty')}</EmptyState>
      ) : (
        <Bars
          rows={rows.map(({ name, count }) => ({
            name,
            values: [count],
            text: t('reactions.count', { count }),
            note: percent(count, notes),
          }))}
        />
      )}
    </Panel>
  );
}
