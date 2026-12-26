/**
 * Webhook。ノートに変更があったことだけを社内の別システムへ知らせ、
 * 何が変わったかは、受け取った側が自分のトークンの権限で GET /changes から読む
 */

/**
 * 届かなかったわけの分類。HTTP_ は 2xx でない応答（転送も含む）の状態、TIMEOUT は時間の上限までに応答がない、
 * CONNECTION_FAILED は名前を引けない・つながらない・証明書を確かめられない、ADDRESS_NOT_ALLOWED は知らせてはいけないアドレス、
 * HOST_NOT_ALLOWED は運用者が送信を許していないホスト（OutboundPolicy）、
 * SECRET_UNREADABLE は署名に使う秘密の値を復号できない（SETTINGS_SECRET が替わった。交換すれば送れる）
 */
export type WebhookFailure =
  | `HTTP_${number}`
  | 'TIMEOUT'
  | 'CONNECTION_FAILED'
  | 'ADDRESS_NOT_ALLOWED'
  | 'HOST_NOT_ALLOWED'
  | 'SECRET_UNREADABLE';

/** 登録した送り先。署名に使う秘密の値は持たない */
export interface Webhook {
  id: string;
  url: string;
  createdAt: Date;
  /** 最後に届いた日時。まだ届いていなければ null */
  lastDeliveredAt: Date | null;
  /** 続けて失敗した回数。届くと 0 に戻る */
  attempts: number;
  /** 最後の失敗の分類。続けて失敗しているときだけ入る */
  lastError: WebhookFailure | null;
  /** 次に送り直す時刻。続けて失敗しているときだけ入る */
  nextAttemptAt: Date | null;
}

/** 送り先へ送る知らせ。変更があったことだけで、ノートの ID・題・本文は持たない */
export interface WebhookMessage {
  /** 知らせの ID。送り直しても同じなので、受け取った側は重なりを見分けられる */
  id: string;
  type: 'notes.changed';
  /** 送る時刻 */
  at: Date;
}

/** 続けて失敗した回数ごとの、次に送り直すまでの待ち時間（分）。使い切ったら WEBHOOK_RETRY_LAST_MINUTES おきに試し続ける */
export const WEBHOOK_RETRY_MINUTES = [1, 2, 4, 8, 16, 32];
export const WEBHOOK_RETRY_LAST_MINUTES = 60;

/**
 * 続けて attempts 回失敗した送り先へ、次に送り直す時刻。
 * 送り先ごとに待つ知らせは 1 つだけで溜まらないので、イベントの配信（nextDeliveryAt）と違って隔離しない
 */
export function nextWebhookAttemptAt(attempts: number, now: Date): Date {
  const minutes = WEBHOOK_RETRY_MINUTES[attempts - 1] ?? WEBHOOK_RETRY_LAST_MINUTES;
  return new Date(now.getTime() + minutes * 60_000);
}

/** 署名に使う秘密の値を交換したあと、前の値でも署名し続ける時間。受け取る側が新しい値に替えるまで、知らせを断られないようにする */
export const WEBHOOK_SECRET_OVERLAP_MS = 24 * 60 * 60_000;

/** URL の、どこへ送るかだけを残す。パスとクエリーには受け取る側の秘密の値が入ることがあるので、監査ログとログにはこちらを残す */
export const urlOrigin = (url: string): string => /^https?:\/\/[^/?#]*/.exec(url)?.[0] ?? '';
