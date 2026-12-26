import { FileServerUnreachableError } from '@knowledge/core';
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

/** 次に試すまでの時間 */
export const RETRY_MS = 1000;
/** つながるまで試し直す回数。落ちたコンテナは数秒で起動し直す */
const RETRIES = 30;

interface Limits {
  timeoutMs: number;
  maxBytes: number;
  timers: Timers;
}

/** 応答。body は成功（2xx）の本文で、maxBytes を超えたら null。ほかの状態の本文は読まない */
interface Reply {
  status: number;
  body: Uint8Array | null;
}

/**
 * ファイルを POST して、応答を受け取る。つながらなければ、つながるまで RETRY_MS ごとに試し直し、RETRIES 回試してもつながらなければ FileServerUnreachableError。
 * ファイルを開いて落ちたサーバーが起動し直すのを待たないと、後ろの正常なファイルが、落とすファイルをあきらめるまで何分も処理されない
 */
export async function postFile(
  url: string,
  init: Pick<RequestInit, 'body' | 'headers'>,
  limits: Limits,
): Promise<Reply | 'interrupted'> {
  for (let retries = 0; ; retries++) {
    try {
      return await postOnce(url, init, limits);
    } catch (error) {
      if (!failedFor(error, UNREACHABLE)) throw error;
      if (retries === RETRIES) throw new FileServerUnreachableError(error);
    }
    await new Promise<void>((resolve) => limits.timers.setTimeout(resolve, RETRY_MS));
  }
}

/** 時間の上限までに返らないか、送ったあとに接続が切れたら（メモリーを使い切ってサーバーごと落ちた、途中でサーバーを入れ替えた）'interrupted' */
async function postOnce(
  url: string,
  init: Pick<RequestInit, 'body' | 'headers'>,
  { timeoutMs, maxBytes, timers }: Limits,
): Promise<Reply | 'interrupted'> {
  const controller = new AbortController();
  const { signal } = controller;
  const timer = timers.setTimeout(() => controller.abort(), timeoutMs);
  try {
    // 転送に従うと、切り離したサーバーが、ジョブ処理からだけつながる所へ送らせることができる
    const response = await fetch(url, { ...init, method: 'POST', redirect: 'error', signal });
    if (response.ok) return { status: response.status, body: await readUpTo(response, maxBytes) };
    await response.body?.cancel();
    return { status: response.status, body: null };
  } catch (error) {
    if (signal.aborted || failedFor(error, DROPPED)) return 'interrupted';
    throw error;
  } finally {
    timers.clearTimeout(timer);
  }
}

/** 応答の本文を maxBytes まで読む。超えたら、呼んだ側のメモリーを使い切らせないよう、そこで受け取るのをやめて null */
async function readUpTo(response: Response, maxBytes: number): Promise<Uint8Array | null> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.byteLength;
    if (size > maxBytes) return null;
    chunks.push(chunk);
  }
  const { buffer, byteOffset, byteLength } = Buffer.concat(chunks);
  return new Uint8Array(buffer, byteOffset, byteLength);
}
