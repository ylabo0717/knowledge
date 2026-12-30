import type {
  Book,
  BookContent,
  BookCreationResult,
  BookEntry,
  BookListQuery,
  BookRepository,
  BookSelection,
  BookUpdateResult,
  KeyedBook,
  NewBook,
  TransferPreview,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, asc, desc, eq, inArray, or, type SQL, sql } from 'drizzle-orm';
import { isUuid } from '../ids/uuidv7.js';
import { listedFor } from '../notes/listed-for.js';
import { selectedBooks } from '../notes/transfer.js';
import { containsTerm } from '../search/contains-term.js';
import { type OwnerRow, ownerColumns, toOwner } from '../users/owner.js';
import { canTransferOutline } from './transfer.js';

const { bookHeadings, bookNotes, books, users } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 本を読む列。並びも同じ文で読むので、更新の途中の本と並びが混ざらない */
const columns = {
  id: books.id,
  owner: ownerColumns,
  title: books.title,
  emoji: books.emoji,
  description: books.description,
  visibility: books.visibility,
  outline: sql<BookEntry[]>`(
    select coalesce(json_agg(entry order by position), '[]') from (
      select ${bookNotes.position}, json_build_object('kind', 'note', 'id', ${bookNotes.noteId}) as entry
      from ${bookNotes} where ${bookNotes.bookId} = ${books.id}
      union all
      select ${bookHeadings.position}, json_build_object('kind', 'heading', 'title', ${bookHeadings.title})
      from ${bookHeadings} where ${bookHeadings.bookId} = ${books.id}
    ) entries
  )`,
  version: books.version,
  createdAt: books.createdAt,
  updatedAt: books.updatedAt,
};

type BookRow = Omit<Book, 'owner'> & { owner: OwnerRow };

const toBook = ({ owner, ...book }: BookRow): Book => ({ ...book, owner: toOwner(owner) });

async function findOne(db: Db | Tx, where: SQL | undefined): Promise<Book | null> {
  const [row] = await db
    .select(columns)
    .from(books)
    .innerJoin(users, eq(users.id, books.ownerId))
    .where(where);
  return row === undefined ? null : toBook(row);
}

/** 書いたばかりの本を、同じトランザクションで読む */
async function written(tx: Tx, id: string): Promise<Book> {
  const book = await findOne(tx, eq(books.id, id));
  if (book === null) throw new Error(`書いた本 ${id} を読めませんでした`);
  return book;
}

/** 並びを書く。位置は、ノートと見出しを合わせた通し番号 */
async function insertOutline(tx: Tx, bookId: string, outline: BookEntry[]): Promise<void> {
  const notes = outline.flatMap((entry, position) =>
    entry.kind === 'note' ? { bookId, noteId: entry.id, position } : [],
  );
  const headings = outline.flatMap((entry, position) =>
    entry.kind === 'heading' ? { bookId, title: entry.title, position } : [],
  );
  if (notes.length > 0) await tx.insert(bookNotes).values(notes);
  if (headings.length > 0) await tx.insert(bookHeadings).values(headings);
}

async function findKeyed(db: Db | Tx, ownerId: string, key: string): Promise<KeyedBook | null> {
  const [row] = await db
    .select({ ...columns, fingerprint: books.idempotencyFingerprint })
    .from(books)
    .innerJoin(users, eq(users.id, books.ownerId))
    .where(and(eq(books.ownerId, ownerId), eq(books.idempotencyKey, key)));
  if (row === undefined) return null;
  const { fingerprint, ...book } = row;
  if (fingerprint === null) throw new Error(`本 ${book.id} の Idempotency-Key に指紋がない`);
  return { fingerprint, book: toBook(book) };
}

class UnavailableNotes extends Error {
  constructor(readonly noteIds: string[]) {
    super('選んだ版を利用できません');
  }
}

/**
 * 行のロックは引き継ぎ（transferNotes）と同じくノートから本の順に取る。
 * 同じ鍵の本や更新の競合を先に判定し、書き込んだ場合だけ章を照合して、選んだ版が使えなければ本ごと戻す。
 */
