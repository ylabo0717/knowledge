import type { IdGenerator } from '@knowledge/core';

/**
 * UUID v7（RFC 9562）。先頭 48 ビットがミリ秒の UNIX 時刻なので、作った順に並ぶ。
 * 同じミリ秒の中の順番は、ここでは決まらない（uuidV7Ids がそろえる）。残りは乱数で埋め、版（7）と variant（10）のビットを立てる。
 * PostgreSQL 17 以前には uuidv7() がないため、アプリ側で作る。
 * now（ミリ秒の UNIX 時刻）はテストが時刻を決めるときに渡す
 */
export function uuidv7(now: number = Date.now()): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  const view = new DataView(bytes.buffer);
  view.setUint16(0, Math.floor(now / 2 ** 32));
  view.setUint32(2, now >>> 0);
  view.setUint8(6, (view.getUint8(6) & 0x0f) | 0x70);
  view.setUint8(8, (view.getUint8(8) & 0x3f) | 0x80);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** 最後に作った ID の時刻（ミリ秒） */
let last = 0;

/**
 * このプロセスの中では、同じミリ秒に続けて作っても、時計が戻っても、必ず作った順に並ぶ ID を作る。
 * 同じ時刻のものを ID の順に並べる一覧が、作った順になる。時刻が進んでいなければ 1 ミリ秒先の時刻で作る（RFC 9562 6.2）
 */
export const uuidV7Ids: IdGenerator = {
  newId: () => {
    last = Math.max(Date.now(), last + 1);
    return uuidv7(last);
  },
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * PostgreSQL の uuid 型として読める形か。ほかの文字列を渡すと DB がエラーを返すので、
 * ID を受け取る実装は先に確かめ、形の違う ID は「ない」とみなす（メモリーの実装も同じにそろえる）
 */
export function isUuid(value: string): boolean {
  return UUID.test(value);
}
