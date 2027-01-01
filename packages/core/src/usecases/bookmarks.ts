import type { NoteSummary, SessionViewer, Viewer } from '../domain/note.js';
import type {
  BookmarkCursor,
  BookmarkRepository,
  BookRepository,
  Clock,
  NoteRepository,
  TaskMarkChange,
} from '../ports/index.js';
import { getNote, listNotes } from './notes.js';

/** ブックマークの操作が使う接続口。ノートを読めるかとノートの見出しは、ノートのモジュールの公開している口で読む */
export interface BookmarkDeps {
  books: Pick<BookRepository, 'resumeChapters'>;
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
  bookId?: string,
): Promise<{ bookmarked: boolean } | null> {
  const note = await getNote(deps, viewer, id);
  if (note === null) return null;
  if (bookmarked) {
    const chapter =
      bookId &&
      (await deps.books.resumeChapters(viewer.userId, new Map([[note.id, bookId]]))).get(note.id);
    await deps.bookmarks.add({
      ...(chapter && { bookId: chapter.id }),
      userId: viewer.userId,
      noteId: note.id,
      at: deps.clock.now(),
      savedRevision: note.revision,
    });
  } else {
    await deps.bookmarks.remove(viewer.userId, note.id);
  }
  return { bookmarked };
}

/** 画面で確認した版だけを記録する。照合の直後に再公開されても、新しい版には進めない。 */
export async function reviewBookmark(
  deps: Pick<BookmarkDeps, 'notes' | 'bookmarks'>,
  viewer: Viewer,
  entry: BookmarkCursor,
  revision: number,
) {
  const note = await getNote(deps, viewer, entry.noteId);
  if (!note) return null;
  if (note.revision !== revision) return { reviewed: false };
  return (await deps.bookmarks.review(viewer.userId, entry, revision)) ? { reviewed: true } : null;
}

/** 1 つのノートに残す自分用のチェックの数。書き換わった項目の印も残るので、上限を設ける */
export const TASK_MARKS_MAX = 1000;

/** 自分用のチェックの印と、いま公開中の版の番号 */
interface TaskMarks {
  keys: string[];
  revision: number;
}

/** ノートのチェックリストに付けた自分用のチェック（GET /notes/{id}/task-marks）。読めないノートは null */
export async function getTaskMarks(
  deps: Pick<BookmarkDeps, 'notes' | 'bookmarks'>,
  viewer: SessionViewer,
  id: string,
): Promise<TaskMarks | null> {
  const note = await getNote(deps, viewer, id);
  if (note === null) return null;
  const keys = await deps.bookmarks.taskMarks(viewer.userId, note.id);
  return { keys, revision: note.revision };
}

/** 自分用のチェックを付け外しし、確定したものを返す（PATCH /notes/{id}/task-marks）。ノートは変えない。読めないノートは null */
export async function changeTaskMarks(
  deps: Pick<BookmarkDeps, 'notes' | 'bookmarks'>,
  viewer: SessionViewer,
  id: string,
  change: TaskMarkChange,
): Promise<TaskMarks | null> {
  const note = await getNote(deps, viewer, id);
  if (note === null) return null;
  const keys = await deps.bookmarks.changeTaskMarks(viewer.userId, note.id, change, TASK_MARKS_MAX);
  return { keys, revision: note.revision };
}

export interface BookmarkPage {
  items: {
    note: NoteSummary;
    resumeBook?: { id: string; title: string };
    excerpt: string | null;
    bookmarkedAt: Date;
    savedRevision: number | null;
    reviewedRevision: number | null;
    currentRevision: number;
    compareFrom: number | null;
  }[];
  next: BookmarkCursor | null;
}

type ListingDeps = Pick<BookmarkDeps, 'notes' | 'bookmarks' | 'books'>;

/** 更新順は閲覧範囲を絞ってからノートでページを切る。保存順では読めなくなったノートの分だけ件数が減る。 */
async function rowsOf(
  deps: ListingDeps,
  viewer: Viewer,
  query: { after?: BookmarkCursor; limit: number; sort?: 'updated' | undefined },
) {
  if (query.sort === 'updated') {
    const { after, limit } = query;
    const page = await listNotes(deps, viewer, {
      noteIds: await deps.bookmarks.noteIdsOf(viewer.userId),
      publishedOnly: true,
      limit,
      after: after && { updatedAt: after.at, id: after.noteId },
    });
    const ids = page.notes.map((n) => n.id);
    const [entries, previews] = await Promise.all([
      deps.bookmarks.findMany(viewer.userId, ids),
      deps.notes.findLinkPreviews(ids, viewer.userId),
    ]);
    const byNote = new Map(previews.map((p) => [p.note.id, p]));
    const byId = new Map(entries.map((e) => [e.noteId, e]));
    return {
      items: page.notes.flatMap((note) => {
        const entry = byId.get(note.id);
        const preview = byNote.get(note.id);
        // 更新順の一覧を取ったあとに改訂されたら、新しい版の書き出しを前の版と並べない。
        const excerpt = preview && preview.note.revision === note.revision ? preview.excerpt : null;
        return entry ? [{ note, entry, excerpt }] : [];
      }),
      next: page.next && { at: page.next.updatedAt, noteId: page.next.id },
    };
  }
  const page = await deps.bookmarks.list(viewer.userId, query);
  const previews = await deps.notes.findLinkPreviews(
    page.items.map((i) => i.noteId),
    viewer.userId,
  );
  const byId = new Map(previews.map((p) => [p.note.id, p]));
  return {
    items: page.items.flatMap((entry) => {
      const preview = byId.get(entry.noteId);
      return preview ? [{ ...preview, entry }] : [];
    }),
    next: page.next,
  };
}

/** 保存順・更新順とも、見出しと版は同じノートの読み取り結果を使う。 */
export async function listBookmarks(
  deps: ListingDeps,
  viewer: Viewer,
  query: { after?: BookmarkCursor; limit: number; sort?: 'updated' | undefined },
): Promise<BookmarkPage> {
  const page = await rowsOf(deps, viewer, query);
  const items: BookmarkPage['items'] = [];
  const pairs = new Map<string, string>();
  const candidates = new Map<string, number>();
  for (const { note, entry, excerpt } of page.items) {
    if (note.revision === null) continue;
    if (entry.bookId) pairs.set(note.id, entry.bookId);
    const { savedRevision, reviewedRevision } = entry;
    const from = reviewedRevision ?? savedRevision;
    const changed = from !== null && from < note.revision;
    const own = note.owner.id === viewer.userId;
    // 指定した人だけに見せていた版は、現在のノートを公開していても履歴から読めるとは限らない。
    if (changed && !own && note.visibility === 'public') candidates.set(note.id, from);
    items.push({
      note,
      excerpt,
      bookmarkedAt: entry.at,
      savedRevision,
      reviewedRevision,
      currentRevision: note.revision,
      compareFrom: changed && own ? from : null,
    });
  }
  const [shared, chapters] = await Promise.all([
    deps.notes.sharedPublishedRevisions(candidates),
    deps.books.resumeChapters(viewer.userId, pairs),
  ]);
  for (const item of items) {
    const book = chapters.get(item.note.id);
    if (book) item.resumeBook = book;
    if (shared.has(item.note.id)) item.compareFrom = candidates.get(item.note.id) ?? null;
  }
  return { items, next: page.next };
}
