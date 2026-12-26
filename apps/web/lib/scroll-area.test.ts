import { describe, expect, it } from 'vitest';
import { hiddenSides, pinsFirstColumn } from './scroll-area';

describe('横に送れる領域の続き', () => {
  it('収まっていれば、どちらにも続きはない', () => {
    expect(hiddenSides({ scrollLeft: 0, scrollWidth: 300, clientWidth: 300 })).toEqual([]);
  });

  it('先頭にいれば、続きは右（end）にだけある', () => {
    expect(hiddenSides({ scrollLeft: 0, scrollWidth: 900, clientWidth: 300 })).toEqual(['end']);
  });

  it('途中なら両側に、端まで送れば左（start）にだけある', () => {
    expect(hiddenSides({ scrollLeft: 200, scrollWidth: 900, clientWidth: 300 })).toEqual([
      'start',
      'end',
    ]);
    expect(hiddenSides({ scrollLeft: 600, scrollWidth: 900, clientWidth: 300 })).toEqual(['start']);
  });

  it('拡大した画面の端数（1px 未満）は続きと見なさない', () => {
    expect(hiddenSides({ scrollLeft: 0.4, scrollWidth: 300.6, clientWidth: 300 })).toEqual([]);
    expect(hiddenSides({ scrollLeft: 599.5, scrollWidth: 900, clientWidth: 300 })).toEqual([
      'start',
    ]);
  });
});

describe('表の先頭列を固定するか', () => {
  const table = { viewWidth: 300, firstColumnWidth: 100, labels: ['A', 'B', 'C'] };

  it('横に送る表で、項目名がそろった細い先頭列は固定する', () => {
    expect(pinsFirstColumn(table)).toBe(true);
  });

  it('先頭列が見える幅の 4 割を超えるなら固定しない（送って読む場所が残らない）', () => {
    expect(pinsFirstColumn({ ...table, firstColumnWidth: 120 })).toBe(true);
    expect(pinsFirstColumn({ ...table, firstColumnWidth: 121 })).toBe(false);
  });

  it('項目名の欠けた行があれば固定しない（項目名の列とは限らない）', () => {
    expect(pinsFirstColumn({ ...table, labels: ['A', ' ', 'C'] })).toBe(false);
  });

  it('本文の行がなければ固定しない', () => {
    expect(pinsFirstColumn({ ...table, labels: [] })).toBe(false);
  });
});
