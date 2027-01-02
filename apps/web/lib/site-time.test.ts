import { timeZones } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { wordsIn } from '../i18n/testing';
import {
  dayIn,
  localTime,
  nextDayStart,
  timeAt,
  yearIn,
  zoneLabel,
  zoneMark,
  zoneName,
} from './site-time';

const NEW_YORK = 'America/New_York';
const at = (iso: string) => new Date(iso);

describe('全体設定の時間帯での日時', () => {
  it('日・年・欄に入れる日時は、その時間帯の時計で読む', () => {
    const moment = at('2027-01-01T03:30:00Z');
    expect(localTime(moment, 'Asia/Tokyo')).toBe('2027-01-01T12:30');
    expect(localTime(moment, NEW_YORK)).toBe('2026-12-31T22:30');
    expect(dayIn(moment, NEW_YORK)).toBe('2026-12-31');
    expect(yearIn(moment, NEW_YORK)).toBe('2026');
  });

  it('欄に書いた日時を、その時間帯の時刻として読む', () => {
    expect(timeAt('2027-01-02T09:00', 'Asia/Tokyo')).toEqual(at('2027-01-02T00:00:00Z'));
    expect(timeAt('2027-01-02T09:00', NEW_YORK)).toEqual(at('2027-01-02T14:00:00Z'));
    expect(timeAt('2027-07-02T09:00', NEW_YORK)).toEqual(at('2027-07-02T13:00:00Z'));
    expect(timeAt('2027-01-02T09:00', 'Asia/Kathmandu')).toEqual(at('2027-01-02T03:15:00Z'));
  });

  it('日時の欄の端の年でも、読めるものは読み、読めなければ不正な日時にする', () => {
    expect(timeAt('9999-12-31T23:59', 'Asia/Tokyo')).toEqual(at('9999-12-31T14:59:00Z'));
    expect(timeAt('0202-01-02T09:00', 'Asia/Tokyo').getTime()).toBeNaN();
  });

  it('時計を進める日に飛ばした時刻と、戻す日に 2 回ある時刻も、1 つに決まる', () => {
    expect(timeAt('2027-03-14T02:30', NEW_YORK)).toEqual(at('2027-03-14T07:30:00Z'));
    expect(timeAt('2027-11-07T01:30', NEW_YORK)).toEqual(at('2027-11-07T05:30:00Z'));
  });

  it('次に日付が変わる時刻は、1 日が 23 時間や 25 時間の日でもずれない', () => {
    expect(nextDayStart(at('2026-12-21T15:00:00Z'), 'Asia/Tokyo')).toEqual(
      at('2026-12-22T15:00:00Z'),
    );
    expect(nextDayStart(at('2027-03-14T05:00:00Z'), NEW_YORK)).toEqual(at('2027-03-15T04:00:00Z'));
    expect(nextDayStart(at('2027-11-07T04:00:00Z'), NEW_YORK)).toEqual(at('2027-11-08T05:00:00Z'));
    // 午前 0 時に時計を進める地域では、その日は 1 時から始まる
    expect(nextDayStart(at('2027-04-22T12:00:00Z'), 'Africa/Cairo')).toEqual(
      at('2027-04-22T22:00:00Z'),
    );
  });

  it('1 分未満の端数のある時刻からでも、次に日付が変わる時刻は変わらない', () => {
    expect(nextDayStart(at('2026-12-21T14:59:59.999Z'), 'Asia/Tokyo')).toEqual(
      at('2026-12-21T15:00:00Z'),
    );
  });
});

describe('時間帯の名前', () => {
  const ja = wordsIn('NoteWords');
  const en = wordsIn('NoteWords', 'en');

  it('時刻の印は、夏時間の間は夏時間のものにする', () => {
    expect(zoneMark(at('2027-01-01T00:00:00Z'), 'Asia/Tokyo')).toBe('JST');
    expect(zoneMark(at('2027-01-01T00:00:00Z'), NEW_YORK)).toBe('EST');
    expect(zoneMark(at('2027-07-01T00:00:00Z'), NEW_YORK)).toBe('EDT');
  });

  it('文の中の名前は、画面の言語で書く', () => {
    expect(zoneName('Asia/Tokyo', 'ja', ja)).toBe('日本時間');
    expect(zoneName('Asia/Tokyo', 'en', en)).toBe('Japan time');
    expect(zoneName(NEW_YORK, 'ja', ja)).toBe('米国東部時間');
    expect(zoneName(NEW_YORK, 'en', en)).toBe('Eastern Time');
    expect(zoneName('UTC', 'ja', ja)).toBe('UTC');
    // 1970 年には、いまと違う時間帯だった地域
    expect(zoneName('Europe/Kyiv', 'ja', ja)).toBe('東ヨーロッパ時間');
    expect(zoneName('Europe/Lisbon', 'en', en)).toBe('Western European Time');
  });

  it('選べる時間帯のどれにも、地域の名前の入った、重ならない名前がある', () => {
    for (const [locale, t] of [
      ['ja', ja],
      ['en', en],
    ] as const) {
      const labels = timeZones().map((zone) => zoneLabel(zone, locale, t));
      expect(new Set(labels).size).toBe(labels.length);
      timeZones().forEach((zone, i) => {
        expect(labels[i]).toContain(zone);
      });
    }
  });
});
