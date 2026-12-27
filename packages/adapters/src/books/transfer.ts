import type { BookEntry } from '@knowledge/core';

/** 持ち主には保存した目次をすべて返す。読めない章や、読者には表示しない空の見出しを渡さない */
export function canTransferOutline(
  outline: readonly BookEntry[],
  readable: (id: string) => boolean,
) {
  let emptyHeading = false;
  for (const entry of outline) {
    if (entry.kind === 'heading') {
      if (emptyHeading) return false;
      emptyHeading = true;
    } else {
      if (!readable(entry.id)) return false;
      emptyHeading = false;
    }
  }
  return !emptyHeading;
}
