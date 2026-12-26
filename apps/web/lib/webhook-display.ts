import type { Words } from '../i18n/words';
import type { Webhook } from './api';

/** Webhook の送り先の画面での、届いているかどうかの見せ方 */

export function webhookState({
  attempts,
  lastDeliveredAt,
}: Pick<Webhook, 'attempts' | 'lastDeliveredAt'>): 'unsent' | 'delivered' | 'failing' {
  if (attempts > 0) return 'failing';
  return lastDeliveredAt === null ? 'unsent' : 'delivered';
}

/** 応答の状態の番号。引数の型が決まっているので、契約に分類が増えると呼び出す側が型で落ちる */
const httpStatus = (reason: `HTTP_${number}`): string => reason.slice('HTTP_'.length);

/** 失敗の分類（API の lastError）の説明。HTTP_500 のような応答の状態は、番号を文に入れる */
export function webhookFailureText(
  reason: NonNullable<Webhook['lastError']>,
  t: Words<'Webhooks'>,
): string {
  switch (reason) {
    case 'TIMEOUT':
    case 'CONNECTION_FAILED':
    case 'ADDRESS_NOT_ALLOWED':
    case 'HOST_NOT_ALLOWED':
    case 'SECRET_UNREADABLE':
      return t(`failure.${reason}`);
    default:
      return t('failure.http', { status: httpStatus(reason) });
  }
}
