import { describe, expect, it } from 'vitest';
import { contributionPeriod, insightMonths, reviewPeriod, rollupDays } from './insights.js';

describe('rollupDays', () => {
  it.each([
    ['2026-11-29', '2026-11-28'],
    ['2026-12-01', '2026-11-30'],
    ['2027-01-01', '2026-12-31'],
    ['2028-03-01', '2028-02-29'],
  ])('今日が %s なら、昨日の %s と今日', (today, yesterday) => {
    expect(rollupDays(today)).toEqual([yesterday, today]);
  });
});

describe('contributionPeriod', () => {
  it.each([
    // 2026-11-29 を含めて数えると、2025-11-30 が 365 日目
    ['2026-11-29', '2025-11-30'],
    // 2028-02-29 を含むので、1 年前の同じ日（2027-03-01）より 1 日後から
    ['2028-02-29', '2027-03-02'],
  ])('今日（%s）を含む 365 日は %s から', (today, from) => {
    expect(contributionPeriod(today)).toEqual({ from, to: today });
  });
});

describe('insightMonths', () => {
  it('今月を含む 12 か月を、古い順に返す', () => {
    expect(insightMonths('2026-11-29')).toEqual([
      '2025-12',
      '2026-01',
      '2026-02',
      '2026-03',
      '2026-04',
      '2026-05',
      '2026-06',
      '2026-07',
      '2026-08',
      '2026-09',
      '2026-10',
      '2026-11',
    ]);
  });

  it('1 月なら、前の年の 2 月から', () => {
    const months = insightMonths('2027-01-31');
    expect([months.at(0), months.at(-1)]).toEqual(['2026-02', '2027-01']);
  });
});

describe('reviewPeriod', () => {
  it.each([
    ['終わった年は 12 月 31 日まで', 2025, '2026-11-29', '2025-12-31'],
    ['まだ終わっていない年は今日まで', 2026, '2026-11-29', '2026-11-29'],
    ['新しい年の最初の日は、その日だけ', 2027, '2027-01-01', '2027-01-01'],
  ])('%s（%i 年、今日が %s）', (_, year, today, to) => {
    expect(reviewPeriod(year, today)).toEqual({ from: `${year}-01-01`, to });
  });

  it('まだ来ていない年には、期間がない', () => {
    expect(reviewPeriod(2027, '2026-12-31')).toBeNull();
  });
});
