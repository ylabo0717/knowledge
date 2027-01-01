import type { Book, NoteSummary } from './api';
import { paramText, setTextSearch, type TextSearch, textSearchParams } from './text-search';

/** 絵文字を選んでいない本に出す絵文字 */
export const DEFAULT_BOOK_EMOJI = '📘';

/** 本の一覧の画面（/books）の条件と続きの位置 */
export interface BooksQuery extends TextSearch {
  cursor?: string | undefined;
}

/** URL の条件を読む */
export const booksQuery = (params: Record<string, string | string[] | undefined>): BooksQuery => ({
  ...textSearchParams(params),
  cursor: paramText(params.cursor),
});

/** 本の一覧のパス */
export function booksPath({ cursor, ...search }: BooksQuery = {}): string {
  const params = new URLSearchParams();
  setTextSearch(params, search);
  if (cursor) params.set('cursor', cursor);
  return params.size === 0 ? '/books' : `/books?${params}`;
}

/** 本のページのパス */
export const bookPath = (id: string): string => `/books/${encodeURIComponent(id)}`;

/** 本を作る画面のパス。このノート（noteId）を初めから並べておく */
export const newBookPath = (noteId: string): string =>
  `/books/new?${new URLSearchParams({ note: noteId })}`;

/** 本から開いたノートのパス。読む画面に本の目次と前後のノートを出す */
export const bookNotePath = (bookId: string, noteId: string): string =>
  `/notes/${encodeURIComponent(noteId)}?${new URLSearchParams({ book: bookId })}`;

export function sameBookOrder(before: Pick<NoteSummary, 'id'>[], after: Pick<NoteSummary, 'id'>[]) {
  const ids = after.map((note) => note.id);
  return before.length === ids.length && before.every((note, i) => note.id === ids[i]);
}

/**
 * 本を「続きから」開くノート。読む順でまだ読んでいない最初のもので、飛ばして読んだ本でも、抜けた所に戻れる。
 * 1 件も読んでいない、すべて読んだ、最初のノートが抜けている、のどれかなら「最初から」と行き先が同じなので null
 */
export function resumeNoteId(
  notes: readonly Pick<NoteSummary, 'id'>[],
  readNoteIds: ReadonlySet<string>,
): string | null {
  const index = notes.findIndex((note) => !readNoteIds.has(note.id));
  return index > 0 ? (notes[index]?.id ?? null) : null;
}

/** 読む画面に出す、開いている本。index は、いま読んでいるノートの notes での位置 */
export interface OpenBook extends Pick<Book, 'id' | 'title' | 'emoji' | 'headings'> {
  notes: Pick<NoteSummary, 'id' | 'number' | 'title' | 'status'>[];
  index: number;
}

/** 本をノート（noteId）から開いたときの形にする。画面へ余分な項目を渡さない。ノートが本になければ null */
export function openBook(
  { id, title, emoji, notes, headings }: Book,
  noteId: string,
): OpenBook | null {
  const index = notes.findIndex((note) => note.id === noteId);
  if (index === -1) return null;
  return {
    id,
    title,
    emoji,
    notes: notes.map((note) => ({
      id: note.id,
      number: note.number,
      title: note.title,
      status: note.status,
    })),
    headings,
    index,
  };
}

/** 本の目次の 1 節。最初の見出しより前のノートは、heading が null の節にする。first は、節の最初のノートの本の中での番号 */
export interface BookSection<T> {
  heading: string | null;
  first: number;
  notes: T[];
}

/** 本の目次を、見出しで節に分ける。見出しのない本は 1 節 */
export function bookSections<T extends { id: string }>({
  notes,
  headings,
}: Pick<Book, 'headings'> & { notes: readonly T[] }): BookSection<T>[] {
  const above = new Map(headings.map(({ title, noteId }) => [noteId, title]));
  const sections: BookSection<T>[] = [];
  for (const [index, note] of notes.entries()) {
    const heading = above.get(note.id) ?? null;
    const section = sections.at(-1);
    if (section === undefined || heading !== null) {
      sections.push({ heading, first: index + 1, notes: [note] });
    } else {
      section.notes.push(note);
    }
  }
  return sections;
}

/** 本の編集画面で並べるノート */
export type BookRowNote = Pick<
  NoteSummary,
  'id' | 'number' | 'title' | 'author' | 'visibility' | 'status' | 'updatedAt'
> & { revision?: number };

/** 本の編集画面で並べる 1 件。note が null なら、入れたあとに読めなくなったノート。見出しの id は、行を見分けるための画面だけの鍵 */
export type BookRow =
  | { kind: 'note'; id: string; note: BookRowNote | null }
  | { kind: 'heading'; id: string; title: string };

/** 本に入れたノートと見出しを、いま読めないノートも含めて読む順に並べる。outline は作った人にだけ届く */
export function bookRows({ notes, outline }: Pick<Book, 'notes' | 'outline'>): BookRow[] {
  const readable = new Map(notes.map((note) => [note.id, note]));
  return (outline ?? []).map((entry, index) =>
    entry.kind === 'heading'
      ? { ...entry, id: `heading-${index}` }
      : { ...entry, note: readable.get(entry.id) ?? null },
  );
}

/** from 番目を抜き、抜いたあとの並びの to 番目に入れる */
export function moved<T>(items: readonly T[], from: number, to: number): T[] {
  const rest = items.toSpliced(from, 1);
  return rest.toSpliced(to, 0, ...items.slice(from, from + 1));
}
