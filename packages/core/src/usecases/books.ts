import type { NoteSummary, SessionViewer, Viewer } from '../domain/note.js';
import type {
  Book,
  BookContent,
  BookCursor,
  BookEntry,
  BookListQuery,
  BookRepository,
  BookSelection,
  Clock,
  IdempotencyKey,
  IdGenerator,
  KeyedBook,
  NoteRepository,
  NoteViewRepository,
} from '../ports/index.js';
import { readableNotes } from './notes.js';

/** 本の操作が使う接続口。ノートを読めるかとノートの見出しは、ノートのモジュールの公開している口で読む */
export interface BookDeps {
  books: BookRepository;
  notes: Pick<NoteRepository, 'findSummaries'>;
  ids: IdGenerator;
  clock: Clock;
}

/** 読む人に見せる本。並びは、読む人ごとに違うので外す */
type SeenBook = Omit<Book, 'outline'>;

/** 読む人から見た本 */
export interface OpenedBook {
  book: SeenBook;
  /** 読む人の一覧（listNotes）に並ぶ、公開したことのあるノートだけを、読む順に並べたもの */
  notes: NoteSummary[];
  /** 目次に出す見出しと、そのすぐ下に出るノート */
  headings: { title: string; noteId: string }[];
  /** 保存したままの並び。読めないノートがあることをほかの人に知らせないよう、作った人のほかには null */
  outline: BookEntry[] | null;
}

/** 一覧に並べる本。noteCount は、読む人が読めるノートだけの数 */
export interface ListedBook {
  book: SeenBook;
  noteCount: number;
}

export type CreateBookResult =
  | { kind: 'created'; opened: OpenedBook }
  /** 入れられないノートの ID が混ざっていた */
  | { kind: 'notes_unavailable'; noteIds: string[] }
  /** 同じ Idempotency-Key で、中身の違う要求を先に受けている */
  | { kind: 'key_reused' }
  /** 送り直しだが、先に作った本がそのあとに書き換えられている */
  | { kind: 'changed'; current: OpenedBook };

type EntryToSave = BookEntry & { revision?: number | undefined };
type ContentToSave = Omit<BookContent, 'outline'> & { outline: EntryToSave[] };

/** 選んだ版は今回の保存条件。目次に残すと、その後の再公開に追従できなくなる。 */
function selection(
  viewerId: string,
  entries: EntryToSave[],
): { outline: BookEntry[]; check: BookSelection } {
  const revisions = new Map<string, number>();
  const outline = entries.map((entry): BookEntry => {
    if (entry.kind === 'heading') return entry;
    if (entry.revision !== undefined) revisions.set(entry.id, entry.revision);
    return { kind: 'note', id: entry.id };
  });
  return { outline, check: { viewerId, revisions } };
}

/** 本の中身のうち変えるもの。noteIds は、見出しを変えないときに送るノートだけの並び（withNoteOrder） */
export type BookChanges = Partial<ContentToSave> & { noteIds?: string[] | undefined };

export type UpdateBookResult =
  | { kind: 'updated'; opened: OpenedBook }
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  | { kind: 'notes_unavailable'; noteIds: string[] }
  | { kind: 'conflict'; current: OpenedBook };

export type DeleteBookResult = { kind: 'conflict' | 'deleted' | 'not_found' | 'forbidden' };

/** 本を作る（POST /books） */
export async function createBook(
  deps: BookDeps,
  viewer: Viewer,
  content: ContentToSave,
  idempotency: IdempotencyKey | null,
): Promise<CreateBookResult> {
  // 送り直しなら、先に作ったあとに読めなくなったノートがあっても先の結果を返せるよう、ノートより先に確かめる
  const existing =
    idempotency && (await deps.books.findByIdempotencyKey(viewer.userId, idempotency.key));
  if (existing) return resent(deps, viewer, content, idempotency, existing);
  const unavailable = await unavailableNotes(deps, viewer, noteIdsOf(content.outline));
  if (unavailable.length > 0) return { kind: 'notes_unavailable', noteIds: unavailable };
  const { outline, check } = selection(viewer.userId, content.outline);
  const created = await deps.books.create(
    {
      ...content,
      outline,
      id: deps.ids.newId(),
      ownerId: viewer.userId,
      at: deps.clock.now(),
      idempotency,
    },
    check,
  );
  if (created.kind === 'notes_unavailable') return created;
  return created.kind === 'created'
    ? { kind: 'created', opened: await open(deps, viewer, created.book) }
    : resent(deps, viewer, content, idempotency, created);
}

