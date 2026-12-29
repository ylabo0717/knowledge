import { ORPCError } from '@orpc/client';
import { describe, expect, it } from 'vitest';
import { jaErrorText } from '../i18n/testing';
import { requestFailure } from './request-failure';

describe('送れなかった要求の結果（requestFailure）', () => {
  it('サーバーが断った（4xx）なら、書いていないと分かるので、そのわけを出す', () => {
    for (const [code, status] of [
      ['BAD_REQUEST', 400],
      ['UNAUTHORIZED', 401],
      ['NOT_FOUND', 404],
      ['IDEMPOTENCY_KEY_REUSED', 422],
      ['TOO_MANY_REQUESTS', 499],
    ] as const) {
      const error = new ORPCError(code, { status, message: `${status} のわけ` });
      expect(requestFailure(error, '分かりませんでした', jaErrorText)).toEqual({
        message: `${status} のわけ`,
        unknown: false,
        loginRequired: code === 'UNAUTHORIZED',
      });
    }
  });

  it('サーバーで問題が起きた（5xx）なら、届いて書いたかが分からない', () => {
    for (const status of [500, 502, 503]) {
      const error = new ORPCError('INTERNAL_SERVER_ERROR', { status, message: '内部のわけ' });
      expect(requestFailure(error, '分かりませんでした', jaErrorText)).toMatchObject({
        unknown: true,
        loginRequired: false,
      });
      expect(requestFailure(error, '分かりませんでした', jaErrorText).message).not.toBe(
        '内部のわけ',
      );
    }
  });

  it('応答がない（通信が切れた）なら、届いて書いたかが分からない', () => {
    for (const error of [new TypeError('Failed to fetch'), new Error('aborted'), 'offline']) {
      expect(requestFailure(error, '分かりませんでした', jaErrorText)).toEqual({
        message: '分かりませんでした',
        unknown: true,
        loginRequired: false,
      });
    }
  });
});
