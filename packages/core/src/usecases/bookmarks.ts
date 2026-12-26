import type { NoteSummary, Viewer } from '../domain/note.js';
import type { BookmarkCursor, BookmarkRepository, Clock, NoteRepository } from '../ports/index.js';
import { getNote } from './notes.js';

/** ブックマークの操作が使う接続口。ノートを読めるかとノートの見出しは、ノートのモジュールの公開している口で読む */
export interface BookmarkDeps {
  bookmarks: BookmarkRepository;
  notes: NoteRepository;
  clock: Clock;
}

/**
 * ブックマークする（bookmarked が true）か外す（false）（PUT / DELETE /notes/{id}/bookmark）。何度送っても同じ結果になる。
 * 自分のノートもブックマークできる。読めないノート（getNote が null）は null
 */
export async function setBookmark(
  deps: BookmarkDeps,
  viewer: Viewer,
  id: string,
  bookmarked: boolean,
): Promise<{ bookmarked: boolean } | null> {
  const note = await getNote(deps, viewer, id);
  if (note === null) return null;
  if (bookmarked) {
    await deps.bookmarks.add({ userId: viewer.userId, noteId: note.id, at: deps.clock.now() });
  } else {
    await deps.bookmarks.remove(viewer.userId, note.id);
  }
  return { bookmarked };
}

export interface BookmarkPage {
  items: { note: NoteSummary; bookmarkedAt: Date }[];
  /** 続きがあれば、このページの最後の項目の位置。なければ null */
  next: BookmarkCursor | null;
}

/**
 * 自分のブックマーク（GET /me/bookmarks）。付けた日時の新しい順に、ノートのいまの見出しで返す。
 * 見せるかはノートのいまの状態で確かめ、一覧（listNotes）に並ばないノート（非公開にされた他人のノート、ゴミ箱のノート）は除く。
 * ブックマークは残すので、公開に戻れば、またここに並ぶ。続きがあっても limit 件より少なく返すことがある
 */
export async function listBookmarks(
  deps: Pick<BookmarkDeps, 'bookmarks' | 'notes'>,
  viewer: Viewer,
  query: { after?: BookmarkCursor; limit: number },
): Promise<BookmarkPage> {
  const page = await deps.bookmarks.list(viewer.userId, query);
  const summaries = await deps.notes.findSummaries(
    page.items.map((i) => i.noteId),
    viewer.userId,
  );
  const byId = new Map(summaries.map((s) => [s.id, s]));
  return {
    items: page.items.flatMap(({ noteId, at }) => {
      const note = byId.get(noteId);
      return note === undefined ? [] : [{ note, bookmarkedAt: at }];
    }),
    next: page.next,
  };
}
