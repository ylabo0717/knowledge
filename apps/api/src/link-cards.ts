import { linkCardImageKey } from '@knowledge/core';
import { Hono } from 'hono';
import { z } from 'zod';
import { routeViewer } from './authenticate.js';
import type { AppDeps } from './context.js';
import { REVALIDATE } from './etag.js';
import { problemResponse, toProblem } from './problem.js';

/** カードの画像の URL */
export const linkCardImageUrl = (imageId: string) => `/link-cards/${imageId}`;

/**
 * 外のサイトのリンクのカードの画像（GET /link-cards/{画像の ID}）。画面が <img> で読むので、/avatars と同じく /api/v1 の外に置く。
 * 公開されたページの画像なので、ログインした人ならだれでも読める。画像は替わるたびに ID が変わるので、ブラウザーに置いたものを確かめずに使わせる
 */
export function linkCardsRoute(deps: AppDeps) {
  return new Hono().get('/:imageId', async (c) => {
    const id = z.guid().safeParse(c.req.param('imageId'));
    const image =
      id.success && (await routeViewer(deps, c)) !== null
        ? await deps.storage.get(linkCardImageKey(id.data))
        : null;
    if (image === null) {
      const response = problemResponse(
        toProblem({ code: 'NOT_FOUND', status: 404, message: '画像がありません' }),
      );
      response.headers.set('cache-control', REVALIDATE);
      return response;
    }
    return c.body(image.body as Uint8Array<ArrayBuffer>, 200, {
      'content-type': image.contentType,
      'cache-control': 'private, max-age=31536000, immutable',
    });
  });
}
