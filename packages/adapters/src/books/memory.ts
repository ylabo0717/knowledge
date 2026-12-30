import {
  type Book,
  type BookContent,
  type BookCreationResult,
  type BookCursor,
  type BookListQuery,
  type BookRepository,
  type BookSelection,
  type BookUpdateResult,
  type KeyedBook,
  matchesSearch,
  type NewBook,
  noteIdsOf,
} from '@knowledge/core';
import type { MemoryNoteRepository } from '../notes/memory.js';
import type { MemoryUserRepository } from '../users/memory.js';

import type { MemoryBookRow } from './memory-row.js';

/** メモリーに持つ本。テストや手元の試行で使う */
export class MemoryBookRepository implements BookRepository {
  private get rows() {
    return this.users.bookRows;
  }

  constructor(
    private readonly users: MemoryUserRepository,
    private readonly notes?: MemoryNoteRepository,
  ) {}

  private unavailable(selection?: BookSelection) {
    if (!selection) return [];
    return [...selection.revisions].flatMap(([id, revision]) =>
      this.notes?.publishedNote(id, selection.viewerId)?.revision === revision ? [] : [id],
    );
  }

  async create({ at, ...book }: NewBook, selection?: BookSelection): Promise<BookCreationResult> {
    const existing = book.idempotency && this.keyed(book.ownerId, book.idempotency.key);
    if (existing) return { kind: 'exists', ...existing };
    const noteIds = this.unavailable(selection);
    if (noteIds.length) return { kind: 'notes_unavailable', noteIds };
    const row: MemoryBookRow = {
      ...book,
      outline: structuredClone(book.outline),
      version: 1,
      createdAt: at,
      updatedAt: at,
    };
    this.rows.set(row.id, row);
    return { kind: 'created', book: this.toBook(row) };
  }

  async findByIdempotencyKey(ownerId: string, key: string): Promise<KeyedBook | null> {
    return this.keyed(ownerId, key);
  }

  async findById(id: string): Promise<Book | null> {
    const row = this.rows.get(id);
    return row === undefined ? null : this.toBook(row);
  }

  async resumeChapters(viewerId: string, pairs: ReadonlyMap<string, string>) {
    const results = new Map<string, { id: string; title: string }>();
    for (const [noteId, id] of pairs) {
      const book = this.rows.get(id);
      if (
        book &&
        (book.visibility === 'public' || book.ownerId === viewerId) &&
        noteIdsOf(book.outline).includes(noteId)
      )
        results.set(noteId, { id, title: book.title });
    }
    return results;
  }

  async list({
    readableBy,
    author,
    note,
    terms = [],
    wholeIdentifiers,
    after,
    limit,
  }: BookListQuery) {
    const sorted = [...this.rows.values()]
      .map((row) => this.toBook(row))
      .filter((book) => book.visibility === 'public' || book.owner.id === readableBy)
      .filter((book) => author === undefined || book.owner.handle === author)
      .filter((book) => note === undefined || noteIdsOf(book.outline).includes(note))
      .filter(({ title, description }) =>
        matchesSearch(
          { title, body: description, tags: [], attachments: [] },
          { terms, target: 'any', wholeIdentifiers },
        ),
      )
      .filter((book) => after === undefined || newestFirst(after, book) < 0)
      .toSorted(newestFirst);
    const books = sorted.slice(0, limit);
    const last = books.at(-1);
    return {
      books,
      next: sorted.length > limit && last ? { updatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  async update(
    id: string,
    version: number,
    content: BookContent,
    at: Date,
    selection?: BookSelection,
  ): Promise<BookUpdateResult> {
    const row = this.rows.get(id);
    if (row === undefined) return { kind: 'gone' };
    if (row.version !== version) return { kind: 'stale', book: this.toBook(row) };
    const noteIds = this.unavailable(selection);
    if (noteIds.length) return { kind: 'notes_unavailable', noteIds };
    Object.assign(row, content, {
      outline: structuredClone(content.outline),
      version: version + 1,
      updatedAt: at,
    });
    return { kind: 'updated', book: this.toBook(row) };
  }

  async delete(id: string, ownerId: string, version: number): Promise<boolean> {
    const row = this.rows.get(id);
    return row?.ownerId === ownerId && row.version === version && this.rows.delete(id);
  }

  private keyed(ownerId: string, key: string): KeyedBook | null {
    for (const row of this.rows.values()) {
      if (row.ownerId === ownerId && row.idempotency?.key === key) {
        return { fingerprint: row.idempotency.fingerprint, book: this.toBook(row) };
      }
    }
    return null;
  }

  private toBook({ ownerId, idempotency: _, ...row }: MemoryBookRow): Book {
    const owner = this.users.owner(ownerId);
    if (owner === null) throw new Error(`本を作った人（${ownerId}）が users にいない`);
    return { ...row, outline: structuredClone(row.outline), owner };
  }
}

/** 一覧の並び（更新した日時の新しい順、同じなら ID の大きい順）で、a が b より前なら負、後ろなら正 */
const newestFirst = (a: BookCursor, b: BookCursor): number =>
  b.updatedAt.getTime() - a.updatedAt.getTime() || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
