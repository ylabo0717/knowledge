import { useTranslations } from 'next-intl';
import type { UsagePeople, UsageSeries } from '../../../lib/api';
import { percent } from '../../../lib/usage-display';
import { useUsageWords } from '../../../lib/use-usage-words';
import { EmptyState } from '../../empty-state';
import { Bars, StackedColumns } from './charts';
import { Panel, periodNames, RecordGap } from './parts';

/** 使った人の内訳と、開いたきっかけの欄。どれも、上で選んだ期間の人数と回数 */

/** 登録した人を、公開した・読んだだけ・開いただけなど・使っていない、のどれか 1 つに分けたもの */
export function UsedSplit({ people, used }: Pick<UsagePeople, 'people' | 'used'>) {
  const t = useTranslations('UsagePeople');
  const unused = people - used.published - used.readOnly - used.neither;
  return (
    <Panel title={t('used.title')} note={t('used.note', { people })} help={t('used.help')}>
      <Bars
        of={people}
        rows={Object.entries({ ...used, unused }).map(([name, count]) => ({
          name: t(`used.${name as keyof typeof used | 'unused'}`),
          values: [count],
          text: t('people', { count }),
          note: percent(count, people),
        }))}
      />
    </Panel>
  );
}

/** 読む・公開・いいねなどを、したことがある人とない人 */
export function Acts({ people, acts }: Pick<UsagePeople, 'people' | 'acts'>) {
  const t = useTranslations('UsagePeople');
  return (
    <Panel title={t('acts.title')} note={t('acts.note', { people })} help={t('acts.help')}>
      <Bars
        of={people}
        names={[t('acts.during'), t('acts.before')]}
        rows={acts.map(({ act, during, before, never }) => ({
          name: t(`act.${act}`),
          values: [during, before],
          text: t('acts.ever', { count: during + before }),
          note: t('acts.never', { count: never }),
        }))}
      />
    </Panel>
  );
}

/** このサービスを開いたきっかけ */
export function Visits({
  range,
  visits: { recordedSince, sources, mailOnly },
  series,
}: {
  range: { from: string; to: string };
  visits: UsagePeople['visits'];
  series: UsageSeries;
}) {
  const t = useTranslations('UsagePeople');
  const words = useUsageWords();
  const names = sources.map(({ from }) => t(`source.${from}`));
  return (
    <Panel title={t('visits.title')} help={t('visits.help')}>
      {recordedSince === null || recordedSince > range.to ? (
        <EmptyState>
          {recordedSince === null ? t('visits.empty') : words.recordGap(range, recordedSince)}
        </EmptyState>
      ) : (
        <>
          <Bars
            rows={sources.map(({ people, count }, i) => ({
              name: names[i] ?? '',
              values: [people],
              text: t('people', { count: people }),
              note: t('visits.count', { count }),
            }))}
          />
          <p className="mt-4 mb-0 text-meta">{t('visits.mailOnly', { count: mailOnly })}</p>
          {series.metric === 'visits' && (
            <>
              <h3 className="mt-6 mb-0 text-meta">{t('visits.trend')}</h3>
              <StackedColumns
                slim
                names={names}
                format={(count) => t('visits.count', { count })}
                columns={series.points.map((point, i) => ({
                  ...periodNames(words, series, i, range),
                  values: sources.map(({ from }) => point[from]),
                }))}
              />
            </>
          )}
          <RecordGap range={range} recordedSince={recordedSince} />
        </>
      )}
    </Panel>
  );
}
