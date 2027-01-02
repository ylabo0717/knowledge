import { describe, expect, it } from 'vitest';
import { usagePath, usagePeriod, usageView } from './usage-period';

const today = '2026-12-22';
const since = '2026-01-05';
const at = (url: string, recordedSince: string | null = since) =>
  usagePeriod(usageView(Object.fromEntries(new URLSearchParams(url))), { today, recordedSince });

describe('usageView', () => {
  it.each([
    ['何もない', {}, { days: 28 }],
    ['知らない値', { days: '30', unit: 'hour', trend: 'visits?', to: '2026-02-30' }, { days: 28 }],
    ['同じ名前が 2 つ', { days: ['7', '90'], from: ['2026-01-01'] }, { days: 28 }],
    // API が読めない日
    ['古すぎる日', { days: '365', to: '0001-01-01' }, { days: 365 }],
    [
      '前からある URL',
      { unit: 'month', to: '2026-11-24' },
      { days: 28, to: '2026-11-24', unit: 'month' },
    ],
    ['終わりのない日付', { from: '2026-11-01' }, { from: '2026-11-01' }],
  ])('%s', (_, params, view) => {
    expect(usageView(params as Record<string, string>)).toEqual(view);
  });

  it.each([
    [{ days: 28 }, '/admin/usage'],
    [{ days: 90, to: '2026-11-24' }, '/admin/usage?days=90&to=2026-11-24'],
    [{ days: 'all', unit: 'month' }, '/admin/usage?days=all&unit=month'],
    [{ days: 28, trend: 'frequency' }, '/admin/usage?trend=frequency'],
    [{ from: '2026-10-01', to: '2026-10-31' }, '/admin/usage?from=2026-10-01&to=2026-10-31'],
  ] as const)('%o は URL にしても同じ', (view, path) => {
    expect(usagePath('/admin/usage', view)).toBe(path);
    expect(usageView(Object.fromEntries(new URL(path, 'http://localhost').searchParams))).toEqual(
      view,
    );
  });
});

describe('usagePeriod', () => {
  it('読める日のはじめの近くを終わりに選んでも、API が読めない日から頼まない', () => {
    expect(at('days=365&to=1970-01-10', null)).toMatchObject({
      from: '1970-01-01',
      to: '1970-01-10',
    });
  });

  it('既定は昨日までの 28 日で、すぐ前の 28 日と比べ、日ごとに並べる', () => {
    expect(at('')).toEqual({
      from: '2026-11-24',
      to: '2026-12-21',
      before: { from: '2026-10-27', to: '2026-11-23' },
      previous: { days: 28, to: '2026-11-23' },
      next: null,
      unit: 'day',
      units: ['day', 'week'],
    });
  });

  it('前へ動くと同じ長さのまま続き、後へ戻ると昨日まででぴったり止まる', () => {
    const back = usagePeriod({ days: 7, to: '2026-12-18' }, { today, recordedSince: since });
    expect(back).toMatchObject({ from: '2026-12-12', previous: { days: 7, to: '2026-12-11' } });
    expect(back.next).toEqual({ days: 7 });
    expect(at('from=2026-12-01&to=2026-12-10')).toMatchObject({
      previous: { from: '2026-11-21', to: '2026-11-30' },
      next: { from: '2026-12-11', to: '2026-12-20' },
    });
    expect(at('from=2026-12-11&to=2026-12-20&unit=day').next).toEqual({
      from: '2026-12-12',
      to: '2026-12-21',
      unit: 'day',
    });
  });

  it('記録の始まりより前は数えず、記録のそろわない期間とは比べない', () => {
    expect(at('days=365')).toMatchObject({
      from: since,
      to: '2026-12-21',
      before: null,
      previous: null,
      unit: 'month',
    });
    // 前の 28 日が、記録の始まる日にちょうど収まる
    expect(at('', '2026-10-27').before).not.toBeNull();
    expect(at('', '2026-10-28').before).toBeNull();
  });

  it('全期間は、記録の始まりから昨日まで', () => {
    expect(at('days=all')).toMatchObject({
      from: since,
      to: '2026-12-21',
      previous: null,
      next: null,
    });
    expect(at('days=all', '2023-01-05')).toMatchObject({
      unit: 'month',
      units: ['month', 'fiscal_year', 'year'],
    });
    expect(at('days=all', '2016-01-05').unit).toBe('year');
    // きょう記録を始めたばかり
    expect(at('days=all', today)).toMatchObject({ from: '2026-12-21', to: '2026-12-21' });
  });

  it('ノートと一緒に残る数は、利用の記録より前からのすべてを「全期間」とし、前へも動ける', () => {
    const kept = (url: string, recordedSince: string | null) =>
      usagePeriod(usageView(Object.fromEntries(new URLSearchParams(url))), {
        ...{ today, recordedSince, countedSince: '2024-03-10' },
      });
    for (const recordedSince of ['2026-10-01', null]) {
      expect(kept('days=all', recordedSince)).toMatchObject({ from: '2024-03-10', before: null });
      expect(kept('days=365', recordedSince)).toMatchObject({ from: '2025-12-22', before: null });
      expect(kept('days=90', recordedSince).previous).toEqual({ days: 90, to: '2026-09-22' });
    }
  });

  it('記録がまったくない期間は動かさず、記録のある後へだけ進める', () => {
    expect(at('from=2025-01-01&to=2025-01-31')).toMatchObject({
      from: '2025-01-01',
      to: '2025-01-31',
      before: null,
      previous: null,
      next: { from: '2025-02-01', to: '2025-03-03' },
    });
    expect(at('', null)).toMatchObject({ from: '2026-11-24', before: null, previous: null });
  });

  it('日付は、逆に選んでも同じ期間にし、まだ来ていない日は昨日までにする', () => {
    expect(at('from=2026-12-10&to=2026-12-01')).toMatchObject({
      from: '2026-12-01',
      to: '2026-12-10',
    });
    expect(at('from=2026-12-15&to=2027-12-31')).toMatchObject({
      from: '2026-12-15',
      to: '2026-12-21',
      next: null,
    });
    expect(at('from=2027-01-01')).toMatchObject({
      from: '2026-12-21',
      to: '2026-12-21',
      unit: 'day',
    });
  });

  it('推移の単位は、選べる長さのときだけ選んだものを使う', () => {
    expect(at('days=90')).toMatchObject({ unit: 'week', units: ['week', 'month'] });
    expect(at('days=90&unit=month').unit).toBe('month');
    expect(at('days=90&unit=day').unit).toBe('week');
  });
});
