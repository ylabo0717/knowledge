import type { comment, commentThread, deletedComment } from '@knowledge/contract';
import {
  type CommentThread,
  type DeletedComment,
  deleteComment,
  editComment,
  type LiveComment,
  listComments,
  postComment,
  setCommentLike,
} from '@knowledge/core';
import { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { cursorCodec, invalidCursor } from './cursor.js';
import { idempotencyOf } from './idempotency.js';

/** 中核のコメントを応答の形にする */
function toCommentOutput(c: LiveComment): z.input<typeof comment> {
  return {
    ...c,
    createdAt: c.createdAt.toISOString(),
    editedAt: c.editedAt?.toISOString() ?? null,
  };
}

function toDeletedOutput({ id, createdAt }: DeletedComment): z.input<typeof deletedComment> {
  return { id, deleted: true, createdAt: createdAt.toISOString() };
}

function toThreadOutput(thread: CommentThread): z.input<typeof commentThread> {
  const replies = thread.replies.map(toCommentOutput);
  return thread.deleted
    ? { ...toDeletedOutput(thread), replies }
    : { ...toCommentOutput(thread), replies };
}

/** 一覧の nextCursor の中身。前のページの最後のコメント */
const listCursor = cursorCodec(z.object({ id: z.string() }));

/** コメントの手続き */
export function commentsRouter(deps: AppDeps) {
  return {
    list: os.comments.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const after = input.cursor === undefined ? null : listCursor.decode(input.cursor).id;
        const { limit } = input;
        const listed = await listComments(deps, context.viewer, input.id, { after, limit });
        switch (listed.kind) {
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'invalid_after':
            throw invalidCursor();
          case 'listed':
            return {
              comments: listed.threads.map(toThreadOutput),
              nextCursor: listed.next && listCursor.encode({ id: listed.next }),
              commentCount: listed.count,
              commentVersion: listed.version,
            };
        }
      }),
    create: os.comments.create
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const { id } = input.params;
        const { body, parentId, quote } = input.body;
        const result = await postComment(
          deps,
          context.viewer,
          id,
          { body, parentId, quote },
          idempotencyOf(input.headers['idempotency-key'], [
            id,
            parentId,
            body,
            // quote のない投稿は、quote を足す前に残した指紋と同じ形のままにする
            ...(quote === null ? [] : [quote.exact, quote.prefix, quote.suffix, quote.revision]),
            ...(quote?.start === undefined && quote?.strikes === undefined
              ? []
              : [quote.start, quote.strikes]),
          ]),
        );
        switch (result.kind) {
          case 'posted':
            return toCommentOutput(result.comment);
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'closed':
            throw errors.COMMENTS_CLOSED();
          case 'invalid_parent':
            throw errors.INVALID_PARENT();
          case 'invalid_quote':
            throw errors.INVALID_QUOTE();
          case 'too_complex':
            throw errors.BODY_TOO_COMPLEX();
          case 'key_reused':
            throw errors.IDEMPOTENCY_KEY_REUSED();
          case 'changed': {
            const { current } = result;
            throw errors.CONFLICT({
              data: {
                current: current.deleted ? toDeletedOutput(current) : toCommentOutput(current),
              },
            });
          }
        }
      }),
    update: os.comments.update
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const { id, body, baseVersion } = input;
        const result = await editComment(deps, context.viewer, id, { body, baseVersion });
        switch (result.kind) {
          case 'edited':
            return toCommentOutput(result.comment);
          case 'not_found':
            throw errors.COMMENT_NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'changed':
            throw errors.CONFLICT({ data: { current: toCommentOutput(result.current) } });
          case 'too_complex':
            throw errors.BODY_TOO_COMPLEX();
        }
      }),
    delete: os.comments.delete
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const version = input.headers['if-match'];
        if (version === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await deleteComment(deps, context.viewer, input.params.id, version);
        switch (result.kind) {
          case 'changed':
            throw errors.CONFLICT();
          case 'deleted':
            return;
          case 'not_found':
            throw errors.COMMENT_NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
        }
      }),
    like: os.comments.like
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await setCommentLike(deps, context.viewer, input.id, true);
        if (result.kind === 'not_found') throw errors.COMMENT_NOT_FOUND();
        return result.likes;
      }),
    unlike: os.comments.unlike
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await setCommentLike(deps, context.viewer, input.id, false);
        if (result.kind === 'not_found') throw errors.COMMENT_NOT_FOUND();
        return result.likes;
      }),
  };
}
