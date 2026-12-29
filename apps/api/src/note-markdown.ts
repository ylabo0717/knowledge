import { markdownRevision, noteMarkdown } from '@knowledge/contract';
import { readNoteMarkdown, recordNoteRead } from '@knowledge/core';
import { Hono } from 'hono';
import { authenticateRoute } from './authenticate.js';
import type { AppDeps } from './context.js';
import { problemResponse, toProblem } from './problem.js';

/**
 * 指定した版（省けば公開中の版）の Markdown の原文だけを返すルート（GET /api/v1/notes/{id}.md）。AI やスクリプトが本文をそのまま読むためのもので、
 * 応答が JSON でなく text/markdown なので oRPC の手続きにせず、/api/v1 の手続きより先に Hono のルートで受ける。
 * 読める範囲・認証・閲覧の記録は GET /notes/{id} と同じ（ログインのセッションか notes:read のトークン、読めなければ 404）
 */
export function noteMarkdownRoute(deps: AppDeps) {
  return new Hono().get('/:file{[^/]+\\.md}', async (c) => {
    const viewer = await authenticateRoute(deps, c, noteMarkdown);
    if (viewer instanceof Response) return viewer;
    const revision = markdownRevision.safeParse(c.req.query('revision'));
    if (!revision.success || (c.req.queries('revision')?.length ?? 0) > 1) {
      return problemResponse(
        toProblem({ code: 'BAD_REQUEST', ...noteMarkdown['~orpc'].errorMap.BAD_REQUEST }),
      );
    }
    const result = await readNoteMarkdown(
      deps,
      viewer,
      c.req.param('file').slice(0, -'.md'.length),
      revision.data,
    );
    if (result === null) {
      const { status, message } = noteMarkdown['~orpc'].errorMap.NOT_FOUND;
      return problemResponse(toProblem({ code: 'NOT_FOUND', status, message }));
    }
    await recordNoteRead(deps, viewer, result.note, 'api');
    return c.body(result.body, 200, { 'content-type': 'text/markdown; charset=utf-8' });
  });
}
