import { type bookmarkItem, dateTimeInput } from '@knowledge/contract';
import { type BookmarkCursor, type BookmarkPage, listBookmarks } from '@knowledge/core';
import { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { cursorCodec } from './cursor.js';
import { summaryOutputs, type ToSummaryOutput } from './notes.js';

/** ブックマークの一覧の nextCursor の中身 */
const bookmarkCursor = cursorCodec(z.object({ at: dateTimeInput, noteId: z.guid() }));

function encodeCursor({ at, noteId }: BookmarkCursor): string {
  return bookmarkCursor.encode({ at: at.toISOString(), noteId });
}

/** 送られた cursor を一覧の位置に戻す。encodeCursor が作った形でなければ 400 */
function decodeCursor(cursor: string): BookmarkCursor {
  const { at, noteId } = bookmarkCursor.decode(cursor);
  return { at: new Date(at), noteId };
}

function toBookmarkItemOutput(
  { note, bookmarkedAt }: BookmarkPage['items'][number],
  toSummary: ToSummaryOutput,
): z.input<typeof bookmarkItem> {
  return { note: toSummary(note), bookmarkedAt: bookmarkedAt.toISOString() };
}

/** 自分のブックマークの一覧（GET /me/bookmarks） */
export function bookmarksRouter(deps: AppDeps) {
  return os.me.bookmarks
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const page = await listBookmarks(deps, context.viewer, {
        after: input.cursor === undefined ? undefined : decodeCursor(input.cursor),
        limit: input.limit,
      });
      const toSummary = await summaryOutputs(
        deps,
        page.items.map((item) => item.note),
      );
      return {
        items: page.items.map((item) => toBookmarkItemOutput(item, toSummary)),
        nextCursor: page.next && encodeCursor(page.next),
      };
    });
}

/** 送ったノートのうち、自分がブックマークしているもの（GET /me/bookmarks/contains） */
export function bookmarkedRouter(deps: AppDeps) {
  return os.me.bookmarked
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const bookmarked = await deps.bookmarks.hasMany(context.viewer.userId, input.noteIds);
      return { noteIds: [...new Set(input.noteIds)].filter((id) => bookmarked.has(id)) };
    });
}
