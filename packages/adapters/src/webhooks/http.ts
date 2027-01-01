import { createHmac } from 'node:crypto';
import type {
  WebhookFailure,
  WebhookMessage,
  WebhookSecrets,
  WebhookSender,
  WebhookSendResult,
} from '@knowledge/core';
import { AddressNotAllowedError, guardedRequest } from '../outbound/request.js';
import { realTimers, type Timers } from '../timers.js';
import { isDeliverableAddress } from './address.js';
import { webhookKey } from './secret.js';

/** 1 回の送信の時間の上限（ミリ秒）。名前を引くところから応答の状態が届くまで */
export const WEBHOOK_TIMEOUT_MS = 10_000;

/** Standard Webhooks の署名（webhook-signature に並べる値の 1 つ）。timestamp は送る時刻の UNIX 時間（秒） */
function webhookSignature(secret: string, id: string, timestamp: number, body: string): string {
  const signature = createHmac('sha256', webhookKey(secret)).update(`${id}.${timestamp}.${body}`);
  return `v1,${signature.digest('base64')}`;
}

/**
 * 知らせを HTTP の POST で送る。署名と見出しは Standard Webhooks の形。
 * 転送は追わず、応答は状態だけを見て本文を読まない。
 * 名前は 1 回だけ引き、引いた先のうち確かめたアドレスにだけつなぐ（確かめたあとに名前の指す先を変えられても、そちらへはつながない）
 */
export class HttpWebhookSender implements WebhookSender {
  private readonly isDeliverable: (address: string) => boolean;
  private readonly timers: Timers;

  /** isDeliverable は送ってよいアドレスか。テストが、自分自身で待つサーバーへ送るときに差し替える */
  constructor({
    isDeliverable = isDeliverableAddress,
    timers = realTimers,
  }: { isDeliverable?: (address: string) => boolean; timers?: Timers } = {}) {
    this.isDeliverable = isDeliverable;
    this.timers = timers;
  }

  async send(
    target: { url: string; secrets: WebhookSecrets },
    { id, type, at }: WebhookMessage,
  ): Promise<WebhookSendResult> {
    const body = JSON.stringify({ type, at: at.toISOString() });
    const timestamp = Math.floor(at.getTime() / 1000);
    const stop = new AbortController();
    const timer = this.timers.setTimeout(() => stop.abort(), WEBHOOK_TIMEOUT_MS);
    try {
      const response = await guardedRequest(new URL(target.url), {
        isAllowed: this.isDeliverable,
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'webhook-id': id,
          'webhook-timestamp': timestamp,
          // 受け取る側は、どれか 1 つが合えばよい（Standard Webhooks の、秘密の値を交換するときの形）
          'webhook-signature': target.secrets
            .map((secret) => webhookSignature(secret, id, timestamp, body))
            .join(' '),
        },
        signal: stop.signal,
        body,
      });
      response.destroy();
      const { statusCode = 0 } = response;
      return statusCode >= 200 && statusCode < 300
        ? { kind: 'delivered' }
        : failed(`HTTP_${statusCode}`);
    } catch (error) {
      if (stop.signal.aborted) return failed('TIMEOUT');
      return error instanceof AddressNotAllowedError
        ? failed('ADDRESS_NOT_ALLOWED')
        : failed('CONNECTION_FAILED', (error as NodeJS.ErrnoException).code);
    } finally {
      this.timers.clearTimeout(timer);
    }
  }
}

const failed = (reason: WebhookFailure, code: string | null = null): WebhookSendResult => ({
  kind: 'failed',
  reason,
  code,
});
