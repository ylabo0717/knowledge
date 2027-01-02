import type { NewPeerReviews, PeerReview, ReviewManuscript } from '@knowledge/core';

/** メモリーに持つ原稿の確認の依頼の行。ノートとバージョン番号は原稿から、人の名前は読むときに引く */
export interface PeerReviewRow
  extends Pick<PeerReview, 'id' | 'manuscriptId' | 'message' | 'createdAt' | 'state'> {
  ownerId: string;
  reviewerId: string;
}

/** メモリーに持つ原稿の行 */
export interface ManuscriptRow extends ReviewManuscript {
  attachmentIds: NewPeerReviews['manuscript']['attachmentIds'];
}
