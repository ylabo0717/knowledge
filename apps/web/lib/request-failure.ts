import { ORPCError } from '@orpc/client';
import type { ApiErrorText } from './api-error-message';

/**
 * 送れなかった要求の結果。サーバーが断った（4xx）なら書いていないと分かり、
 * そのわけを出す。応答がない（通信が切れた）かサーバーで問題が起きた（5xx）なら、届いて書いたかどうかが分からない（unknown）。
 * unsettled は、書いたかどうかが分からないときに出す文
 */
export function requestFailure(
  error: unknown,
  unsettled: string,
  errorText: ApiErrorText,
): { message: string; unknown: boolean; loginRequired: boolean } {
  if (error instanceof ORPCError && error.status < 500) {
    return {
      message: errorText(error),
      unknown: false,
      loginRequired: error.code === 'UNAUTHORIZED',
    };
  }
  return { message: unsettled, unknown: true, loginRequired: false };
}
