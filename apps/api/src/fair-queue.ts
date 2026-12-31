import {
  contract,
  downloadFromUrl,
  notesZip,
  ownNotesZip,
  tooManyWaiting,
} from '@knowledge/contract';
import { PIECE_BYTES } from '@knowledge/core';
import type { Context, MiddlewareHandler } from 'hono';
import { getCookie } from 'hono/cookie';
import { bearerSecret, digest, isWebReaderSecret, SESSION_COOKIE } from './authenticate.js';
import { API_PREFIX, type AppDeps } from './context.js';
import { problemResponse, toProblem } from './problem.js';

/**
 * 1 つの列で待てる要求の数。1 つのページが並べて送る数（前段の HTTP/2 で 250 まで）では届かず、
 * 送り続けられてもメモリーを使い切らない数にする
 */
const MAX_WAITING = 300;

/** 同時に進める数。DB の接続（10 本）を 1 つのログインの要求で埋めにくくする。1 つのページが並べて送る要求は、6 ずつでも遅くならない */
const REQUESTS = { name: 'requests', running: 6 };
/** 本文が届き終わるまで続くので、遅い回線で大きなファイルを送っている間に、同じ人の画面を待たせないよう分ける */
const UPLOADS = { name: 'uploads', running: 3 };
/** 画像の多いページを開いても、同じ人のほかの要求の順番をふさがないよう分ける */
const FILES = { name: 'files', running: 6 };
/** 大きなファイルは送り終えるまで続くので、その間に小さな画像を待たせないよう、送り始める前に FILES を出てここに並ぶ */
const DOWNLOADS = { name: 'downloads', running: 6 };
/** すべてのノートを読みながら送るので重い */
const EXPORTS = { name: 'exports', running: 1 };

/**
 * 送りながら処理する応答が、これだけ進まなければ、終わったとみなして次に譲る。受け取る側が止めた書き出しは、サーバーの手を使わないので、
 * その人の次の書き出しを待たせない。応答は切らず、受け取る側が再開すれば続きを送る
 */
export const IDLE_MS = 30_000;

const pathOf = (procedure: { '~orpc': { route: { path?: string } } }) =>
  `${API_PREFIX}${procedure['~orpc'].route.path}`;
export const UPLOAD_PATH = pathOf(contract.attachments.upload);
/** 一時 URL のパスの、秘密の値の前まで */
const beforeSecret = (procedure: Parameters<typeof pathOf>[0]) =>
  pathOf(procedure).replace('{secret}', '');
export const UPLOAD_URL_PREFIX = beforeSecret(contract.attachments.uploadToUrl);
export const DOWNLOAD_URL_PREFIX = beforeSecret(downloadFromUrl);
const EXPORT_PATHS = new Set([pathOf(notesZip), pathOf(ownNotesZip)]);
/** 本人が許した書き出しを、一時 URL の中で受け取るパス */
const APPROVED_EXPORT = new RegExp(`^${API_PREFIX}/operation-requests/[^/]+/file$`);

/** 空くのを待つ要求の列。だれも使わなくなったら消すので、たまり続けない */
interface Lane {
  running: number;
  waiting: Set<() => void>;
}

/**
 * だれかがまとめて送った要求で、ほかの人の要求を待たせない。ログイン（Cookie）・トークン・一時 URL ごとに列を分け、同時に進める数を
 * 限り、残りは列で待たせる。断らずに待たせるので、並べて送るだけのふつうのページは失敗しない。
 * 認証より先に決めるので、人ではなくログインごとになり、いくつもログインすれば、その分だけ並べて進められる。使えない値も 1 つの列に
 * なるが、認証で断るだけなので軽い。
 * 何も付けない要求は限らない。1 つの列にまとめると、だれかがふさいだときに全員がログインできなくなり、分けるための手がかりもない。
 * ログインのほかは DB に触れずに断るので軽い。画面サーバーも、読む人みんなの分を 1 つの秘密の値で送るので限らない。
 * API は 1 つのプロセスで動かすので、メモリーで数える。
 * ownerOf は、トークンとログインより先に見る列の持ち主（一時 URL の秘密の値）
 */
