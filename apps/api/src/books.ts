import type { book, bookSummary } from '@knowledge/contract';
import {
  createBook,
  deleteBook,
  getBook,
  getBookReads,
  type ListedBook,
  listBooks,
  noteIdsOf,
  type OpenedBook,
  updateBook,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireScope, requireSession, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { idempotencyOf } from './idempotency.js';
import { decodeCursor, encodeCursor, summaryOutputs } from './notes.js';
import { textSearchOf } from './search-terms.js';

function toSummaryOutput({ book: b, noteCount }: ListedBook): z.input<typeof bookSummary> {
  return {
    id: b.id,
    version: b.version,
    title: b.title,
    emoji: b.emoji,
    description: b.description,
    author: b.owner,
    visibility: b.visibility,
    noteCount,
    createdAt: b.createdAt.toISOString(),
    updatedAt: b.updatedAt.toISOString(),
  };
}

async function toBookOutput(
  deps: Pick<AppDeps, 'likes' | 'comments'>,
  { book: b, notes, headings, outline }: OpenedBook,
): Promise<z.input<typeof book>> {
  const toNote = await summaryOutputs(deps, notes);
  return {
    ...toSummaryOutput({ book: b, noteCount: notes.length }),
    notes: notes.map(toNote),
    headings,
    noteIds: outline && noteIdsOf(outline),
    outline,
  };
}

/** 本の手続き */
export function booksRouter(deps: AppDeps) {
  return {
    list: os.books.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input }) => {
        const page = await listBooks(deps, context.viewer, {
          author: input.author,
          note: input.note,
          ...textSearchOf(input),
          after: input.cursor === undefined ? undefined : decodeCursor(input.cursor),
          limit: input.limit,
        });
        return {
          books: page.books.map(toSummaryOutput),
          nextCursor: page.next && encodeCursor(page.next),
        };
      }),
    get: os.books.get
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const opened = await getBook(deps, context.viewer, input.id);
        if (opened === null) throw errors.BOOK_NOT_FOUND();
        return toBookOutput(deps, opened);
      }),
    reads: os.books.reads
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const noteIds = await getBookReads(deps, context.viewer, input.id);
        if (noteIds === null) throw errors.BOOK_NOT_FOUND();
        return { noteIds };
      }),
    create: os.books.create
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const { title, emoji, description, visibility, noteIds = [], outline } = input.body;
        const result = await createBook(
          deps,
          context.viewer,
          {
            title,
            emoji,
            description,
            visibility,
            outline: outline ?? noteIds.map((id) => ({ kind: 'note', id })),
          },
          idempotencyOf(input.headers['idempotency-key'], [
            title,
            emoji,
            description,
            visibility,
            outline ?? noteIds,
          ]),
        );
        switch (result.kind) {
          case 'created':
            return toBookOutput(deps, result.opened);
          case 'notes_unavailable':
            throw errors.BOOK_NOTES_UNAVAILABLE({ data: { noteIds: result.noteIds } });
          case 'key_reused':
            throw errors.IDEMPOTENCY_KEY_REUSED();
          case 'changed':
            throw errors.CONFLICT({
              data: { current: await toBookOutput(deps, result.current) },
            });
        }
      }),
    update: os.books.update
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const expectedVersion = input.headers['if-match'];
        if (expectedVersion === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await updateBook(
          deps,
          context.viewer,
          input.params.id,
          expectedVersion,
          input.body,
        );
        switch (result.kind) {
          case 'updated':
            return toBookOutput(deps, result.opened);
          case 'not_found':
            throw errors.BOOK_NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
          case 'notes_unavailable':
            throw errors.BOOK_NOTES_UNAVAILABLE({ data: { noteIds: result.noteIds } });
          case 'conflict':
            throw errors.CONFLICT({
              data: { current: await toBookOutput(deps, result.current) },
            });
        }
      }),
    delete: os.books.delete
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const version = input.headers['if-match'];
        if (version === undefined) throw errors.PRECONDITION_REQUIRED();
        const result = await deleteBook(deps, context.viewer, input.params.id, version);
        switch (result.kind) {
          case 'conflict':
            throw errors.CONFLICT();
          case 'deleted':
            return;
          case 'not_found':
            throw errors.BOOK_NOT_FOUND();
          case 'forbidden':
            throw errors.FORBIDDEN();
        }
      }),
  };
}
