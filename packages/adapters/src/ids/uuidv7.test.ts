import { describe, expect, it, vi } from 'vitest';
import { uuidV7Ids, uuidv7 } from './uuidv7.js';

/** UUID の先頭 48 ビット（ミリ秒の UNIX 時刻） */
const timestampOf = (id: string) => Number.parseInt(id.replaceAll('-', '').slice(0, 12), 16);

describe('uuidV7Ids', () => {
  it('RFC 9562 の UUID v7 の形で返す', () => {
    expect(uuidV7Ids.newId()).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('先頭に作った時刻（ミリ秒）が入る', () => {
    expect(timestampOf(uuidv7(1_765_000_000_123))).toBe(1_765_000_000_123);
  });

  it('別のミリ秒に作った ID は、文字列として作った順に並ぶ', () => {
    for (let i = 0; i < 100; i++) {
      expect(uuidv7(1_765_000_000_000) < uuidv7(1_765_000_000_001)).toBe(true);
    }
  });

  it('同じミリ秒に作っても重ならない', () => {
    const ids = Array.from({ length: 1000 }, () => uuidv7(1_765_000_000_000));
    expect(new Set(ids).size).toBe(1000);
  });

  it('時計が戻っても、作った順に並ぶ', () => {
    const now = vi
      .spyOn(Date, 'now')
      .mockReturnValueOnce(2_000_000_000_001)
      .mockReturnValueOnce(2_000_000_000_000);
    const [first, second] = [uuidV7Ids.newId(), uuidV7Ids.newId()];
    now.mockRestore();
    expect(first < second).toBe(true);
  });

  it('続けて作った ID は、同じミリ秒の中でも作った順に並ぶ', () => {
    const ids = Array.from({ length: 1000 }, () => uuidV7Ids.newId());
    expect(ids.toSorted()).toEqual(ids);
  });
});
