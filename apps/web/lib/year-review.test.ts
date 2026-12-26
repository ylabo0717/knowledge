import { describe, expect, it } from 'vitest';
import { announcedYear, parseReviewYear, writtenYears, yearReviewPath } from './year-review';

describe('マイページで年間ふりかえりを知らせる年', () => {
  it.each([
    ['2026-11-30', null],
    ['2026-12-01', 2026],
    ['2026-12-31', 2026],
    ['2027-01-01', 2026],
    ['2027-01-31', 2026],
    ['2027-02-01', null],
  ])('日本時間の今日が %s なら %s', (today, year) => {
    expect(announcedYear(today)).toBe(year);
  });
});

describe('マイページから開けるふりかえりの年', () => {
  it('公開したノートを作った年（日本時間）を、重ねずに新しい順に並べる', () => {
    expect(
      writtenYears([
        { createdAt: '2024-03-01T00:00:00Z' },
        { createdAt: '2026-02-01T00:00:00Z' },
        { createdAt: '2025-12-31T14:59:59Z' },
        { createdAt: '2025-12-31T15:00:00Z' },
      ]),
    ).toEqual(['2026', '2025', '2024']);
  });

  it('公開したノートがなければ空', () => {
    expect(writtenYears([])).toEqual([]);
  });
});

describe('年間ふりかえりの画面の URL', () => {
  it('西暦 4 桁の年だけを読み、ほかはない画面として扱う', () => {
    expect(parseReviewYear('2026')).toBe(2026);
    for (const param of [
      '1999',
      '0',
      '10000',
      '02026',
      '2026.0',
      '2e3',
      ' 2026',
      '-2026',
      '',
      'abc',
    ]) {
      expect(parseReviewYear(param), param).toBeNull();
    }
  });

  it('パスは読む年と同じ形', () => {
    expect(yearReviewPath(2026)).toBe('/me/years/2026');
  });
});
