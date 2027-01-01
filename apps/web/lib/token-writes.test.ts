import { describe, expect, it } from 'vitest';
import { countWrites, revertPath, revertPeriod, revertSince } from './token-writes';

describe('トークンの書き込みを戻す期間', () => {
  it('URL の period から決め、ないか知らない値なら 24 時間にする', () => {
    expect(['hour', 'week', 'all'].map(revertPeriod)).toEqual(['hour', 'week', 'all']);
    for (const value of [undefined, '', 'year', ['all', 'day']]) {
      expect(revertPeriod(value)).toBe('day');
    }
  });

  it('画面の URL は、既定の期間なら period を付けない', () => {
    expect(revertPath('t/1')).toBe('/settings/tokens/t%2F1/revert');
    expect(revertPath('t1', 'all')).toBe('/settings/tokens/t1/revert?period=all');
    expect(revertPath('t1', 'day')).toBe('/settings/tokens/t1/revert');
  });

  it('いまから期間の長さだけ前の時刻以降を戻す。すべてなら null', () => {
    const now = new Date('2026-12-24T03:00:00.000Z');
    expect(revertSince('hour', now)).toBe('2026-12-24T02:00:00.000Z');
    expect(revertSince('day', now)).toBe('2026-12-23T03:00:00.000Z');
    expect(revertSince('week', now)).toBe('2026-12-17T03:00:00.000Z');
    expect(revertSince('all', now)).toBeNull();
  });
});

it('どうするかごとにノートを数える', () => {
  const note = (action: 'restore' | 'trash' | 'keep') => ({
    id: action,
    number: 1,
    title: '',
    action,
    published: false,
  });
  expect(countWrites([note('restore'), note('trash'), note('restore')])).toEqual({
    restore: 2,
    trash: 1,
    republish: 0,
    keep: 0,
  });
});
