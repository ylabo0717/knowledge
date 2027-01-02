import { describe, expect, it } from 'vitest';
import { jaNoteWords, wordsIn } from '../i18n/testing';
import { noteWords } from './note-display';

const { relativeTime } = jaNoteWords;

const now = new Date('2026-12-20T03:00:00Z');
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();
const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

describe('relativeTime', () => {
  it('1 分に満たなければ「たった今」', () => {
    expect(relativeTime(ago(59_000), now)).toBe('たった今');
  });

  it('1 時間に満たなければ分で数える', () => {
    expect(relativeTime(ago(minute), now)).toBe('1 分前');
    expect(relativeTime(ago(59 * minute + 59_000), now)).toBe('59 分前');
  });

  it('1 日に満たなければ時間で数える', () => {
    expect(relativeTime(ago(hour), now)).toBe('1 時間前');
    expect(relativeTime(ago(23 * hour + 59 * minute), now)).toBe('23 時間前');
  });

  it('7 日に満たなければ日で数える', () => {
    expect(relativeTime(ago(day), now)).toBe('1 日前');
    expect(relativeTime(ago(6 * day + 23 * hour), now)).toBe('6 日前');
  });

  it('7 日より前は日本時間の日付で出す（今年なら年を省く）', () => {
    expect(relativeTime(ago(7 * day), now)).toBe('12月13日');
    expect(relativeTime('2025-12-31T16:00:00Z', now)).toBe('1月1日');
    expect(relativeTime('2025-12-31T14:59:00Z', now)).toBe('2025年12月31日');
  });

  it('時計のずれで少し先の日時でも「たった今」にする', () => {
    expect(relativeTime(new Date(now.getTime() + 30_000).toISOString(), now)).toBe('たった今');
  });

  it('英語では英語の言い方と日付にする', () => {
    const english = noteWords(wordsIn('NoteWords', 'en'), 'en', 'Asia/Tokyo');
    expect(
      [59_000, minute, 2 * hour, day, 7 * day].map((ms) => english.relativeTime(ago(ms), now)),
    ).toEqual(['Just now', '1 minute ago', '2 hours ago', '1 day ago', 'December 13']);
    expect(english.relativeTime('2025-12-31T14:59:00Z', now)).toBe('December 31, 2025');
  });
});
