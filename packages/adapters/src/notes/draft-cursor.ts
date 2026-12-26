import type { DraftCursor, DraftListQuery, NoteDraft } from '@knowledge/core';

/** 続きを読むための、ページの最後の下書きの位置。留めた組の中かは、留めたものを先に並べたときだけ持つ */
export const draftCursor = (
  { pinned, updatedAt, id }: NoteDraft,
  { pinnedFirst }: DraftListQuery,
): DraftCursor => ({ updatedAt, id, ...(pinnedFirst && { pinned }) });
