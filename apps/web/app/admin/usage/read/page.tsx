import { USAGE_ITEMS_MAX } from '@knowledge/contract';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { getTranslations } from 'next-intl/server';
import type { UsageDistribution, UsageReading, UsageSearches } from '../../../../lib/api';
import { forAdminPage, serverApi } from '../../../../lib/api-server';
import { getUsageWords } from '../../../../lib/get-usage-words';
import { usageTitle } from '../../../../lib/page-title';
import { canParaphrase, isParaphrased } from '../../../../lib/search-paraphrases';
import {
  duration,
  percent,
  questRows,
  questTotals,
  recentTotals,
  seriesRange,
  signed,
  usagePath,
  usageView,
} from '../../../../lib/usage-display';
import { useUsageWords } from '../../../../lib/use-usage-words';
import { EmptyState } from '../../../empty-state';
import { SkeletonWhenSlow } from '../../../skeleton-when-slow';
import { columnHeader, dataCell, numberCell, numberColumnHeader, rowHeader } from '../../../styles';
import { Bars, RateLines } from '../charts';
import { LongTable } from '../long-table';
import { Features, PeoplePerCount, Stumbles } from '../panels';
import { dayBefore, FixedPeriod, Panel, Periods, periodNames, Tabs, Tile } from '../parts';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const PAGE = '/admin/usage/read';

export const generateMetadata = usageTitle('read');

/**
 * 利用状況の「読む」。探しものが見つかっているか、どこから開いて、どのくらい読んでいるかを見る。
 * 管理者だけが開ける。検索した言葉は、だれが探したかを付けずに出す
 */
export default async function UsageReadPage({ searchParams }: { searchParams: SearchParams }) {
  const t = await getTranslations('UsageParts');
  return (
    <main data-layout="wide">
      <h1>{t('title')}</h1>
      <SkeletonWhenSlow kind="page" content={Read({ searchParams })} />
    </main>
  );
}

async function Read({ searchParams }: { searchParams: SearchParams }) {
  const [t, tParts, words] = await Promise.all([
    getTranslations('UsageRead'),
    getTranslations('UsageParts'),
    getUsageWords(),
  ]);
  const view = usageView(await searchParams);
  const path = usagePath(PAGE, view);
  const api = await serverApi();
  // 前の 28 日は、今回の始まりの日が分かりしだい読む。言葉の集計（いちばん重い）は待たない
  const reading = forAdminPage(path, api.usage.reading({}));
  const before = reading.then(({ from }) => {
    const to = dayBefore(from);
    return Promise.all([
      forAdminPage(path, api.usage.distribution({ to })),
      forAdminPage(path, api.usage.reading({ to })),
    ]);
  });
  const [
    series,
    distribution,
    searches,
    now,
    settings,
    { keepSearchWords },
    [distributionBefore, readingBefore],
  ] = await Promise.all([
    forAdminPage(
      path,
      api.usage.series({ metric: 'quests', unit: view.unit, ...seriesRange(view) }),
    ),
    forAdminPage(path, api.usage.distribution({})),
    forAdminPage(path, api.usage.searches({ limit: USAGE_ITEMS_MAX })),
    reading,
    forAdminPage(path, api.admin.settings.get()),
    forAdminPage(path, api.admin.usageRecords.get()),
    before,
  ]);
  // biome-ignore lint/plugin: 開発者に向けた文で、画面には出ない
  if (series.metric !== 'quests') throw new Error('頼んだ指標と違う推移が返った');
  if (series.recordedSince === null) {
    return (
      <>
        <Tabs page={PAGE} view={view} />
        <EmptyState>{tParts('empty')}</EmptyState>
      </>
    );
  }
  /** 言葉が 1 つもないときの文 */
  const noWords = t(keepSearchWords ? 'noWords' : 'wordsNotKept');
  return (
    <>
      <Tabs page={PAGE} view={view} />
      <FixedPeriod range={now} recordedSince={series.recordedSince} />
      <Tiles
        distribution={distribution}
        searches={searches}
        reading={now}
        // 前の 28 日がまるごと記録にあるときだけ比べる
        before={
          readingBefore.from >= series.recordedSince
            ? {
                readers: recentTotals(distributionBefore).readers,
                stumbled: readingBefore.stumbles.people,
              }
            : null
        }
      />
      <div className="grid gap-x-4 md:grid-cols-2">
        <Quests searches={searches} wordsKept={keepSearchWords} />
        <Stumbles title={t('stumbles.title')} note={t('stumbles.note')} stumbles={now.stumbles} />
        <UnfoundWords words={searches.words} none={noWords} />
        <RetriedWords
          retried={searches.retried}
          paraphrases={settings.searchParaphrases}
          none={noWords}
        />
      </div>

      <Periods cutoff={distribution.recent.to} page={PAGE} view={view} series={series} />
      <Panel title={t('foundRate.title')} note={t('foundRate.note')}>
        <RateLines
          names={[t('foundRate.found')]}
          points={series.points.map((p, i) => ({
            ...periodNames(words, series, i),
            rates: [p.quests === 0 ? null : p.found / p.quests],
          }))}
        />
      </Panel>
      <PeoplePerCount
        title={t('perPerson')}
        counted="reads"
        people={distribution.people}
        distribution={distribution.reads}
      />
      <FixedPeriod range={now} recordedSince={series.recordedSince} />
      <div className="grid gap-x-4 md:grid-cols-2">
        <Entrances reading={now} />
        <ViewingTime openings={now.openings} />
      </div>
      <Features title={t('features')} features={now.features} />
    </>
  );
}

