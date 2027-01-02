import { describe, expect, it } from 'vitest';
import { dayAt, shiftDay, startOfDay, timeAt } from './day.js';

describe('dayAt', () => {
  it.each([
    ['日本時間の日の終わり', '2026-11-27T23:59:59.999+09:00', 'Asia/Tokyo', '2026-11-27'],
    ['日本時間の日の始まり', '2026-11-28T00:00:00+09:00', 'Asia/Tokyo', '2026-11-28'],
    ['UTC と日付が違う時刻', '2026-11-27T20:00:00Z', 'Asia/Tokyo', '2026-11-28'],
    ['冬時間の日の終わり', '2026-01-10T04:59:59Z', 'America/New_York', '2026-01-09'],
    ['夏時間の日の始まり', '2026-07-10T04:00:00Z', 'America/New_York', '2026-07-10'],
    ['30 分の差のある地域', '2026-01-09T18:30:00Z', 'Asia/Kolkata', '2026-01-10'],
    ['UTC', '2026-01-09T23:59:59Z', 'UTC', '2026-01-09'],
  ])('%s', (_, at, timeZone, day) => {
    expect(dayAt(new Date(at), timeZone)).toBe(day);
  });
});

describe('startOfDay', () => {
  it.each([
    ['夏時間のない地域', '2026-12-01', 'Asia/Tokyo', '2026-11-30T15:00:00Z'],
    ['冬時間の日', '2026-03-08', 'America/New_York', '2026-03-08T05:00:00Z'],
    ['時計を進めた次の日', '2026-03-09', 'America/New_York', '2026-03-09T04:00:00Z'],
    ['時計を戻す日', '2026-11-01', 'America/New_York', '2026-11-01T04:00:00Z'],
    ['時計を戻した次の日', '2026-11-02', 'America/New_York', '2026-11-02T05:00:00Z'],
    [
      '午前 0 時に時計を進めて 1 時から始まる日',
      '2026-04-24',
      'Africa/Cairo',
      '2026-04-23T22:00:00Z',
    ],
    ['午前 0 時が 2 回ある日は、早いほう', '2026-11-01', 'America/Havana', '2026-11-01T04:00:00Z'],
    ['UTC との差がいちばん大きい地域', '2026-01-01', 'Pacific/Kiritimati', '2025-12-31T10:00:00Z'],
    ['UTC からいちばん遅れる地域', '2026-01-01', 'Pacific/Pago_Pago', '2026-01-01T11:00:00Z'],
  ])('%s', (_, day, timeZone, at) => {
    expect(startOfDay(day, timeZone)).toEqual(new Date(at));
  });
});

describe('絞り込める日のいちばん端', () => {
  it.each([
    ['Asia/Tokyo', '9999-12-31T15:00:00Z'],
    ['America/New_York', '+010000-01-01T05:00:00Z'],
  ])('9999-12-31 の次の日の始まりも数える（%s）', (timeZone, at) => {
    const next = startOfDay(shiftDay('9999-12-31', 1), timeZone);
    expect(next).toEqual(new Date(at));
    expect(dayAt(next, timeZone)).toBe('+010000-01-01');
  });
});

describe('timeAt', () => {
  it.each([
    ['ふつうの時刻', '2026-12-31T18:00', 'Asia/Tokyo', '2026-12-31T09:00:00Z'],
    [
      '時計が飛ばす時刻は、飛んだあとに進める',
      '2026-03-08T02:30',
      'America/New_York',
      '2026-03-08T07:30:00Z',
    ],
    [
      '時計が 2 回指す時刻は、早いほう',
      '2026-11-01T01:30',
      'America/New_York',
      '2026-11-01T05:30:00Z',
    ],
  ])('%s', (_, local, timeZone, at) => {
    expect(timeAt(local, timeZone)).toEqual(new Date(at));
  });
});