async function save<T extends BookCreationResult | BookUpdateResult>(
  db: Db,
  selection: BookSelection | undefined,
  write: (tx: Tx) => Promise<T>,
): Promise<T | { kind: 'notes_unavailable'; noteIds: string[] }> {
  try {
    return await db.transaction(async (tx) => {
      if (!selection?.revisions.size) return write(tx);
      const { notes, noteRevisions } = schema;
      const ids = [...selection.revisions.keys()];
      await tx
        .select({ id: notes.id })
        .from(notes)
        .where(inArray(notes.id, ids))
        .orderBy(asc(notes.id))
        .for('share');
      const result = await write(tx);
      if (result.kind !== 'created' && result.kind !== 'updated') return result;
      // ロックを待つ間に確定した改訂は、新しい読み取りで捉える。
      const current = await tx
        .select({ id: notes.id, revision: noteRevisions.number })
        .from(notes)
        .innerJoin(noteRevisions, eq(notes.publishedRevisionId, noteRevisions.id))
        .where(and(inArray(notes.id, ids), listedFor(selection.viewerId)));
      const versions = new Map(current.map((row) => [row.id, row.revision]));
      const unavailable = ids.filter((id) => versions.get(id) !== selection.revisions.get(id));
      if (unavailable.length) throw new UnavailableNotes(unavailable);
      return result;
    });
  } catch (error) {
    if (error instanceof UnavailableNotes)
      return { kind: 'notes_unavailable', noteIds: error.noteIds };
    throw error;
  }
}

/** 本。本のモジュールが持つテーブル（books・book_notes・book_headings）だけを書く */
export class PostgresBookRepository implements BookRepository {
  constructor(private readonly db: Db) {}

  async create(
    { outline, at, idempotency, ...book }: NewBook,
    selection?: BookSelection,
  ): Promise<BookCreationResult> {
    return save(this.db, selection, async (tx): Promise<BookCreationResult> => {
      // 同じ人の同じ key の行があれば入れない。書いている途中のトランザクションがあれば、終わるのを待ってから決める
      const inserted = await tx
        .insert(books)
        .values({
          ...book,
          idempotencyKey: idempotency?.key ?? null,
          idempotencyFingerprint: idempotency?.fingerprint ?? null,
          createdAt: at,
          updatedAt: at,
        })
        .onConflictDoNothing({ target: [books.ownerId, books.idempotencyKey] })
        .returning({ id: books.id });
      if (inserted.length === 0) {
        const existing = idempotency && (await findKeyed(tx, book.ownerId, idempotency.key));
        if (!existing) throw new Error('同じ Idempotency-Key の本を読めませんでした');
        return { kind: 'exists', ...existing };
      }
      await insertOutline(tx, book.id, outline);
      return { kind: 'created', book: await written(tx, book.id) };
    });
  }

  async findByIdempotencyKey(ownerId: string, key: string): Promise<KeyedBook | null> {
    return findKeyed(this.db, ownerId, key);
  }

  async findById(id: string): Promise<Book | null> {
    return isUuid(id) ? findOne(this.db, eq(books.id, id)) : null;
  }

