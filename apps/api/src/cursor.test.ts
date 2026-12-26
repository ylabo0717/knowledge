import { dateTimeInput } from '@knowledge/contract';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { cursorCodec } from './cursor.js';

describe('続きを読む位置（cursor）', () => {
  const codec = cursorCodec(z.object({ after: z.string(), at: dateTimeInput }));
  const at = '2026-11-26T01:00:00.000Z';
  const cursorOf = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

  it('encode が作った文字列を、元の値に戻す', () => {
    const value = { after: '山田 😀', at };
    expect(codec.decode(codec.encode(value))).toEqual(value);
  });

  it.each([
    ['形が違う', { after: 1, at }],
    ['NUL が入っている', { after: 'a\0', at }],
    ['対になっていないサロゲートが入っている', { after: 'a\ud83d', at }],
    ['年 0 の日時が入っている', { after: 'a', at: '0000-01-01T00:00:00.000Z' }],
  ])('%s値は 400 で断る', (_name, value) => {
    expect(() => codec.decode(cursorOf(value))).toThrow(
      expect.objectContaining({ code: 'BAD_REQUEST' }),
    );
  });
});