/** 同じ Idempotency-Key の本がすでにあるときの、作成の結果 */
async function resent(
  deps: Pick<BookDeps, 'notes'>,
  viewer: Viewer,
  content: BookContent,
  idempotency: IdempotencyKey | null,
  existing: KeyedBook,
): Promise<CreateBookResult> {
  if (existing.fingerprint !== idempotency?.fingerprint) return { kind: 'key_reused' };
  const opened = await open(deps, viewer, existing.book);
  return sameContent(existing.book, content)
    ? { kind: 'created', opened }
    : { kind: 'changed', current: opened };
}

/** 本を読む（GET /books/{id}）。公開の本か自分の本でなければ、ないときと同じく null */
export async function getBook(
  deps: Pick<BookDeps, 'books' | 'notes'>,
  viewer: Viewer,
  id: string,
): Promise<OpenedBook | null> {
  const book = await readableBook(deps, viewer, id);
  return book && open(deps, viewer, book);
}

/**
 * 本のノートのうち、viewer が画面で読んだものの ID（GET /books/{id}/reads）。順番は決めない。
 * 読んだことはほかの人に見せないので、本の応答には入れず、本人のログインだけに返す。本を読めなければ null
 */
export async function getBookReads(
  deps: Pick<BookDeps, 'books' | 'notes'> & { views: Pick<NoteViewRepository, 'openedNoteIds'> },
  viewer: SessionViewer,
  id: string,
): Promise<string[] | null> {
  const book = await readableBook(deps, viewer, id);
  if (book === null) return null;
  const read = await deps.views.openedNoteIds(viewer.userId, noteIdsOf(book.outline));
  // 読んだあとに読めなくなったノートは、本に入っていることも知らせない
  return [...(await readableNotes(deps, viewer.userId, read)).keys()];
}

/**
 * 読める本の一覧（GET /books）。更新した日時の新しい順。
 * 読めないノート（query.note）で絞ると、入れた本があっても 0 件にして、そのノートがあることを知らせない
 */
export async function listBooks(
  deps: Pick<BookDeps, 'books' | 'notes'>,
  viewer: Viewer,
  query: Omit<BookListQuery, 'readableBy'>,
): Promise<{ books: ListedBook[]; next: BookCursor | null }> {
  if (query.note !== undefined && !(await readableNotes(deps, viewer.userId, [query.note])).size) {
    return { books: [], next: null };
  }
  const page = await deps.books.list({ ...query, readableBy: viewer.userId });
  const readable = await readableNotes(
    deps,
    viewer.userId,
    page.books.flatMap((book) => noteIdsOf(book.outline)),
  );
  return {
    books: page.books.map(({ outline, ...book }) => ({
      book,
      noteCount: noteIdsOf(outline).filter((id) => readable.has(id)).length,
    })),
    next: page.next,
  };
}

/**
 * 本を書き換える（PATCH /books/{id}）。送らなかった項目は変えない。書き換えられるのは作った人だけ。
 * 新しく入れるノートは、いま読める、公開したことのあるノートに限る。すでに入れてあるノートは、読めなくなっていても残せる
 * （並べ替えただけで、一時的に非公開になったノートが消えないように）
 */
export async function updateBook(
  deps: BookDeps,
  viewer: Viewer,
  id: string,
  expectedVersion: number,
  changes: BookChanges,
): Promise<UpdateBookResult> {
  const book = await readableBook(deps, viewer, id);
  if (book === null) return { kind: 'not_found' };
  if (book.owner.id !== viewer.userId) return { kind: 'forbidden' };
  if (book.version !== expectedVersion) {
    return { kind: 'conflict', current: await open(deps, viewer, book) };
  }
  // 既定の値は undefined のときだけ使われるので、emoji を null で外せる
  const {
    title = book.title,
    emoji = book.emoji,
    description = book.description,
    visibility = book.visibility,
    outline = changes.noteIds === undefined
      ? book.outline
      : withNoteOrder(book.outline, changes.noteIds),
  } = changes;
  const kept = new Set(noteIdsOf(book.outline));
  const added = noteIdsOf(outline).filter((noteId) => !kept.has(noteId));
  const unavailable = await unavailableNotes(deps, viewer, added);
  if (unavailable.length > 0) return { kind: 'notes_unavailable', noteIds: unavailable };
  const selected = selection(viewer.userId, outline);
  const result = await deps.books.update(
    id,
    expectedVersion,
    { title, emoji, description, visibility, outline: selected.outline },
    deps.clock.now(),
    selected.check,
  );
  if (result.kind === 'notes_unavailable') return result;
  if (result.kind === 'gone') return { kind: 'not_found' };
  const opened = await open(deps, viewer, result.book);
  return result.kind === 'updated'
    ? { kind: 'updated', opened }
    : { kind: 'conflict', current: opened };
}

