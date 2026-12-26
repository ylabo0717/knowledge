import { describe, expect, it } from 'vitest';
import { failureReason } from './failure.js';

describe('failureReason', () => {
  it('エラーの名前だけを返し、文（ノートの本文や SQL の引数が入る）は含めない', () => {
    expect(failureReason(new TypeError('本文の中身'))).toBe('TypeError');
    expect(failureReason('本文の中身')).toBe('string');
  });

  it('DB の失敗なら、原因をたどって見つけたコード（SQLSTATE）を添える', () => {
    const cause = Object.assign(new Error('value too long: 本文の中身'), { code: '22001' });
    expect(failureReason(new Error('Failed query: 本文の中身', { cause }))).toBe('Error 22001');
  });
});