  async resumeChapters(viewerId: string, pairs: ReadonlyMap<string, string>) {
    if (!pairs.size) return new Map<string, { id: string; title: string }>();
    const matches = Array.from(pairs, ([noteId, id]) =>
      and(eq(bookNotes.noteId, noteId), eq(bookNotes.bookId, id)),
    );
    const rows = await this.db
      .select({ noteId: bookNotes.noteId, id: books.id, title: books.title })
      .from(bookNotes)
      .innerJoin(books, eq(books.id, bookNotes.bookId))
      .where(and(or(...matches), or(eq(books.visibility, 'public'), eq(books.ownerId, viewerId))));
    return new Map(rows.map(({ noteId, id, title }) => [noteId, { id, title }]));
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
    // 続きがあるかを知るために 1 件多く読む
    const rows = await this.db
      .select(columns)
      .from(books)
      .innerJoin(users, eq(users.id, books.ownerId))
      .where(
        and(
          or(eq(books.visibility, 'public'), eq(books.ownerId, readableBy)),
          author === undefined ? undefined : eq(users.handle, author),
          note === undefined
            ? undefined
            : inArray(
                books.id,
                this.db
                  .select({ id: bookNotes.bookId })
                  .from(bookNotes)
                  .where(eq(bookNotes.noteId, note)),
              ),
          // 本はノートに比べて少なく、題と紹介文も短いので、索引を作らずに読む
          ...terms.map((term) =>
            containsTerm([books.title, books.description], term, wholeIdentifiers),
          ),
          after === undefined
            ? undefined
            : sql`(${books.updatedAt}, ${books.id}) < (${after.updatedAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
        ),
      )
      .orderBy(desc(books.updatedAt), desc(books.id))
      .limit(limit + 1);
    const page = rows.slice(0, limit).map(toBook);
    const last = page.at(-1);
    return {
      books: page,
      next: rows.length > limit && last ? { updatedAt: last.updatedAt, id: last.id } : null,
    };
  }

  async update(
    id: string,
    version: number,
    { outline, ...content }: BookContent,
    at: Date,
    selection?: BookSelection,
  ): Promise<BookUpdateResult> {
    return save(this.db, selection, async (tx): Promise<BookUpdateResult> => {
      const updated = await tx
        .update(books)
        .set({ ...content, version: version + 1, updatedAt: at })
        .where(and(eq(books.id, id), eq(books.version, version)))
        .returning({ id: books.id });
      if (updated.length === 0) {
        const current = await findOne(tx, eq(books.id, id));
        return current === null ? { kind: 'gone' } : { kind: 'stale', book: current };
      }
      await tx.delete(bookNotes).where(eq(bookNotes.bookId, id));
      await tx.delete(bookHeadings).where(eq(bookHeadings.bookId, id));
      await insertOutline(tx, id, outline);
      return { kind: 'updated', book: await written(tx, id) };
    });
  }

  async delete(id: string, ownerId: string, version: number): Promise<boolean> {
    const deleted = await this.db
      .delete(books)
      .where(and(eq(books.id, id), eq(books.ownerId, ownerId), eq(books.version, version)))
      .returning({ id: books.id });
    return deleted.length === 1;
  }
}

/** ノートと同じトランザクションで公開中の本を移す。件数や目次に問題があれば何も書かず理由を返す */
export async function transferPublicBooks(
  tx: Tx,
  fromId: string,
  toId: string,
  expected: TransferPreview,
  readable: SQL,
) {
  const rows = await tx
    .select({ id: books.id })
    .from(books)
    .where(and(eq(books.ownerId, fromId), eq(books.visibility, 'public')))
    .orderBy(asc(books.id))
    .for('no key update');
  const chosen = selectedBooks(rows, expected);
  if (!chosen || chosen.length !== expected.books) return 'transfer_changed' as const;
  const ids = chosen.map((row) => row.id);
  if (ids.length) {
    // 本をロックしてから目次を読み、直前の変更も検査する
    const outlines = await tx
      .select({ outline: columns.outline })
      .from(books)
      .where(sql`${books.id}=any(${sql.param(ids)}::uuid[])`);
    const chapters = outlines.flatMap(({ outline }) =>
      outline.flatMap((entry) => (entry.kind === 'note' ? [entry.id] : [])),
    );
    // ほかの人が書いた章も、読者の変更が済んだ後に権限を読み、持ち主の変更まで保つ
    const inBooks = sql`${schema.notes.id}=any(${sql.param(chapters)}::uuid[])`;
    await tx
      .select({ id: schema.notes.id })
      .from(schema.notes)
      .where(inBooks)
      .orderBy(asc(schema.notes.id))
      .for('share');
    const allowed = await tx
      .select({ id: schema.notes.id })
      .from(schema.notes)
      .where(and(inBooks, readable));
    const visible = new Set(allowed.map((row) => row.id));
    if (!outlines.every(({ outline }) => canTransferOutline(outline, (id) => visible.has(id))))
      return 'book_access_denied' as const;
    await tx
      .update(books)
      .set({
        ownerId: toId,
        version: sql`${books.version}+1`,
        idempotencyKey: null,
        idempotencyFingerprint: null,
      })
      .where(sql`${books.id}=any(${sql.param(ids)}::uuid[])`);
  }
  return ids;
}
