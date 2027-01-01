import {
  type AttachmentVariant,
  attachmentKind,
  canReadAttachment,
  DIAGRAM_CONTENT_TYPE,
  type FileBody,
  HTML_CONTENT_TYPE,
  hasScope,
  isVideoType,
  type RequestedRange,
  readAttachment,
  readVideoPart,
  type Viewer,
} from '@knowledge/core';
import { type Context, Hono } from 'hono';
import { routeViewer } from './authenticate.js';
import type { AppDeps } from './context.js';
import { cachedTag, REVALIDATE } from './etag.js';
import { htmlFrameResponse } from './html-frame.js';
import { problemResponse, toProblem } from './problem.js';
import { streamOf } from './stream.js';

/**
 * 添付ファイルの本体を返すルート（GET /files/{id}/{ファイル名}）。本体はバイナリーなので、oRPC の手続きではなく
 * Hono のルートにし、/api/v1 の外に置く。本文に貼った URL を、画像は画面がそのまま画像として読み、そのほかはリンクからダウンロードする。
 * URL のファイル名は人が見て分かるためのもので、ID だけでファイルを探す
 */

/**
 * Content-Disposition。画像は本文の中に出すので inline、そのほか（PDF・Office・テキスト）はダウンロードさせる。
 * 図（SVG）は、アドレス欄から開くとこのサービスのオリジンでスクリプトが動きうるので、画像でもダウンロードさせる（<img> には出る）
 * filename*（RFC 8187）では、encodeURIComponent が符号にしない ' ( ) * も使えない文字なので符号にする
 */
function contentDisposition(filename: string, contentType: string): string {
  const encoded = encodeURIComponent(filename).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  const inline = attachmentKind(contentType) === 'image' && contentType !== DIAGRAM_CONTENT_TYPE;
  return `${inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encoded}`;
}

/** ログインのセッションか Bearer トークン（notes:read）で認証した人。認証できないか、スコープがなければ null */
async function fileReader(deps: AppDeps, c: Context): Promise<Viewer | null> {
  const viewer = await routeViewer(deps, c);
  const mayRead =
    viewer !== null && (viewer.kind === 'session' || hasScope(viewer.scopes, 'notes:read'));
  return mayRead ? viewer : null;
}

/**
 * Range ヘッダーの求める部分。1 つの部分だけに応える。読めない書き方・いくつもの部分・条件（If-Range）が etag と合わないものは、
 * HTTP の決まりのとおり無いものとして全体を返す
 */
function requestedRange(c: Context, etag: string): RequestedRange | null {
  const [, start = '', end = ''] =
    /^bytes=(\d{0,15})-(\d{0,15})$/.exec(c.req.header('range') ?? '') ?? [];
  if ((c.req.header('if-range') ?? etag) !== etag) return null;
  if (start === '') return end === '' ? null : { last: Number(end) };
  if (end === '') return { start: Number(start) };
  return Number(start) <= Number(end) ? { start: Number(start), end: Number(end) } : null;
}

const fileHeaders = (filename: string, contentType: string, etag: string, body: FileBody) => ({
  // 流して返すと付かないので、受け取る側が進み具合を示せるよう自分で付ける
  'content-length': `${body.size}`,
  'content-type': contentType,
  'content-disposition': contentDisposition(filename, contentType),
  'cache-control': REVALIDATE,
  etag,
  ...(isVideoType(contentType) ? { 'accept-ranges': 'bytes' } : {}),
});

/** 読めないとき。ファイルがあるかを知らせないよう、ないときと同じにする */
const notFound = () =>
  problemResponse(
    toProblem({ code: 'NOT_FOUND', status: 404, message: 'ファイルが見つかりません' }),
  );

/** ?variant= の値と、作ったものの名前（元のファイル名に続ける拡張子） */
const VARIANT_EXTENSIONS: Record<AttachmentVariant, string> = {
  cover: '.webp',
  pdf: '.pdf',
  small: '.webp',
};

const isVariant = (value: string): value is AttachmentVariant =>
  Object.hasOwn(VARIANT_EXTENSIONS, value);

/**
 * ファイルの本体。HTML もここではダウンロードさせ、このサービスのオリジンでは開かせない。
 * 動画は、途中の位置から再生できるよう、一部だけも返す（Range）
 */
export function filesRoute(deps: AppDeps) {
  return new Hono().get('/:id/:name', async (c) => {
    // 本体の代わりに作ったもの（AttachmentVariant）。知らない値はないときと同じにする
    const asked = c.req.query('variant');
    if (asked !== undefined && !isVariant(asked)) return notFound();
    const viewer = await fileReader(deps, c);
    if (viewer === null) return notFound();
    const id = c.req.param('id');
    // 小さくした写真がなければ（まだ作っていない、動く画像など）本体を返す。本文の HTML は公開したときに決まり、あとから選び直せない
    const variant =
      asked === 'small' && !(await canReadAttachment(deps, viewer, id, asked)) ? undefined : asked;
    // 中身は ID ごとに変わらないので、ID を印にする。持っていても、読めるかは毎回確かめる
    const tag = variant === undefined ? id : `${id}-${variant}`;
    const etag = `"${tag}"`;
    if (cachedTag(c) === tag) {
      if (!(await canReadAttachment(deps, viewer, id, variant))) return notFound();
      return c.body(null, 304, { etag, 'cache-control': REVALIDATE });
    }
    const range = variant === undefined ? requestedRange(c, etag) : null;
    const part = range && (await readVideoPart(deps, viewer, id, range));
    if (part?.kind === 'out_of_range') {
      return c.body(null, 416, { 'content-range': `bytes */${part.attachment.size}` });
    }
    if (part) {
      const { attachment, span, body } = part;
      return c.body(streamOf(body.pieces()), 206, {
        ...fileHeaders(attachment.filename, attachment.contentType, etag, body),
        'content-range': `bytes ${span.start}-${span.end}/${attachment.size}`,
      });
    }
    const file = await readAttachment(deps, viewer, id, variant);
    if (file === null) return notFound();
    const extension = variant === undefined ? '' : VARIANT_EXTENSIONS[variant];
    return c.body(
      streamOf(file.body.pieces()),
      200,
      fileHeaders(`${file.attachment.filename}${extension}`, file.contentType, etag, file.body),
    );
  });
}

/**
 * 投稿された HTML を枠（iframe）の中で表示する（GET /html/{id}）。HTML でないファイルは 404。
 * アドレス欄から開くと、HTML がこのサービスのページに見え、外部のページへ勝手に移ることもできるので、枠の外では画面のビューアへ移す。
 * 枠の中かどうかを知らせない（Sec-Fetch-Dest を送らない）ブラウザーでも移す
 */
export function htmlRoute(deps: AppDeps) {
  return new Hono().get('/:id', async (c) => {
    const id = c.req.param('id');
    if (c.req.header('sec-fetch-dest') !== 'iframe') {
      return c.redirect(`/attachments/${encodeURIComponent(id)}`);
    }
    const viewer = await fileReader(deps, c);
    const file = viewer && (await readAttachment(deps, viewer, id));
    if (file?.contentType !== HTML_CONTENT_TYPE) return notFound();
    return htmlFrameResponse(file.body, deps.staticHtml);
  });
}