function Tiles({
  distribution,
  searches,
  reading: { openings, stumbles },
  before,
}: {
  distribution: UsageDistribution;
  searches: UsageSearches;
  reading: UsageReading;
  before: { readers: number; stumbled: number } | null;
}) {
  const t = useTranslations('UsageRead');
  const tTable = useTranslations('UsageTable');
  const missing =
    distribution.recordedSince === null || distribution.recordedSince > distribution.recent.to;
  const { readers, used, reads } = recentTotals(distribution);
  const quests = questTotals(searches.quests);
  const share = { percent: percent(readers, used) };
  return (
    <dl className="m-0 mt-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Tile
        missing={missing && readers === 0}
        label={t('readers.label')}
        value={t('readers.count', { count: readers })}
      >
        {before === null
          ? t('readers.share', share)
          : t('readers.shareCompared', { ...share, diff: signed(readers - before.readers) })}
      </Tile>
      <Tile
        label={t('time.label')}
        value={openings.averageSeconds === null ? '−' : duration(openings.averageSeconds, tTable)}
      >
        {readers === 0
          ? t('time.average')
          : t('time.averageAndCount', { count: (reads / readers).toFixed(1) })}
      </Tile>
      <Tile
        missing={missing && quests.all === 0}
        label={t('found.label')}
        value={percent(quests.found, quests.all)}
      >
        {t('found.ratio', { all: quests.all, found: quests.found })}
      </Tile>
      <Tile
        missing={missing && stumbles.people === 0}
        label={t('stumbled.label')}
        value={t('stumbled.count', { count: stumbles.people })}
      >
        {before === null
          ? t('stumbled.period')
          : t('stumbled.periodCompared', { diff: signed(stumbles.people - before.stumbled) })}
      </Tile>
    </dl>
  );
}

function Quests({
  searches: { quests, ...range },
  wordsKept,
}: {
  searches: UsageSearches;
  wordsKept: boolean;
}) {
  const t = useTranslations('UsageRead');
  const { rangeLabel } = useUsageWords();
  const { all } = questTotals(quests);
  return (
    <Panel title={t('quests.title')} note={t('quests.note', { range: rangeLabel(range) })}>
      {all === 0 ? (
        <EmptyState>{t('quests.empty')}</EmptyState>
      ) : (
        <Bars
          rows={questRows(quests, wordsKept).map(([outcome, count]) => ({
            name: t(`quests.${outcome}`),
            values: [count],
            text: t('quests.count', { count }),
            note: percent(count, all),
          }))}
        />
      )}
    </Panel>
  );
}

