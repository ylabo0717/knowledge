import { describe, expect, it } from 'vitest';
import { ageNotice, yearsSince } from './note-age';

const TOKYO = 'Asia/Tokyo';

describe('yearsSince', () => {
  // 日本時間の 2025年12月20日 12:00
  const updated = '2025-12-20T03:00:00Z';

  it('1 年後の同じ日の前日までは 0、その日になったら 1', () => {
    expect(yearsSince(updated, new Date('2026-12-19T14:59:59Z'), TOKYO)).toBe(0);
    expect(yearsSince(updated, new Date('2026-12-19T15:00:00Z'), TOKYO)).toBe(1);
  });

  it('複数年も、満ちた年だけを数える', () => {
    expect(yearsSince(updated, new Date('2028-12-19T03:00:00Z'), TOKYO)).toBe(2);
    expect(yearsSince(updated, new Date('2028-12-20T03:00:00Z'), TOKYO)).toBe(3);
    expect(yearsSince(updated, new Date('2029-01-05T03:00:00Z'), TOKYO)).toBe(3);
  });

  it('更新した日も、UTC ではなく日本時間の日付で数える', () => {
    // 日本時間では 2026年1月1日 1:00
    const newYear = '2025-12-31T16:00:00Z';
    // ニューヨークでは 2025年12月31日なので、同じ時刻でも先に 1 年になる
    expect(yearsSince(newYear, new Date('2026-12-31T14:59:59Z'), 'America/New_York')).toBe(1);
    expect(yearsSince(newYear, new Date('2026-12-31T14:59:59Z'), TOKYO)).toBe(0);
    expect(yearsSince(newYear, new Date('2026-12-31T15:00:00Z'), TOKYO)).toBe(1);
  });

  it('2 月 29 日の更新は、うるう年でなければ 3 月 1 日に 1 年とする', () => {
    const leapDay = '2024-02-29T03:00:00Z';
    expect(yearsSince(leapDay, new Date('2025-02-28T03:00:00Z'), TOKYO)).toBe(0);
    expect(yearsSince(leapDay, new Date('2025-03-01T03:00:00Z'), TOKYO)).toBe(1);
    expect(yearsSince(leapDay, new Date('2028-02-29T03:00:00Z'), TOKYO)).toBe(4);
  });

  it('時計のずれで未来の日時でも 0', () => {
    expect(yearsSince(updated, new Date('2025-12-20T02:59:00Z'), TOKYO)).toBe(0);
    expect(yearsSince(updated, new Date('2024-06-01T03:00:00Z'), TOKYO)).toBe(0);
  });
});

describe('ageNotice', () => {
  const now = new Date('2028-12-20T03:00:00Z');
  const threeYearsAgo = '2025-12-20T03:00:00Z';
  const yesterday = '2028-12-19T03:00:00Z';

  it('書いた人が古いとしていれば、何年たっていてもその知らせだけを出す', () => {
    expect(ageNotice({ status: 'outdated', updatedAt: threeYearsAgo }, now, TOKYO)).toEqual({
      kind: 'outdated',
    });
    expect(ageNotice({ status: 'outdated', updatedAt: yesterday }, now, TOKYO)).toEqual({
      kind: 'outdated',
    });
  });

  it('古いとしていなければ、1 年以上たったときだけ年数を知らせる', () => {
    expect(ageNotice({ status: 'normal', updatedAt: threeYearsAgo }, now, TOKYO)).toEqual({
      kind: 'stale',
      staleYears: 3,
    });
    expect(ageNotice({ status: 'normal', updatedAt: yesterday }, now, TOKYO)).toBeNull();
  });
});
