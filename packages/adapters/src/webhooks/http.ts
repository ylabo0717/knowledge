import { createHmac } from 'node:crypto';
import { lookup as lookupHost } from 'node:dns';
import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import type {
  WebhookFailure,
  WebhookMessage,
  WebhookSecrets,
  WebhookSender,
  WebhookSendResult,
} from '@knowledge/core';
import { realTimers, type Timers } from '../timers.js';
import { isDeliverableAddress } from './address.js';
import { webhookKey } from './secret.js';

/** 1 回の送信の時間の上限（ミリ秒）。名前を引くところから応答の状態が届くまで */
export const WEBHOOK_TIMEOUT_MS = 10_000;

/** 名前を引いた先に、送ってよいアドレスが 1 つもない */
class AddressNotAllowedError extends Error {
  override readonly name = 'AddressNotAllowedError';
}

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
    const url = new URL(target.url);
    // アドレスを直に書いた URL では lookup が呼ばれないので、ここで確かめる
    const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
    if (isIP(host) !== 0 && !this.isDeliverable(host)) return failed('ADDRESS_NOT_ALLOWED');

    const body = JSON.stringify({ type, at: at.toISOString() });
    const timestamp = Math.floor(at.getTime() / 1000);
    return new Promise((resolve) => {
      const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
        method: 'POST',
        // 接続を使い回さず、送るたびにアドレスを確かめる
        agent: false,
        lookup: this.lookup,
        headers: {
          'content-type': 'application/json',
          'webhook-id': id,
          'webhook-timestamp': timestamp,
          // 受け取る側は、どれか 1 つが合えばよい（Standard Webhooks の、秘密の値を交換するときの形）
          'webhook-signature': target.secrets
            .map((secret) => webhookSignature(secret, id, timestamp, body))
            .join(' '),
        },
      });
      const timer = this.timers.setTimeout(() => finish(failed('TIMEOUT')), WEBHOOK_TIMEOUT_MS);
      const finish = (result: WebhookSendResult) => {
        this.timers.clearTimeout(timer);
        resolve(result);
        request.destroy();
      };
      request.on('response', ({ statusCode = 0 }) =>
        finish(
          statusCode >= 200 && statusCode < 300
            ? { kind: 'delivered' }
            : failed(`HTTP_${statusCode}`),
        ),
      );
      request.on('error', (error: NodeJS.ErrnoException) =>
        finish(
          error instanceof AddressNotAllowedError
            ? failed('ADDRESS_NOT_ALLOWED')
            : failed('CONNECTION_FAILED', error.code),
        ),
      );
      // 応答もエラーもないまま切れることがある（HTTP でない切り替えの 101）。結果が決まっていれば何も変わらない
      request.on('close', () => finish(failed('CONNECTION_FAILED')));
      request.end(body);
    });
  }

  /** 名前を引き、送ってよいアドレスだけを返す。つなぐ先はここで返したものに限られる */
  private readonly lookup: LookupFunction = (hostname, options, callback) => {
    lookupHost(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, []);
      const deliverable = addresses.filter(({ address }) => this.isDeliverable(address));
      const [first] = deliverable;
      if (first === undefined) return callback(new AddressNotAllowedError(hostname), []);
      if (options.all) return callback(null, deliverable);
      callback(null, first.address, first.family);
    });
  };
}

const failed = (reason: WebhookFailure, code: string | null = null): WebhookSendResult => ({
  kind: 'failed',
  reason,
  code,
});
