import { ORPCError } from '@orpc/server';
import type { z } from 'zod';
import { unstorableIssues } from './storable-text.js';

/**
 * 続きを読む位置（応答の nextCursor）の受け渡し。クライアントには形を約束せず（受け取った文字列をそのまま送り返してもらう）、
 * schema の形の JSON を base64url にして渡す
 */
export function cursorCodec<S extends z.ZodType>(schema: S) {
  return {
    encode: (value: z.input<S>): string => Buffer.from(JSON.stringify(value)).toString('base64url'),
    /** 送られた cursor を戻す。encode が作った形でないか、中に保存できない文字があれば 400 */
    decode: (cursor: string): z.output<S> => {
      const parsed = schema.safeParse(jsonOf(cursor));
      if (parsed.success && unstorableIssues(parsed.data).length === 0) return parsed.data;
      throw invalidCursor();
    },
  };
}

/** 送られた cursor が、前の応答の nextCursor でない */
export const invalidCursor = () =>
  new ORPCError('BAD_REQUEST', {
    message: 'cursor が正しくありません。前の応答の nextCursor をそのまま送ってください',
  });

/** base64url の JSON を読む。JSON でなければ、どの schema にも合わない undefined */
function jsonOf(cursor: string): unknown {
  try {
    return JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    return undefined;
  }
}
