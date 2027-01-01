import { lookup as lookupHost } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';

/** つなぐ先に、つないでよいアドレスが 1 つもない */
export class AddressNotAllowedError extends Error {
  override readonly name = 'AddressNotAllowedError';
}

/**
 * 利用者や管理者の書いた URL へ要求を送り、応答の見出しまでを待つ。つなぐのは isAllowed の許すアドレスだけ。転送は追わない。
 * 許さないアドレスなら AddressNotAllowedError、つながらないか signal で止めたらその誤りを投げる。
 * 応答の本文は、呼ぶ側が読むか捨てる（destroy）
 */
export function guardedRequest(
  url: URL,
  {
    isAllowed,
    body,
    ...options
  }: {
    isAllowed: (address: string) => boolean;
    method: 'GET' | 'POST';
    headers: Record<string, string | number>;
    signal: AbortSignal;
    body?: string;
  },
): Promise<IncomingMessage> {
  // アドレスを直に書いた URL では lookup が呼ばれないので、つなぐ前に確かめる
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  if (isIP(host) !== 0 && !isAllowed(host)) return Promise.reject(new AddressNotAllowedError(host));
  return new Promise((resolve, reject) => {
    const request = (url.protocol === 'https:' ? httpsRequest : httpRequest)(url, {
      ...options,
      // 接続を使い回さず、送るたびにアドレスを確かめる
      agent: false,
      lookup: checkedLookup(isAllowed),
    });
    request.on('response', resolve);
    request.on('error', reject);
    // 応答もエラーもないまま切れることがある（HTTP でない切り替えの 101）。結果が決まっていれば何も変わらない
    request.on('close', () => reject(new Error('応答の前に切れた')));
    request.end(body);
  });
}

/**
 * 名前を 1 回だけ引き、つないでよいアドレスだけを返す lookup。つなぐ先はここで返したものに限られるので、
 * 確かめたあとに名前の指す先を変えられても、そちらへはつながない
 */
const checkedLookup =
  (isAllowed: (address: string) => boolean): LookupFunction =>
  (hostname, options, callback) => {
    lookupHost(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(error, []);
      const allowed = addresses.filter(({ address }) => isAllowed(address));
      const [first] = allowed;
      if (first === undefined) return callback(new AddressNotAllowedError(hostname), []);
      if (options.all) return callback(null, allowed);
      callback(null, first.address, first.family);
    });
  };