function UnfoundWords({ words, none }: { words: UsageSearches['words']; none: string }) {
  const t = useTranslations('UsageRead');
  const { unfoundEnd } = useUsageWords();
  // 見つからずに終わった数の多い順に並んでいる
  const unfound = words.items.filter((w) => w.unfoundPeople > 0);
  return (
    <Panel title={t('unfound.title')} note={t('unfound.note')}>
      {unfound.length === 0 ? (
        <EmptyState>{none}</EmptyState>
      ) : (
        <LongTable
          label={t('unfound.title')}
          // 見つからずに終わった言葉から並ぶので、すべてがそうなら、入りきらなかった分にもある
          cut={unfound.length === words.items.length && words.total > words.items.length}
          head={
            <>
              <th scope="col" className={columnHeader}>
                {t('unfound.words')}
              </th>
              <th scope="col" className={columnHeader}>
                {t('unfound.end')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('unfound.times')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('unfound.people')}
              </th>
            </>
          }
          rows={unfound.map(({ q, quests, unfoundPeople }) => (
            <tr key={q}>
              <th scope="row" className={`${rowHeader} font-normal`}>
                <Link href={`/search?${new URLSearchParams({ q })}`}>{q}</Link>
              </th>
              <td className={`${dataCell} whitespace-nowrap`}>{unfoundEnd(quests)}</td>
              <td className={numberCell}>{questTotals(quests).unfound}</td>
              <td className={numberCell}>{unfoundPeople}</td>
            </tr>
          ))}
        />
      )}
    </Panel>
  );
}

function RetriedWords({
  retried,
  paraphrases,
  none,
}: {
  retried: UsageSearches['retried'];
  paraphrases: string[][];
  none: string;
}) {
  const t = useTranslations('UsageRead');
  return (
    <Panel title={t('retried.title')} note={t('retried.note')}>
      {retried.items.length === 0 ? (
        <EmptyState>{none}</EmptyState>
      ) : (
        <LongTable
          label={t('retried.title')}
          cut={retried.total > retried.items.length}
          head={
            <>
              <th scope="col" className={columnHeader}>
                {t('retried.first')}
              </th>
              <th scope="col" className={columnHeader}>
                {t('retried.found')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('retried.people')}
              </th>
              <td className={columnHeader} />
            </>
          }
          rows={retried.items.map(({ first, found, people }) => (
            <tr key={`${first}\n${found}`}>
              <th scope="row" className={`${rowHeader} font-normal`}>
                {first}
              </th>
              <td className={dataCell}>{found}</td>
              <td className={numberCell}>{people}</td>
              <td className={`${dataCell} whitespace-nowrap text-right`}>
                {isParaphrased(paraphrases, [first, found]) ? (
                  <span className="text-muted">{t('retried.registered')}</span>
                ) : (
                  canParaphrase([first, found]) && (
                    <Link
                      href={`/admin/settings?${new URLSearchParams([
                        ['same', first],
                        ['same', found],
                      ])}`}
                    >
                      {t('retried.add')}
                    </Link>
                  )
                )}
              </td>
            </tr>
          ))}
        />
      )}
    </Panel>
  );
}

function Entrances({ reading: { entrances, openings } }: { reading: UsageReading }) {
  const t = useTranslations('UsageRead');
  const { entranceLabel } = useUsageWords();
  return (
    <Panel title={t('entrances.title')} note={t('entrances.note', { people: openings.people })}>
      {entrances.length === 0 ? (
        <EmptyState>{t('entrances.empty')}</EmptyState>
      ) : (
        <Bars
          rows={entrances.map(({ from, people }) => ({
            name: entranceLabel(from),
            values: [people],
            text: t('entrances.count', { count: people }),
          }))}
        />
      )}
    </Panel>
  );
}

function ViewingTime({ openings: { count, seconds } }: { openings: UsageReading['openings'] }) {
  const t = useTranslations('UsageRead');
  const { secondsLabel } = useUsageWords();
  return (
    <Panel title={t('viewing.title')} note={t('viewing.note', { count })}>
      {count === 0 ? (
        <EmptyState>{t('viewing.empty')}</EmptyState>
      ) : (
        <Bars
          rows={seconds.map((bin) => ({
            name: secondsLabel(bin),
            values: [bin.count],
            text: t('viewing.count', { count: bin.count }),
            note: percent(bin.count, count),
          }))}
        />
      )}
    </Panel>
  );
}
