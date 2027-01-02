import type {
  listedPeerReview,
  manuscriptDiff,
  peerReview,
  peerReviewManuscript,
  peerSuggestion,
  receivedPeerReview,
} from '@knowledge/contract';
import {
  cancelPeerReview,
  confirmPeerReview,
  diffManuscripts,
  diffWithDraft,
  listPeerReviews,
  listReceivedPeerReviews,
  type ManuscriptDiff,
  type PeerReview,
  type ReceivedPeerReview,
  readPeerReview,
  requestPeerReviews,
  type Suggestion,
  suggestOnManuscript,
  withdrawPeerSuggestion,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireScope, requireSession, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { scanDraftOutput } from './notes.js';

/** 確認した日時。まだなら null */
const confirmedAtOf = ({ state }: PeerReview) => {
  if (state.kind === 'requested') return null;
  return (state.kind === 'confirmed' ? state.at : state.confirmedAt)?.toISOString() ?? null;
};

/** 中核の依頼を、書き手に見せる形にする */
function toPeerReviewOutput(review: PeerReview): z.input<typeof peerReview> {
  const { id, version, reviewer, message, createdAt, state } = review;
  return {
    ...{ id, version, reviewer, message },
    createdAt: createdAt.toISOString(),
    state:
      state.kind === 'canceled'
        ? { kind: 'canceled', at: state.at.toISOString(), confirmedAt: confirmedAtOf(review) }
        : toReadableState(review),
  };
}

/** 頼まれた人が読める依頼の状態。取り消した依頼を渡すのは、読めるかの確かめ漏れなので、返さずに失敗させる */
function toReadableState({ id, state }: PeerReview): z.input<typeof receivedPeerReview>['state'] {
  switch (state.kind) {
    case 'requested':
      return state;
    case 'confirmed':
      return { kind: 'confirmed', at: state.at.toISOString() };
    case 'canceled':
      throw new Error(`確認の依頼 ${id} は取り消されている`);
  }
}

/** 頼まれた人に見せる形。どのノートか（noteId）と、いまの下書きのことは含めない */
function toRequestedOutput(review: PeerReview) {
  return {
    id: review.id,
    requester: review.owner,
    version: review.version,
    createdAt: review.createdAt.toISOString(),
    state: toReadableState(review),
  };
}

const toReceivedOutput = ({
  review,
  title,
}: Pick<ReceivedPeerReview, 'review' | 'title'>): z.input<typeof receivedPeerReview> => ({
  ...toRequestedOutput(review),
  title,
});

/** 案を返した人に見せる形。下書きに入れたときのバージョン番号・下書きのどこに当たるか・いま入れられるかなど、下書きのことは含めない */
function toPeerSuggestionOutput({
  id,
  status,
  content,
  reason,
  origin,
  createdAt,
  closedAt,
  reply,
}: Suggestion): z.input<typeof peerSuggestion> {
  if (origin.kind !== 'peer' || (content.kind !== 'text' && content.kind !== 'remark')) {
    throw new Error(`修正提案 ${id} は原稿の確認で返されたものではない`);
  }
  const { original, replacement } = content;
  return {
    ...{ id, status, original, replacement, reason, reply },
    byAgent: origin.byAgent,
    createdAt: createdAt.toISOString(),
    closedAt: closedAt?.toISOString() ?? null,
  };
}

const toDiffOutput = (diff: ManuscriptDiff): z.input<typeof manuscriptDiff> => diff;

/** 人に頼む、原稿の確認の手続き */
export function peerReviewsRouter(deps: AppDeps) {
  return {
    request: os.peerReviews.request
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const version = input.headers['if-match'];
        if (version === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await requestPeerReviews(deps, viewer, input.params.id, version, input.body);
        switch (result.kind) {
          case 'requested':
            return { reviews: result.reviews.map(toPeerReviewOutput) };
          case 'not_found':
            throw errors.NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'user_not_found':
            throw errors.PEER_REVIEWERS_NOT_FOUND({ data: { handles: result.handles } });
          case 'conflict':
            throw errors.CONFLICT({
              data: { current: await scanDraftOutput(deps, viewer, result.current) },
            });
          case 'too_complex':
            throw errors.BODY_TOO_COMPLEX();
          case 'too_many':
            throw errors.TOO_MANY_PEER_REVIEWS();
        }
      }),
    list: os.peerReviews.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const listed = await listPeerReviews(deps, viewer, input.id);
        if (listed === null) throw errors.NOT_FOUND();
        return {
          reviews: listed.map(
            ({ review, changed, openSuggestions }): z.input<typeof listedPeerReview> => ({
              ...toPeerReviewOutput(review),
              changed,
              openSuggestions,
            }),
          ),
        };
      }),
    diff: os.peerReviews.diff
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const diff = await diffWithDraft(deps, viewer, input.id, input.reviewId);
        if (diff === null) throw errors.PEER_REVIEW_NOT_FOUND();
        return toDiffOutput(diff);
      }),
    cancel: os.peerReviews.cancel
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const result = await cancelPeerReview(deps, viewer, input.id, input.reviewId);
        switch (result.kind) {
          case 'canceled':
            return toPeerReviewOutput(result.review);
          case 'not_found':
            throw errors.PEER_REVIEW_NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
        }
      }),
    received: os.peerReviews.received
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context: { viewer } }) => ({
        reviews: (await listReceivedPeerReviews(deps, viewer)).map(toReceivedOutput),
      })),
    read: os.peerReviews.read
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const read = await readPeerReview(deps, viewer, input.reviewId);
        if (read === null) throw errors.PEER_REVIEW_NOT_FOUND();
        const { review, manuscript, others, suggestions } = read;
        const output: z.input<typeof peerReviewManuscript> = {
          ...toReceivedOutput({ review, title: manuscript.title }),
          message: review.message,
          markdown: manuscript.body,
          html: manuscript.html,
          others: others.map(toReceivedOutput),
          suggestions: suggestions.map(toPeerSuggestionOutput),
        };
        return output;
      }),
    diffBetween: os.peerReviews.diffBetween
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const diff = await diffManuscripts(deps, viewer, input.reviewId, input.from);
        if (diff === null) throw errors.PEER_REVIEW_NOT_FOUND();
        return toDiffOutput(diff);
      }),
    suggest: os.peerReviews.suggest
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const result = await suggestOnManuscript(deps, viewer, input.params.reviewId, input.body);
        switch (result.kind) {
          case 'saved':
            return toPeerSuggestionOutput(result.suggestion);
          case 'not_found':
            throw errors.PEER_REVIEW_NOT_FOUND();
          case 'text_not_found':
            throw errors.TEXT_NOT_FOUND();
          case 'too_many':
            throw errors.TOO_MANY_SUGGESTIONS();
        }
      }),
    withdraw: os.peerReviews.withdraw
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const { reviewId, suggestionId } = input;
        const result = await withdrawPeerSuggestion(deps, viewer, reviewId, suggestionId);
        switch (result.kind) {
          case 'closed':
            return toPeerSuggestionOutput(result.suggestion);
          case 'not_found':
            throw errors.SUGGESTION_NOT_FOUND();
          case 'already_closed':
            throw errors.SUGGESTION_CLOSED({
              data: { suggestion: toPeerSuggestionOutput(result.suggestion) },
            });
        }
      }),
    confirm: os.peerReviews.confirm
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context: { viewer }, input, errors }) => {
        const result = await confirmPeerReview(deps, viewer, input.reviewId);
        if (result.kind === 'not_found') throw errors.PEER_REVIEW_NOT_FOUND();
        return toRequestedOutput(result.review);
      }),
  };
}
