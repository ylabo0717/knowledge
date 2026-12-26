import { describe, expect, it } from 'vitest';
import {
  DAYS_USED_BINS,
  inBin,
  NOTE_READERS_BINS,
  PUBLISHED_BINS,
  periodStart,
  periodsBetween,
  REACTION_DAYS_BINS,
  READS_BINS,
  RECENT_SEGMENTS,
  SECONDS_BINS,
  shiftPeriod,
  type UsageUnit,
} from './usage-stats.js';

describe('periodStart', () => {
  it.each<[UsageUnit, string, string]>([
    ['day', '2026-12-22', '2026-12-22'],
    // 週は月曜から。日曜は前の週
    ['week', '2026-12-21', '2026-12-21'],
    ['week', '2026-12-27', '2026-12-21'],
    ['week', '2027-01-03', '2026-12-28'],
    ['month', '2026-12-31', '2026-12-01'],
    // 年度は 4 月から
    ['fiscal_year', '2027-03-31', '2026-04-01'],
    ['fiscal_year', '2027-04-01', '2027-04-01'],
    ['year', '2026-12-31', '2026-01-01'],
  ])('%s の期間で %s を含むものは %s に始まる', (unit, day, start) => {
    expect(periodStart(unit, day)).toBe(start);
  });
});

describe('periodsBetween', () => {
  it('両端の日を含む期間を、古い順に切れ目なく並べる', () => {
    expect(periodsBetween('month', { from: '2026-11-20', to: '2027-02-01' })).toEqual([
      { from: '2026-11-01', to: '2026-11-30' },
      { from: '2026-12-01', to: '2026-12-31' },
      { from: '2027-01-01', to: '2027-01-31' },
      { from: '2027-02-01', to: '2027-02-28' },
    ]);
    expect(periodsBetween('fiscal_year', { from: '2026-03-31', to: '2026-04-01' })).toEqual([
      { from: '2025-04-01', to: '2026-03-31' },
      { from: '2026-04-01', to: '2027-03-31' },
    ]);
  });

  it('終わりが始まりより前なら空', () => {
    expect(periodsBetween('day', { from: '2026-12-22', to: '2026-12-21' })).toEqual([]);
  });
});

describe('shiftPeriod', () => {
  it.each<[UsageUnit, string, number, string]>([
    ['day', '2026-12-31', 1, '2027-01-01'],
    ['week', '2026-12-28', -1, '2026-12-21'],
    ['month', '2026-01-01', -1, '2025-12-01'],
    ['fiscal_year', '2026-04-01', 1, '2027-04-01'],
    ['year', '2026-01-01', -2, '2024-01-01'],
  ])('%s の期間 %s の %i 個後は %s', (unit, start, n, shifted) => {
    expect(shiftPeriod(unit, start, n)).toBe(shifted);
  });
});

describe('人の分け方', () => {
  it.each([
    ['使った日数の分布', DAYS_USED_BINS, 365],
    ['直近 28 日の分け方', RECENT_SEGMENTS, 28],
    ['読んだ回数の分布', READS_BINS, 300],
    ['見ていた秒数の分布', SECONDS_BINS, 900],
    ['公開した数の分布', PUBLISHED_BINS, 100],
    ['読んだ人の数の分布', NOTE_READERS_BINS, 100],
    ['反応までの日数の分布', REACTION_DAYS_BINS, 100],
  ])('%s は、どの数も 1 つの区切りにだけ入る', (_, bins, max) => {
    for (let days = 0; days <= max; days++) {
      expect(bins.filter((bin) => inBin(bin, days))).toHaveLength(1);
    }
  });
});
