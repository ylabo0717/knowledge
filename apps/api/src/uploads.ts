import { randomUUID } from 'node:crypto';
import { open, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FairTurns } from '@knowledge/adapters';
import { IMAGE_MAX_BYTES } from '@knowledge/contract';
import type { Context, MiddlewareHandler, Next } from 'hono';
import { streamOf } from './stream.js';

/** 本文の大きさの上限と、超えたときの応答。hono の bodyLimit に渡すものと同じ形 */
export interface BodyLimit {
  maxSize: number;
  onError: (c: Context) => Response;
}

/** multipart の区切りとヘッダーの分 */
export const MULTIPART_OVERHEAD_BYTES = 64 * 1024;

/** 画像の上限までなら、人数分が重なってもメモリーに収まる */
const SMALL_BYTES = IMAGE_MAX_BYTES + MULTIPART_OVERHEAD_BYTES;

/**
 * アップロードの本文は、種類を見分けて位置情報を除く間は全体をメモリーに置くので、同時に扱う数を限る。
 * ログインやトークン、一時 URL はいくつでも作れるので、だれのものか分かってから、人ごとに数える（each）。
 * 大きなファイルは、みんなの合計も限る（large）。遅い回線や止まった相手がその順番をふさがないよう、届き終わるまではディスクに
 * 置き、順番が来てからメモリーに読む
 */
export function limitUploads() {
  const each = new FairTurns<string>(Number.POSITIVE_INFINITY, 3);
  const large = new FairTurns<string>(4, 2);
  const uploaders = new WeakMap<Context, string>();
  return {
    /** userId の人の要求として、順番が来てから進める。本文にはまだ触れない */
    enter: (userId: string, c: Context, next: Next) =>
      each.run(userId, () => {
        uploaders.set(c, userId);
        return next();
      }),
    /** 大きな本文を受け取り終えてから、順番に進める。長さの分かる本文は、呼ぶ前に上限と比べておく */
    receive:
      ({ maxSize, onError }: BodyLimit): MiddlewareHandler =>
      async (c, next) => {
        const userId = uploaders.get(c);
        const length = c.req.header('content-length');
        const small = length !== undefined && Number(length) <= SMALL_BYTES;
        if (userId === undefined || small || c.req.raw.body === null) return next();
        const received = await spool(c.req.raw.body, maxSize);
        if (received === 'too_large') return onError(c);
        try {
          await large.run(userId, () => {
            const init = { body: received.read(), duplex: 'half' };
            c.req.raw = new Request(c.req.raw, init);
            return next();
          });
        } finally {
          await received.close();
        }
      },
  };
}

/** 本文をディスクに置く。maxSize を超えたらやめる。途中で落ちても残らないよう、開いたらすぐに名前を消す */
async function spool(body: ReadableStream<Uint8Array>, maxSize: number) {
  const path = join(tmpdir(), `knowledge-upload-${randomUUID()}`);
  const file = await open(path, 'wx+', 0o600);
  try {
    await unlink(path);
    let size = 0;
    for await (const piece of body) {
      size += piece.byteLength;
      if (size > maxSize) {
        await file.close();
        return 'too_large';
      }
      await file.writeFile(piece);
    }
  } catch (error) {
    await file.close();
    throw error;
  }
  return {
    read: () => streamOf(file.createReadStream({ start: 0, autoClose: false })),
    close: () => file.close(),
  };
}
