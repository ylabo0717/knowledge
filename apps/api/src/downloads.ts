import { downloadFromUrl } from '@knowledge/contract';
import { authenticateDownloadSecret, issueDownloadSecret, type TokenViewer } from '@knowledge/core';
import { Hono } from 'hono';
import { requireScope, requireToken, signedIn } from './authenticate.js';
import { avatarsRoute } from './avatars.js';
import { API_PREFIX, type AppDeps, os } from './context.js';
import { shareFairly } from './fair-queue.js';
import { filesRoute } from './files.js';
import { noteMarkdownRoute } from './note-markdown.js';
import { problemResponse, toProblem } from './problem.js';

/** ダウンロード用の一時 URL のパス。このあとに秘密の値が続く */
export const DOWNLOAD_URL_PATH = '/downloads';

export function createDownloadUrlRouter(deps: AppDeps) {
  return os.createDownloadUrl
    .use(signedIn(deps))
    .use(requireToken)
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const { secret, expiresAt } = await issueDownloadSecret(deps, context.viewer, input.path);
      return {
        url: `${deps.webOrigin}${API_PREFIX}${DOWNLOAD_URL_PATH}/${secret}`,
        expiresAt: expiresAt.toISOString(),
      };
    });
}

/**
 * 一時 URL からファイルを返すルート（GET /downloads/{秘密の値}）。
 * ふだんと同じルートを、発行に使ったトークンの持ち主として呼ぶ。読めるかの確かめ・ヘッダー・閲覧の記録を書き直さず、
 * ここに並べたルートのほかは、どんなパスでも呼べないようにするため
 */
export function downloadsRoute(deps: AppDeps) {
  const files = new Hono<{ Bindings: { viewer: TokenViewer } }>();
  // URL ごとの列だけでは、URL をいくつも発行すれば何件でも並べて読めるので、発行に使ったトークンごとにも並ばせる
  files.use(shareFairly(deps, (c) => c.env.viewer.tokenId));
  files
    .route('/files', filesRoute(deps))
    .route('/avatars', avatarsRoute(deps))
    .route(`${API_PREFIX}/notes`, noteMarkdownRoute(deps));
  files.notFound(() => {
    const { status, message } = downloadFromUrl['~orpc'].errorMap.NOT_FOUND;
    return problemResponse(toProblem({ code: 'NOT_FOUND', status, message }));
  });
  // 想定外のエラーは、ほかのルートと同じように、外側のアプリが記録して応答にする
  files.onError((error) => {
    throw error;
  });
  return new Hono().get('/:secret', async (c) => {
    const found = await authenticateDownloadSecret(deps, c.req.param('secret'));
    if (found === null) {
      const { status, message } = downloadFromUrl['~orpc'].errorMap.DOWNLOAD_URL_NOT_FOUND;
      return problemResponse(toProblem({ code: 'DOWNLOAD_URL_NOT_FOUND', status, message }));
    }
    const headers = new Headers();
    // 途中で切れたダウンロードの続きを受け取るためのものだけを渡す
    for (const name of ['range', 'if-range']) {
      const value = c.req.header(name);
      if (value !== undefined) headers.set(name, value);
    }
    const request = new Request(new URL(found.path, deps.webOrigin), {
      headers,
      signal: c.req.raw.signal,
    });
    return files.fetch(request, { viewer: found.viewer });
  });
}
