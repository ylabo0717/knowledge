import { readAvatar } from '@knowledge/core';
import { Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { authenticateRequest, SESSION_COOKIE } from './authenticate.js';
import type { AppDeps } from './context.js';
import { cachedTag, REVALIDATE } from './etag.js';
import { problemResponse, toProblem } from './problem.js';

/**
 * 人のアイコンの画像（GET /avatars/{ユーザーID}）。画面が <img> で読むので、/files と同じく /api/v1 の外の Hono のルートにする。
 * ログインのセッションかトークンがあればだれでも読める。上げていない人・いない人・認証できないときは 404 で、
 * 画面はその下に頭文字のアイコンを置いておく。
 * 画像は替えるたびに ID が変わるので、ETag をその ID にして、変わっていなければ 304 を返す
 */
export function avatarsRoute(deps: AppDeps) {
  return new Hono().get('/:userId', async (c) => {
    const viewer = await authenticateRequest(deps, {
      authorization: c.req.header('authorization'),
      session: getCookie(c, SESSION_COOKIE),
    });
    const avatar =
      viewer === null
        ? ({ kind: 'none' } as const)
        : await readAvatar(deps, c.req.param('userId'), cachedTag(c));
    if (avatar.kind === 'none') {
      const response = problemResponse(
        toProblem({ code: 'NOT_FOUND', status: 404, message: 'アイコンがありません' }),
      );
      response.headers.set('cache-control', REVALIDATE);
      return response;
    }
    const headers = { etag: `"${avatar.avatarId}"`, 'cache-control': REVALIDATE };
    if (avatar.kind === 'unchanged') return c.body(null, 304, headers);
    return c.body(avatar.body as Uint8Array<ArrayBuffer>, 200, {
      'content-type': avatar.contentType,
      ...headers,
    });
  });
}
