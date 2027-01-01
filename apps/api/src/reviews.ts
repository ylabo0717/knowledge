import type { review as reviewSchema } from '@knowledge/contract';
import {
  type CurrentReview,
  cancelReview,
  finishReview,
  latestReview,
  readManuscript,
  startReview,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireSession, reviewGrant, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { scanDraftOutput } from './notes.js';

/** 中核の依頼を応答の形にする。PC の側にも返すので、どのノートか、だれが頼んだかは含めない */
function toReviewOutput({
  noteId: _,
  requesterId: _requesterId,
  createdAt,
  expiresAt,
  state,
  ...review
}: CurrentReview): z.input<typeof reviewSchema> {
  return {
    ...review,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    state: 'at' in state ? { ...state, at: state.at.toISOString() } : state,
  };
}

/** 編集画面から、自分の PC の AI に頼むレビューの手続き */
export function reviewsRouter(deps: AppDeps) {
  return {
    start: os.reviews.start
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const version = input.headers['if-match'];
        if (version === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await startReview(deps, viewer, input.params.id, version, input.body);
        switch (result.kind) {
          case 'started':
            return { review: toReviewOutput(result.review), secret: result.secret };
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'conflict':
            throw errors.CONFLICT({
              data: { current: await scanDraftOutput(deps, viewer, result.current) },
            });
          case 'scope_invalid':
            throw errors.REVIEW_SCOPE_INVALID();
          case 'too_complex':
            throw errors.PARAGRAPHS_UNAVAILABLE();
          case 'too_many':
            throw errors.TOO_MANY_SUGGESTIONS();
        }
      }),
    latest: os.reviews.latest
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const result = await latestReview(deps, viewer, input.id);
        if (result.kind === 'not_found') throw errors.NOT_FOUND();
        return { review: result.review && toReviewOutput(result.review) };
      }),
    cancel: os.reviews.cancel
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const review = await cancelReview(deps, viewer, input.id, input.reviewId);
        if (review === null) throw errors.REVIEW_NOT_FOUND();
        return toReviewOutput(review);
      }),
    manuscript: os.reviews.manuscript
      .use(reviewGrant(deps))
      .handler(({ context: { grant }, errors }) => {
        const result = readManuscript(deps, grant);
        if (result.kind === 'closed') throw errors.REVIEW_CLOSED();
        return result.manuscript;
      }),
    result: os.reviews.result
      .use(reviewGrant(deps))
      .handler(async ({ context: { grant }, input, errors }) => {
        const result = await finishReview(deps, grant, input.body);
        switch (result.kind) {
          case 'finished':
            return toReviewOutput(result.review);
          case 'not_found':
            throw errors.REVIEW_NOT_FOUND();
          case 'closed':
            throw errors.REVIEW_CLOSED();
        }
      }),
  };
}