/** 本を消す（DELETE /books/{id}）。消せるのは作った人だけで、入れたノートは消えない */
export async function deleteBook(
  deps: Pick<BookDeps, 'books'>,
  viewer: Viewer,
  id: string,
  version: number,
): Promise<DeleteBookResult> {
  const book = await readableBook(deps, viewer, id);
  if (book === null) return { kind: 'not_found' };
  if (book.owner.id !== viewer.userId) return { kind: 'forbidden' };
  if (book.version !== version) return { kind: 'conflict' };
  const deleted = await deps.books.delete(id, viewer.userId, book.version);
  if (deleted) return { kind: 'deleted' };
  // 同じ版を別の画面から先に消したときは、再確認する本がもうない。
  return { kind: (await deps.books.findById(id)) === null ? 'not_found' : 'conflict' };
}

/** 公開の本か、自分の本 */
export async function readableBook(
  deps: Pick<BookDeps, 'books'>,
  viewer: Viewer,
  id: string,
): Promise<Book | null> {
  const book = await deps.books.findById(id);
  return book?.visibility === 'public' || book?.owner.id === viewer.userId ? book : null;
}

/** ids のうち、viewer が本に入れられないノート（ない、読めない、ゴミ箱にある、公開したことがない） */
async function unavailableNotes(
  deps: Pick<BookDeps, 'notes'>,
  viewer: Viewer,
  ids: string[],
): Promise<string[]> {
  const readable = await readableNotes(deps, viewer.userId, ids);
  return ids.filter((id) => !readable.has(id));
}

async function open(
  deps: Pick<BookDeps, 'notes'>,
  viewer: Viewer,
  { outline, ...book }: Book,
): Promise<OpenedBook> {
  const noteIds = noteIdsOf(outline);
  const readable = await readableNotes(deps, viewer.userId, noteIds);
  return {
    book,
    notes: noteIds.flatMap((id) => readable.get(id) ?? []),
    headings: shownHeadings(outline, readable),
    outline: book.owner.id === viewer.userId ? outline : null,
  };
}

/** 並びのうち、ノートだけの ID。読む順 */
export const noteIdsOf = (outline: readonly BookEntry[]): string[] =>
  outline.flatMap((entry) => (entry.kind === 'note' ? entry.id : []));

/** 読む人の目次に出す見出し。次の見出しまでに読めるノートがなければ、読めないノートがあることを知らせないよう出さない */
function shownHeadings(
  outline: readonly BookEntry[],
  readable: ReadonlyMap<string, NoteSummary>,
): OpenedBook['headings'] {
  const shown: OpenedBook['headings'] = [];
  let waiting: string | null = null;
  for (const entry of outline) {
    if (entry.kind === 'heading') waiting = entry.title;
    else if (waiting !== null && readable.has(entry.id)) {
      shown.push({ title: waiting, noteId: entry.id });
      waiting = null;
    }
  }
  return shown;
}

/**
 * 見出しを残したまま、ノートの並びを noteIds に置き換える。ノートだけを足し外しする操作（画面の「本に入れる」）と、見出しを知らないクライアントが、見出しを消さないため。
 * 見出しは、すぐ下にあったノート（外したなら、その次に残るノート）の上に置く。
 * 後ろに残るノートがない見出しは、もとからあって残るノートのうち最後のものの後ろ（なければ先頭）に置き、続けて足したノートをその下に入れる
 */
function withNoteOrder(outline: readonly BookEntry[], noteIds: readonly string[]): BookEntry[] {
  const wanted = new Set(noteIds);
  const above = new Map<string, BookEntry[]>();
  let waiting: BookEntry[] = [];
  for (const entry of outline) {
    if (entry.kind === 'heading') waiting.push(entry);
    else if (wanted.has(entry.id)) {
      above.set(entry.id, waiting);
      waiting = [];
    }
  }
  const placed = noteIds.flatMap((id): BookEntry[] => [
    ...(above.get(id) ?? []),
    { kind: 'note', id },
  ]);
  const last = placed.findLastIndex((entry) => entry.kind === 'note' && above.has(entry.id));
  return placed.toSpliced(last + 1, 0, ...waiting);
}

const sameContent = (a: BookContent, b: BookContent): boolean =>
  a.title === b.title &&
  a.emoji === b.emoji &&
  a.description === b.description &&
  a.visibility === b.visibility &&
  a.outline.length === b.outline.length &&
  a.outline.every((entry, i) => sameEntry(entry, b.outline[i]));

const sameEntry = (a: BookEntry, b: BookEntry | undefined): boolean =>
  a.kind === 'heading'
    ? b?.kind === 'heading' && a.title === b.title
    : b?.kind === 'note' && a.id === b.id;