export function shareFairly(
  deps: Pick<AppDeps, 'webReaderSecret'>,
  ownerOf: (c: Context) => string | null,
): MiddlewareHandler {
  const lanes = new Map<string, Lane>();

  /** 順番が来たら、終わったときに呼ぶ関数を返す。待てないほど多いか、待つ間に接続が切れたら null */
  async function enter(key: string, limit: number, signal: AbortSignal) {
    const lane = lanes.get(key) ?? { running: 0, waiting: new Set() };
    lanes.set(key, lane);
    if (lane.running < limit) lane.running++;
    else if (lane.waiting.size >= MAX_WAITING || !(await turn(lane, signal))) return null;
    return () => {
      const [next] = lane.waiting;
      // 次の要求に、そのまま場所を譲る
      if (next) next();
      else if (--lane.running === 0) lanes.delete(key);
    };
  }

  return async (c, next) => {
    const bearer = bearerSecret(c.req.header('authorization'));
    if (bearer !== null && isWebReaderSecret(deps, bearer)) return next();
    const credential = ownerOf(c) ?? bearer ?? getCookie(c, SESSION_COOKIE);
    if (credential === undefined) return next();
    const kind = kindOf(c);
    const owner = digest(credential).toString('base64');
    const enterLane = ({ name, running }: typeof REQUESTS) =>
      enter(`${name}:${owner}`, running, c.req.raw.signal);
    const leave = await enterLane(kind);
    if (leave === null) return tooMany();
    try {
      await next();
    } finally {
      // 本文を送りながら処理を続ける応答（書き出しと、MCP のツールの結果）は、ヘッダーではなく本文を送り終えるまでを 1 つと数える
      const streams =
        kind === EXPORTS || c.res.headers.get('content-type')?.startsWith('text/event-stream');
      if (streams && c.res.body) c.res = new Response(whenDone(c.res.body, leave), c.res);
      else {
        leave();
        // HEAD は本文を送らないので、順番を待たない
        if (kind === FILES && c.req.method !== 'HEAD' && isLargeFile(c.res)) {
          const res = await sendInTurn(c.res, enterLane);
          // 空にしてから入れないと、断る応答にも、ファイルの長さなどのヘッダーが写る
          c.res = undefined;
          c.res = res;
        }
      }
    }
  };
}

function tooMany() {
  const res = problemResponse(toProblem(tooManyWaiting));
  res.headers.set('retry-after', '1');
  return res;
}

/** 続きをストレージから読みながら送るファイルか。長さの分からないもの（読み替えて送る HTML）も入れる */
const isLargeFile = (res: Response) => {
  const length = res.headers.get('content-length');
  return res.ok && (length === null || Number(length) > PIECE_BYTES);
};

/** 大きなファイルを、順番が来てから送り始める */
async function sendInTurn(
  res: Response,
  enterLane: (lane: typeof DOWNLOADS) => Promise<(() => void) | null>,
) {
  if (res.body === null) return res;
  const leave = await enterLane(DOWNLOADS);
  if (leave !== null) return new Response(whenDone(res.body, leave), res);
  await res.body.cancel();
  return tooMany();
}

function kindOf({ req: { path } }: Context) {
  if (path === UPLOAD_PATH || path.startsWith(UPLOAD_URL_PREFIX)) return UPLOADS;
  if (/^\/(?:files|html)\//.test(path) || path.startsWith(DOWNLOAD_URL_PREFIX)) return FILES;
  return EXPORT_PATHS.has(path) || APPROVED_EXPORT.test(path) ? EXPORTS : REQUESTS;
}

/** 列に並び、順番が来たら true。その前に接続が切れたら、列から抜けて false */
function turn(lane: Lane, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const settle = (came: boolean) => {
      lane.waiting.delete(start);
      signal.removeEventListener('abort', gone);
      resolve(came);
    };
    const start = () => settle(true);
    const gone = () => settle(false);
    signal.addEventListener('abort', gone);
    if (signal.aborted) gone();
    else lane.waiting.add(start);
  });
}

/** 読み終えるか、途中で失敗するか、受け取る側がやめるか、IDLE_MS のあいだ進まなければ、done を 1 回だけ呼ぶ */
function whenDone(body: ReadableStream<Uint8Array>, done: () => void) {
  let called = false;
  const finish = () => {
    clearTimeout(idle);
    if (!called) done();
    called = true;
  };
  let idle = setTimeout(finish, IDLE_MS);
  const { readable, writable } = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      controller.enqueue(chunk);
      clearTimeout(idle);
      if (!called) idle = setTimeout(finish, IDLE_MS);
    },
  });
  // 失敗は readable にも伝わり、応答を送る側が扱う
  body
    .pipeTo(writable)
    .catch(() => {})
    .finally(finish);
  return readable;
}
