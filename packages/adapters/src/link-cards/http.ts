import type { IncomingHttpHeaders, IncomingMessage } from 'node:http';
import type {
  LinkPageFailure,
  LinkPageReader,
  LinkPageResult,
  OutboundPolicy,
} from '@knowledge/core';
import { AddressNotAllowedError, guardedRequest } from '../outbound/request.js';
import { realTimers, type Timers } from '../timers.js';
import { isPublicAddress } from './address.js';
import { decodePage, readPageMeta } from './html.js';

/** ページと画像のそれぞれで、転送も含めて読み終えるまでの時間の上限（ミリ秒） */
export const LINK_PAGE_TIMEOUT_MS = 10_000;
/** ページは、ここまで読んで打ち切る。共有用の情報は先頭にある */
export const PAGE_MAX_BYTES = 512 * 1024;
/** これより大きい画像は使わない */
export const IMAGE_MAX_BYTES = 2 * 1024 * 1024;
/** 追う転送の数 */
const MAX_REDIRECTS = 3;

type Got =
  | { kind: 'got'; url: URL; contentType: string; bytes: Uint8Array; cut: boolean }
  | { kind: 'failed'; reason: LinkPageFailure };

const failed = (reason: LinkPageFailure) => ({ kind: 'failed', reason }) as const;

/**
 * リンク先のページを HTTP の GET で読み、題・説明・画像を取り出す。
 * つなぐのは、管理者の除いていないサイト（allows）の、公開されたアドレス（isPublicAddress）の決まったポートだけ。転送のたびに確かめ直す。Cookie や、ノートの場所の分かるものは送らない
 */
export class HttpLinkPageReader implements LinkPageReader {
  private readonly outbound: OutboundPolicy;
  private readonly timers: Timers;
  private readonly isAllowed: (address: string) => boolean;
  private readonly isAllowedPort: (port: string) => boolean;

  /** isAllowed と isAllowedPort は、テストが自分自身で待つサーバーを読むときに差し替える */
  constructor({
    outbound,
    timers = realTimers,
    isAllowed = isPublicAddress,
    // 既定のポート（http の 80、https の 443）は、URL では空になる
    isAllowedPort = (port) => port === '',
  }: {
    outbound: OutboundPolicy;
    timers?: Timers;
    isAllowed?: (address: string) => boolean;
    isAllowedPort?: (port: string) => boolean;
  }) {
    this.outbound = outbound;
    this.timers = timers;
    this.isAllowed = isAllowed;
    this.isAllowedPort = isAllowedPort;
  }

  async read(written: string, allows: (url: string) => boolean): Promise<LinkPageResult> {
    const url = URL.parse(written);
    // URL として読めない（ポートが大きすぎるなど）
    if (url === null) return failed('ADDRESS_NOT_ALLOWED');
    const page = await this.get(
      url,
      allows,
      'text/html,application/xhtml+xml',
      PAGE_MAX_BYTES,
      isHtml,
    );
    if (page.kind === 'failed') return page;
    const { title, description, image } = readPageMeta(decodePage(page.bytes, page.contentType));
    return {
      kind: 'page',
      title,
      description,
      image: image === null ? null : await this.image(image.trim(), page.url, allows),
    };
  }

  /** 画像のバイト列か、読めなかったわけ。URL として読めないか大きすぎれば null。種類は中身で決めるので、Content-Type は見ない */
  private async image(
    src: string,
    page: URL,
    allows: (url: string) => boolean,
  ): Promise<Uint8Array | LinkPageFailure | null> {
    const url = URL.parse(src, page);
    if (url === null) return null;
    const got = await this.get(
      url,
      allows,
      'image/png,image/jpeg,image/webp,image/gif',
      IMAGE_MAX_BYTES,
    );
    if (got.kind === 'failed') return got.reason;
    return got.cut ? null : got.bytes;
  }

  /** accepts が断った応答は、本文を読まずに NOT_HTML にする */
  private async get(
    first: URL,
    allows: (url: string) => boolean,
    accept: string,
    maxBytes: number,
    accepts: (headers: IncomingHttpHeaders) => boolean = () => true,
  ): Promise<Got> {
    const stop = new AbortController();
    const timer = this.timers.setTimeout(() => stop.abort(), LINK_PAGE_TIMEOUT_MS);
    try {
      let url = first;
      for (let followed = 0; followed <= MAX_REDIRECTS; followed++) {
        const refused = this.refusal(url, allows);
        if (refused !== null) return failed(refused);
        const response = await this.request(url, accept, stop.signal);
        const { statusCode = 0, headers } = response;
        if (statusCode >= 300 && statusCode < 400 && headers.location !== undefined) {
          response.destroy();
          const next = URL.parse(headers.location, url);
          if (next === null) return failed(`HTTP_${statusCode}`);
          url = next;
          continue;
        }
        if (statusCode !== 200) {
          response.destroy();
          return failed(`HTTP_${statusCode}`);
        }
        if (!accepts(headers)) {
          response.destroy();
          return failed('NOT_HTML');
        }
        const body = await readUpTo(response, maxBytes);
        return { kind: 'got', url, contentType: headers['content-type'] ?? '', ...body };
      }
      return failed('TOO_MANY_REDIRECTS');
    } catch (error) {
      if (stop.signal.aborted) return failed('TIMEOUT');
      return failed(
        error instanceof AddressNotAllowedError ? 'ADDRESS_NOT_ALLOWED' : 'CONNECTION_FAILED',
      );
    } finally {
      this.timers.clearTimeout(timer);
    }
  }

  /** つなぐ前に URL だけで分かる、読んではいけないわけ */
  private refusal(url: URL, allows: (url: string) => boolean): LinkPageFailure | null {
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !this.isAllowedPort(url.port)) {
      return 'ADDRESS_NOT_ALLOWED';
    }
    if (!this.outbound.allows(url.href)) return 'HOST_NOT_ALLOWED';
    return allows(url.href) ? null : 'HOST_EXCLUDED';
  }

  private request(url: URL, accept: string, signal: AbortSignal): Promise<IncomingMessage> {
    // URL に書かれた利用者名とパスワードは送らない
    const target = new URL(url);
    target.username = '';
    target.password = '';
    return guardedRequest(target, {
      isAllowed: this.isAllowed,
      method: 'GET',
      signal,
      headers: {
        accept,
        // 圧縮した応答は受けない。展開した大きさにも上限が要るようになる
        'accept-encoding': 'identity',
        'user-agent': 'Mozilla/5.0 (compatible; knowledge-link-card/1.0)',
      },
    });
  }
}

const isHtml = (headers: IncomingHttpHeaders) =>
  /^\s*(?:text\/html|application\/xhtml\+xml)\b/i.test(headers['content-type'] ?? '');

/** 本文を maxBytes まで読む。超える分は読まずに切り、cut を true にする */
async function readUpTo(
  response: IncomingMessage,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; cut: boolean }> {
  const chunks: Buffer[] = [];
  let length = 0;
  // 途中で抜けると、接続も切れる
  for await (const chunk of response as AsyncIterable<Buffer>) {
    chunks.push(chunk);
    length += chunk.byteLength;
    if (length > maxBytes) break;
  }
  return { bytes: Buffer.concat(chunks).subarray(0, maxBytes), cut: length > maxBytes };
}
