import type { Timers } from '../timers.js';

/**
 * 信用できないファイルを開くために切り離したサーバー（変換のサーバーと、添付ファイルを読むサーバー）とのやりとり。
 * どちらも、開いたファイルに乗っ取られているかもしれないものとして扱う
 */

/** つながったあとに接続が切れたときの、fetch の失敗の原因（cause.code） */
const DROPPED = new Set(['UND_ERR_SOCKET', 'ECONNRESET', 'EPIPE']);
/** つながらないときの原因。コンテナが起動し直しているあいだは、名前も引けない */
const UNREACHABLE = new Set(['ECONNREFUSED', 'EHOSTUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);

const failedFor = (error: unknown, codes: Set<string>): boolean => {
  const cause = error instanceof Error ? error.cause : undefined;
  return cause instanceof Error && 'code' in cause && codes.has(String(cause.code));
};

/** ファイルを送ったあとに接続が切れたか。大きなファイルでメモリーを使い切ってサーバーごと落ちたときや、途中でサーバーを入れ替えたときに起きる（つながらないときは含めない） */
export const isDropped = (error: unknown): boolean => failedFor(error, DROPPED);

/** つながらないときに、次に試すまでの時間 */
export const RETRY_MS = 1000;
/** つながるまで試し直す回数。落ちたコンテナは数秒で起動し直す */
const RETRIES = 30;

/**
 * サーバーにつながらなければ、つながるまで RETRY_MS ごとに request を試し直す。RETRIES 回試してもつながらなければ、その失敗を投げる。
 * ファイルを開いて落ちたサーバーが起動し直すのを待たないと、後ろの正常なファイルが、落とすファイルをあきらめるまで何分も処理されない
 */
export async function whenReachable<T>(request: () => Promise<T>, timers: Timers): Promise<T> {
  for (let retries = 0; ; retries++) {
    try {
      return await request();
    } catch (error) {
      if (retries === RETRIES || !failedFor(error, UNREACHABLE)) throw error;
    }
    await new Promise<void>((resolve) => timers.setTimeout(resolve, RETRY_MS));
  }
}

/** 応答の本文を maxBytes まで読む。超えたら、呼んだ側のメモリーを使い切らせないよう、そこで受け取るのをやめて null */
export async function readUpTo(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}
