import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { WithMessages } from '../../../i18n/testing';
import { trendOn, usagePeriod, usageView } from '../../../lib/usage-period';
import { RecordGap, Tile, Units, UsageTop } from './parts';

const today = '2026-12-22';
const html = (url: string, recordedSince: string | null = '2026-01-05') => {
  const view = usageView(Object.fromEntries(new URLSearchParams(url)));
  const choice = {
    ...({ page: '/admin/usage/read', view, today } as const),
    period: usagePeriod(view, { today, recordedSince }),
    trend: trendOn('/admin/usage/read', view),
  };
  return renderToStaticMarkup(
    <WithMessages>
      <UsageTop {...choice} />
      <Units {...choice} />
      <Tile choice={choice} trend="readers" value="3" />
      <Tile choice={choice} trend="quests" value="50%" />
    </WithMessages>,
  );
};
const current = (markup: string) =>
  [...markup.matchAll(/aria-current="true"[^>]*>([^<]*)</g)].map(([, name]) => name);

it('選んだ期間と単位を示し、画面を替えても持ち越す', () => {
  const markup = html('days=90&to=2026-11-24&unit=month');
  expect(current(markup)).toEqual(['読む', '90 日', '月', '読んだ人']);
  expect(markup).toContain('2026/8/27〜11/24');
  expect(markup).toContain('href="/admin/usage/write?days=90&amp;to=2026-11-24&amp;unit=month"');
  // 長さを替えたら、その長さに合う単位に戻す
  expect(markup).toContain('href="/admin/usage/read?days=7"');
});

it('数字を押すと同じ期間のままその推移に替わり、期間を選び直しても推移を保つ', () => {
  expect(html('days=90')).toContain('href="/admin/usage/read?days=90&amp;trend=quests"');
  const markup = html('days=90&trend=quests');
  expect(current(markup)).toEqual(['読む', '90 日', '週', '探しものが見つかった割合']);
  expect(markup).toContain('href="/admin/usage/read?days=90&amp;trend=readers"');
  expect(markup).toContain('href="/admin/usage/read?days=7&amp;trend=quests"');
  expect(markup).toContain('name="trend" value="quests"');
  expect(html('days=90')).not.toContain('name="trend"');
  // 移った先にない数字でも残し、戻ったときに同じ推移にする
  expect(markup).toContain('href="/admin/usage/write?days=90&amp;trend=quests"');
});

it('日付で選んだ期間では、どの長さも選ばれていない', () => {
  expect(current(html('from=2026-12-01&to=2026-12-10'))).toEqual(['読む', '読んだ人']);
  expect(html('from=2026-12-01&to=2026-12-10')).toContain('value="2026-12-01"');
});

it('前の期間の記録がそろわなければ、前へ動けず、比べていないと分かる', () => {
  expect(html('')).toContain('aria-label="前の期間"');
  expect(html('', '2026-12-01')).not.toContain('aria-label="前の期間"');
});

it('記録のない日があるときだけ、いつからの記録かを示す', () => {
  const gap = (recordedSince: string) =>
    renderToStaticMarkup(
      <WithMessages>
        <RecordGap range={{ from: '2026-11-29', to: '2026-12-26' }} recordedSince={recordedSince} />
      </WithMessages>,
    );
  expect(gap('2026-12-01')).toContain('2026/12/1より前の記録はありません');
  expect(gap('2026-11-29')).toBe('');
});
