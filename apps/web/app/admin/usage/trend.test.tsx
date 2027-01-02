import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import type { UsageSeries } from '../../../lib/api';
import { type Trend, USAGE_PAGES } from '../../../lib/usage-display';
import { usagePeriod } from '../../../lib/usage-period';
import { TrendPanel } from './trend';

vi.mock('server-only', () => ({}));

const range = { from: '2026-12-20', to: '2026-12-21' };
const day = (from: string) => ({ from, to: from, complete: true });
const [first, last] = [day('2026-12-20'), day('2026-12-21')];

/** 推移の表の、日ごとの行と、グラフの吹き出し */
function shown(
  trend: Trend,
  metric: UsageSeries['metric'],
  points: object[],
  since = '2026-01-05',
) {
  const series = {
    ...{ metric, unit: 'day', recordedSince: since, previousTo: null, nextTo: null },
    points,
  } as unknown as UsageSeries;
  const view = { days: 7 } as const;
  const period = usagePeriod(view, { today: '2026-12-22', recordedSince: since });
  const markup = renderToStaticMarkup(
    <WithMessages>
      <TrendPanel
        {...{ page: USAGE_PAGES[0][0], view, today: '2026-12-22', period, trend, range, series }}
      />
    </WithMessages>,
  );
  const rows = [...markup.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map(([, row = '']) =>
    [...row.matchAll(/<t[hd][^>]*>(.*?)<\/t[hd]>/g)].map(([, cell = '']) =>
      cell.replace(/<[^>]*>/g, ''),
    ),
  );
  return { markup, cells: rows.slice(1).map((row) => row.slice(1)) };
}

it.each([
  ['readers', 'readers', { value: 3, of: null }, '3人'],
  ['published_notes', 'published_notes', { value: 4, of: null }, '4件'],
  ['likes', 'likes', { value: 5, of: null }, '5件'],
  ['viewing_time', 'viewing_time', { value: 83.6, of: 2 }, '1 分 24 秒'],
  ['quests', 'quests', { quests: 4, found: 1 }, '25%（4件のうち）'],
  ['publish_checks', 'publish_checks', { value: 0.5, of: 2 }, '50%（2件のうち）'],
  ['reads', 'reads', { reads: 9, notes: 2 }, '9回'],
  ['read_notes', 'reads', { reads: 9, notes: 2 }, '2件'],
] as const)('%s は、上の数字と同じ単位で示す', (trend, metric, point, text) => {
  expect(shown(trend, metric, [{ ...first, ...point }]).cells).toEqual([[text]]);
});

it('数えるものがなかった日は、0 と取り違えないよう「−」にする', () => {
  const empty = { value: null, of: 0 };
  for (const trend of ['viewing_time', 'well_read_notes'] as const) {
    expect(
      shown(trend, trend, [
        { ...first, ...empty },
        { ...last, ...empty },
      ]).cells,
    ).toEqual([['−'], ['−']]);
  }
});

it('記録が期間の途中から始まったときは、推移にもいつからの記録かを示す', () => {
  const { markup } = shown('readers', 'readers', [{ ...last, value: 1, of: null }], '2026-12-21');
  expect(markup).toContain('2026/12/21より前の記録はありません');
  expect(shown('readers', 'readers', []).markup).toContain('記録はまだありません。');
});
