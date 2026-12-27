import { useTranslations } from 'next-intl';
import type {
  UsageDistribution,
  UsageReading,
  UsageRetention,
  UsageWriting,
} from '../../../lib/api';
import { heatLevel, percent } from '../../../lib/usage-display';
import { useUsageWords } from '../../../lib/use-usage-words';
import { EmptyState } from '../../empty-state';
import { ScrollArea } from '../../scroll-area';
import { columnHeader, numberCell, numberColumnHeader, rowHeader, table } from '../../styles';
import { Bars, StackedColumns } from './charts';
import { LongTable } from './long-table';
import { Panel } from './parts';

/** 利用状況の 2 つ以上の画面に置く欄 */

/** つまずきの、起きたことごとの人数と回数 */
export function Stumbles({
  title,
  note,
  stumbles: { items },
}: {
  title: string;
  note: string;
  stumbles: UsageReading['stumbles'];
}) {
  const t = useTranslations('UsagePanels');
  const { stumbleText } = useUsageWords();
  return (
    <Panel title={title} note={note}>
      {items.length === 0 ? (
        <EmptyState>{t('none')}</EmptyState>
      ) : (
        <LongTable
          label={title}
          cut={false}
          head={
            <>
              <th scope="col" className={columnHeader}>
                {t('what')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('people')}
              </th>
              <th scope="col" className={numberColumnHeader}>
                {t('times')}
              </th>
            </>
          }
          rows={items.map((item) => {
            const { what, why } = stumbleText(item);
            return (
              <tr key={`${item.operation} ${item.code}`}>
                <th scope="row" className={`${rowHeader} font-normal`}>
                  {what}
                  {why !== undefined && <span className="ml-2 text-label text-muted">{why}</span>}
                </th>
                {/* ログインの前は、だれか分からない */}
                <td className={numberCell}>{item.people === 0 ? '−' : item.people}</td>
                <td className={numberCell}>{item.count}</td>
              </tr>
            );
          })}
        />
      )}
    </Panel>
  );
}

/** 機能を使った人。1 日だけの人と、2 日以上の人を分ける */
export function Features({
  title,
  features,
}: {
  title: string;
  features: (UsageReading | UsageWriting)['features'];
}) {
  const t = useTranslations('UsagePanels');
  const { featureLabel } = useUsageWords();
  return (
    <Panel title={title} note={t('featuresNote')}>
      <Bars
        names={[t('repeated'), t('once')]}
        rows={features.map(({ feature, once, repeated }) => ({
          name: featureLabel(feature),
          values: [repeated, once],
          text: t('peopleCount', { count: once + repeated }),
        }))}
      />
    </Panel>
  );
}

function DaysUsed({
  title,
  distribution: { people, daysUsed },
}: {
  title: string;
  distribution: UsageDistribution;
}) {
  const t = useTranslations('UsageOverall');
  const { binLabel, daysUsedNote, rangeLabel } = useUsageWords();
  return (
    <Panel title={title} note={t('daysUsed.note', { daysUsed: rangeLabel(daysUsed), people })}>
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

/** 使った日数・読んだ回数・公開した数ごとの人数 */
export function PeoplePerCount({
  title,
  counted,
  distribution,
}: {
  title: string;
  counted: 'daysUsed' | 'reads' | 'published';
  distribution: UsageDistribution;
}) {
  const t = useTranslations('UsagePanels');
  const { binLabel, rangeLabel, noDistribution } = useUsageWords();
  const { recordedSince, people } = distribution;
  const { to } = distribution[counted];
  // API は記録のある範囲に絞るが、開始前にも終了日だけの期間を返す。その 0 を実測の人数として出さない。
  if (recordedSince === null || recordedSince > to) {
    return (
      <Panel title={title}>
        <EmptyState>{noDistribution(to, recordedSince)}</EmptyState>
      </Panel>
    );
  }
  if (counted === 'daysUsed') return <DaysUsed title={title} distribution={distribution} />;
  const counts = distribution[counted];
  return (
    <Panel
      title={title}
      note={t(`perCount.${counted}`, {
        range: rangeLabel(counts),
        people,
        topTenth: counts.topTenth === null ? 'none' : percent(counts.topTenth, 1),
      })}
    >
      <StackedColumns
        names={[t('count')]}
        columns={counts.bins.map((bin) => ({
          key: String(bin.min),
          label: binLabel(bin, counted === 'reads' ? 'times' : 'notes'),
          values: [bin.people],
        }))}
      />
    </Panel>
  );
}

const HEAT = {
  1: 'bg-heat-1',
  2: 'bg-heat-2',
  3: 'bg-heat-3',
  4: 'bg-heat-4 text-on-primary',
} as const;

/** 何か月後まで並べるか（API が返すのと同じ） */
const FOLLOWED = [1, 2, 3, 4, 5, 6];

/** はじめた月ごとの、そのあとの月にも続けた人の割合の表 */
export function Cohorts({
  title,
  note,
  started,
  empty,
  cohorts,
}: {
  title: string;
  note: string;
  /** はじめた月の列の名前 */
  started: string;
  empty: string;
  cohorts: UsageRetention['cohorts'];
}) {
  const t = useTranslations('UsagePanels');
  const { periodLabel } = useUsageWords();
  return (
    <Panel title={title} note={note}>
      {cohorts.length === 0 ? (
        <EmptyState>{empty}</EmptyState>
      ) : (
        <ScrollArea label={title} className="mt-3">
          <table className={table}>
            <thead>
              <tr>
                <th scope="col" className={columnHeader}>
                  {started}
                </th>
                <th scope="col" className={numberColumnHeader}>
                  {t('count')}
                </th>
                {FOLLOWED.map((n) => (
                  <th key={n} scope="col" className={numberColumnHeader}>
                    {t('monthsLater', { n })}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {cohorts.map(({ month, people, returned }) => (
                <tr key={month}>
                  <th scope="row" className={`${rowHeader} font-normal`}>
                    {periodLabel('month', month)}
                  </th>
                  <td className={numberCell}>{t('peopleCount', { count: people })}</td>
                  {FOLLOWED.map((n) => {
                    const count = returned[n - 1];
                    return count === undefined ? (
                      <td key={n} className={numberCell} />
                    ) : (
                      <td key={n} className={`${numberCell} ${HEAT[heatLevel(count / people)]}`}>
                        {percent(count, people)}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </ScrollArea>
      )}
    </Panel>
  );
}
