import { describe, expect, it } from 'vitest';
import {
  defaultReadingSettings,
  isDefaultReading,
  parseReadingSettings,
  READING_COOKIE,
  readingCookie,
  readingCookieValue,
} from './reading-settings';

describe('読む画面の本文の表示（parseReadingSettings と readingCookieValue）', () => {
  it('選んでいなければ（Cookie がなければ）どれも標準にする', () => {
    expect(parseReadingSettings(undefined)).toEqual({
      size: 'standard',
      leading: 'standard',
      width: 'standard',
    });
    expect(parseReadingSettings('')).toEqual(defaultReadingSettings);
  });

  it('残した表示を読み戻す', () => {
    const settings = { size: 'xlarge', leading: 'loose', width: 'narrow' } as const;
    expect(parseReadingSettings(readingCookieValue(settings))).toEqual(settings);
  });

  it('知らない値や足りない項目は、その項目だけ標準にする', () => {
    expect(parseReadingSettings('size=huge&leading=tight')).toEqual({
      size: 'standard',
      leading: 'tight',
      width: 'standard',
    });
    expect(parseReadingSettings('壊れた値')).toEqual(defaultReadingSettings);
  });

  it('Cookie に入れられる文字（ASCII の英字と = と &）だけで書く', () => {
    expect(readingCookieValue({ size: 'large', leading: 'loose', width: 'narrow' })).toMatch(
      /^[a-z=&]+$/,
    );
  });

  it('既定かどうか', () => {
    expect(isDefaultReading(defaultReadingSettings)).toBe(true);
    expect(isDefaultReading({ ...defaultReadingSettings, width: 'narrow' })).toBe(false);
  });
});

describe('表示を残す Cookie（readingCookie）', () => {
  it('どの画面から読み込んでも読み戻せる Cookie（Path は /）として 1 年残す。https のときだけ Secure を付ける', () => {
    const settings = { size: 'large', leading: 'standard', width: 'standard' } as const;
    expect(readingCookie(settings, false)).toBe(
      `${READING_COOKIE}=${readingCookieValue(settings)}; Path=/; Max-Age=31536000; SameSite=Lax`,
    );
    expect(readingCookie(settings, true)).toMatch(/; Secure$/);
  });

  it('既定に戻すときは Cookie を消す（ブラウザーの文字の大きさに任せる状態に戻る）', () => {
    expect(readingCookie(defaultReadingSettings, false)).toBe(
      `${READING_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax`,
    );
  });
});
