import { downloadFromUrl, ownExportInput } from '@knowledge/contract';
import {
  authenticateDownloadSecret,
  findApprovedRequest,
  issueDownloadSecret,
  type TokenViewer,
} from '@knowledge/core';
import { Hono } from 'hono';
import { requireScope, requireToken, signedIn } from './authenticate.js';
import { avatarsRoute } from './avatars.js';
import { API_PREFIX, type AppDeps, os } from './context.js';
import { DOWNLOAD_URL_PREFIX, shareFairly } from './fair-queue.js';
import { filesRoute } from './files.js';
import { noteMarkdownRoute } from './note-markdown.js';
import { ownZipResponse, publicZipResponse } from './notes-zip.js';
import { problemResponse, toProblem } from './problem.js';

export function createDownloadUrlRouter(deps: AppDeps) {
  return os.createDownloadUrl
    .use(signedIn(deps))
    .use(requireToken)
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const { secret, expiresAt } = await issueDownloadSecret(deps, context.viewer, input.path);
      return {
        url: `${deps.webOrigin}${DOWNLOAD_URL_PREFIX}${secret}`,
        expiresAt: expiresAt.toISOString(),
      };
    });
}

/**
 * 本人が画面で許した書き出し（me.exportZip と notes.exportZip の依頼）を返すルート。依頼したトークンが一時 URL で受け取るときにだけ通る。
 * トークンにはできない操作なので、許した本人として作る。中身は受け取るときのもので、選んだノートのバージョンは書き出しが照合する
 */
function approvedExportsRoute(deps: AppDeps) {
  return new Hono<{ Bindings: { viewer: TokenViewer } }>().get('/:id/file', async (c) => {
    const approved = await findApprovedRequest(deps, c.env.viewer, c.req.param('id'));
    switch (approved?.request.operation) {
      case 'me.exportZip':
        return ownZipResponse(deps, approved.owner, ownExportInput.parse(approved.request.input));
      case 'notes.exportZip':
        return publicZipResponse(deps, approved.owner);
      default:
        return c.notFound();
    }
  });
}

/**
 * 一時 URL からファイルを返すルート（GET /downloads/{秘密の値}）。
 * ふだんと同じルートを、発行に使ったトークンの持ち主として呼ぶ。読めるかの確かめ・ヘッダー・閲覧の記録を書き直さず、
 * ここに並べたルートのほかは、どんなパスでも呼べないようにするため
 */
export function downloadsRoute(deps: AppDeps) {
  const { errorMap } = downloadFromUrl['~orpc'];
  const files = new Hono<{ Bindings: { viewer: TokenViewer } }>();
  // URL ごとの列だけでは、URL をいくつも発行すれば何件でも並べて読めるので、発行に使ったトークンごとにも並ばせる
  files.use(shareFairly(deps, (c) => c.env.viewer.tokenId));
  files
    .route('/files', filesRoute(deps))
    .route('/avatars', avatarsRoute(deps))
    .route(`${API_PREFIX}/notes`, noteMarkdownRoute(deps))
    .route(`${API_PREFIX}/operation-requests`, approvedExportsRoute(deps));
  files.notFound(() => problemResponse(toProblem({ code: 'NOT_FOUND', ...errorMap.NOT_FOUND })));
  // 想定外のエラーは、ほかのルートと同じように、外側のアプリが記録して応答にする
  files.onError((error) => {
    throw error;
  });
  return new Hono().get('/:secret', async (c) => {
    const found = await authenticateDownloadSecret(deps, c.req.param('secret'));
    if (found === null) {
      return problemResponse(
        toProblem({ code: 'DOWNLOAD_URL_NOT_FOUND', ...errorMap.DOWNLOAD_URL_NOT_FOUND }),
      );
    }
    const headers = new Headers();
    // 途中で切れたダウンロードの続きを受け取るためのものだけを渡す
    for (const name of ['range', 'if-range']) {
      const value = c.req.header(name);
      if (value !== undefined) headers.set(name, value);
    }
    const request = new Request(new URL(found.path, deps.webOrigin), {
      // HEAD を GET として渡すと、本文を送らないのに、大きなファイルを送る順番を待つ
      method: c.req.method,
      headers,
      signal: c.req.raw.signal,
    });
    return files.fetch(request, { viewer: found.viewer });
  });
}
