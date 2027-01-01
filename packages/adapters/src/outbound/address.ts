import { lookup as lookupHost } from 'node:dns';
import { isIP, type LookupFunction } from 'node:net';

/** 名前を引いた先に、つないでよいアドレスが 1 つもない */
export class AddressNotAllowedError extends Error {
  override readonly name = 'AddressNotAllowedError';
}

/** アドレスを直に書いた URL で、そのアドレスにつないではいけないか。この URL では lookup が呼ばれないので、つなぐ前に確かめる */
export function isRefusedLiteral(url: URL, isAllowed: (address: string) => boolean): boolean {
  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  return isIP(host) !== 0 && !isAllowed(host);
}

/**
 * 名前を 1 回だけ引き、つないでよいアドレスだけを返す lookup。つなぐ先はここで返したものに限られるので、
 * 確かめたあとに名前の指す先を変えられても、そちらへはつながない
 */
export const checkedLookup =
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
