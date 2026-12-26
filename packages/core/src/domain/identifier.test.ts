import { describe, expect, it } from 'vitest';
import { hasIdentifierEdge, identifiersOf, isIdentifier, wholeTermPattern } from './identifier.js';

/** term を識別子の境界つきで探す（英字の大小は区別しない）とき、text に一致するか */
const finds = (term: string, text: string) => new RegExp(wholeTermPattern(term), 'iu').test(text);

describe('identifiersOf', () => {
  it('数字を含む 2 文字以上の英数字と _ . # - の並びを、言葉の順に返す', () => {
    expect(identifiersOf('ERR_42 二重に処理したくない v1.2 と #123')).toEqual([
      'ERR_42',
      'v1.2',
      '#123',
    ]);
  });

  it('1 文字の数字と、数字のない英字の並びは識別子とみなさない', () => {
    expect(identifiersOf('先頭の0が消える')).toEqual([]);
    expect(identifiersOf('CSV の取込')).toEqual([]);
  });
});

describe('isIdentifier', () => {
  it('語全体が 1 つの識別子なら true', () => {
    expect(isIdentifier('ERR_42')).toBe(true);
    expect(isIdentifier('v1.2')).toBe(true);
    expect(isIdentifier('ERR_42が出る')).toBe(false);
    expect(isIdentifier('0')).toBe(false);
    expect(isIdentifier('CSV')).toBe(false);
  });
});

describe('hasIdentifierEdge', () => {
  it('語の頭か終わりが識別子なら true（識別子全体で照合するかで一致が変わる）。語の途中だけなら false', () => {
    for (const term of ['ERR_42', 'ERR_42が出る', 'エラーERR_42']) {
      expect(hasIdentifierEdge(term), term).toBe(true);
    }
    for (const term of ['CSV', '0', '復旧', 'エラーERR_42が出る']) {
      expect(hasIdentifierEdge(term), term).toBe(false);
    }
  });
});

describe('wholeTermPattern', () => {
  it('識別子は、識別子の続きに読める文字に接するところでは一致しない（ERR_42 は ERR_420・ERR_42A・XERR_42 に一致しない）', () => {
    for (const text of ['ERR_42', 'ERR_42 が出る', 'コードERR_42', '(ERR_42)', 'err_42']) {
      expect(finds('ERR_42', text), text).toBe(true);
    }
    for (const text of ['ERR_420', 'ERR_42A', 'ERRX42', 'XERR_42', 'ERR_42-A', 'a.ERR_42']) {
      expect(finds('ERR_42', text), text).toBe(false);
    }
  });

  it('文の終わりの句点や記号には一致し、記号のあとに英数字が続けば一致しない（v1.2 は v1.20・v1.2.3 に一致しない）', () => {
    for (const text of ['v1.2', 'v1.2。', 'v1.2.', 'v1.2 で直した', '#v1.2']) {
      expect(finds('v1.2', text), text).toBe(true);
    }
    for (const text of ['v1.20', 'v1.2.3', 'v1.2a', 'xv1.2']) {
      expect(finds('v1.2', text), text).toBe(false);
    }
  });

  it('語の頭か終わりにある識別子の側だけに境界を付ける', () => {
    expect(finds('ERR_42が出る', 'ERR_42が出る')).toBe(true);
    expect(finds('ERR_42が出る', 'XERR_42が出る')).toBe(false);
    expect(finds('エラーERR_42', 'エラーERR_42です')).toBe(true);
    expect(finds('エラーERR_42', 'エラーERR_420')).toBe(false);
  });

  it('識別子のない語は、語の途中にも一致する（いままでの部分一致と同じ）', () => {
    expect(finds('先頭の0が消える', 'CSVで先頭の0が消える')).toBe(true);
    expect(finds('CSV', 'xCSVx')).toBe(true);
  });

  it('語の中の記号は、そのままの文字として探す', () => {
    expect(finds('C++', 'C++ 入門')).toBe(true);
    expect(finds('C++', 'CC 入門')).toBe(false);
    expect(finds('a.b', 'axb')).toBe(false);
  });
});
