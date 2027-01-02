import type { Review } from '@knowledge/core';

/** メモリーに持つレビューの依頼の行 */
export interface ReviewRow {
  review: Review;
  body: string | null;
  secret: string;
}
