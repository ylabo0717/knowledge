import {
  dateTimeInput,
  type draftItem,
  type ownNote,
  searchTerms,
  TEMPLATE_TAG,
  type TextMatch,
} from '@knowledge/contract';
import {
  countNoteReaders,
  countOwnNotes,
  type DraftCursor,
  type DraftListItem,
  listDrafts,
  listOpenTasks,
  listOwnNotes,
  type OwnNoteItem,
  termPattern,
} from '@knowledge/core';
import { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { cursorCodec } from './cursor.js';
import { decodeCursor, encodeCursor } from './notes.js';

function toDraftItemOutput({
  draft,
  provisionalTitle,
  excerpt,
}: DraftListItem): z.input<typeof draftItem> {
  return {
    id: draft.id,
    title: draft.title,
    provisionalTitle,
    excerpt,
    publishedRevision: draft.publishedRevision,
    aiGenerated: draft.aiGenerated,
    lastEditedByType: draft.lastEditedByType,
    updatedAt: draft.updatedAt.toISOString(),
  };
}

/** q と match で下書きを探す語と、抜粋の一致したところに印を付ける正規表現。q がなければ探さない */
function draftSearchOf({ q, match }: { q?: string | undefined; match: TextMatch }) {
  const terms = q === undefined ? undefined : searchTerms(q, match);
  return { terms, highlights: (terms ?? []).map((term) => termPattern(term, false)) };
}

/** 自分の下書きの一覧（GET /me/drafts） */
export function draftsRouter(deps: AppDeps) {
  return os.me.drafts
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const { terms, highlights } = draftSearchOf(input);
      const page = await listDrafts(deps, context.viewer, {
        terms,
        state: input.state === 'unpublished' ? 'unpublished' : 'drafts',
        after: input.cursor === undefined ? undefined : decodeCursor(input.cursor),
        limit: input.limit,
      });
      return {
        drafts: page.items.map(toDraftItemOutput),
        nextCursor: page.next && encodeCursor(page.next),
        highlights,
      };
    });
}

function toOwnNoteOutput(
  { draft, owner, provisionalTitle, opening, excerpt }: OwnNoteItem,
  readers: number | null,
): z.input<typeof ownNote> {
  return {
    id: draft.id,
    title: draft.title,
    tags: draft.tags,
    emoji: draft.emoji,
    aiGenerated: draft.aiGenerated,
    visibility: draft.visibility,
    provisionalTitle,
    opening,
    excerpt,
    publishedRevision: draft.publishedRevision,
    hasUnpublishedChanges: draft.hasUnpublishedChanges,
    pinned: draft.pinned,
    status: draft.status,
    owner,
    readers,
    lastEditedByType: draft.lastEditedByType,
    updatedAt: draft.updatedAt.toISOString(),
  };
}

/** 自分のノートの一覧の nextCursor の中身。留めたものを先に並べるので、留めた組の中かも持つ */
const ownNotesCursor = cursorCodec(
  z.object({ pinned: z.boolean(), updatedAt: dateTimeInput, id: z.guid() }),
);

function encodeOwnNotesCursor({ pinned = false, updatedAt, id }: DraftCursor): string {
  return ownNotesCursor.encode({ pinned, updatedAt: updatedAt.toISOString(), id });
}

function decodeOwnNotesCursor(cursor: string): DraftCursor {
  const { pinned, updatedAt, id } = ownNotesCursor.decode(cursor);
  return { pinned, updatedAt: new Date(updatedAt), id };
}

/** 自分のノートの一覧と数（GET /me/notes、GET /me/notes/counts） */
export function ownNotesRouter(deps: AppDeps) {
  return {
    list: os.me.notes.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input }) => {
        const { terms, highlights } = draftSearchOf(input);
        const page = await listOwnNotes(deps, context.viewer, {
          state: input.state,
          tag: input.tag,
          title: input.title,
          terms,
          after: input.cursor === undefined ? undefined : decodeOwnNotesCursor(input.cursor),
          limit: input.limit,
        });
        const readers = await countNoteReaders(
          deps,
          page.items.flatMap(({ draft, owner }) => (owner === null ? [draft.id] : [])),
        );
        return {
          notes: page.items.map((item) =>
            // 読んだ人の数は持ち主だけに見せる
            toOwnNoteOutput(item, item.owner === null ? (readers.get(item.draft.id) ?? 0) : null),
          ),
          nextCursor: page.next && encodeOwnNotesCursor(page.next),
          highlights,
        };
      }),

    counts: os.me.notes.counts
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context }) => {
        return countOwnNotes(deps, context.viewer);
      }),
  };
}

/** 自分の未完了タスク（GET /me/tasks） */
export function openTasksRouter(deps: AppDeps) {
  return os.me.tasks
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const page = await listOpenTasks(deps, context.viewer, {
        exceptTag: TEMPLATE_TAG,
        after: input.cursor === undefined ? undefined : decodeCursor(input.cursor),
        limit: input.limit,
      });
      return {
        notes: page.items.map(({ draft, provisionalTitle, tasks }) => ({
          id: draft.id,
          title: draft.title,
          updatedAt: draft.updatedAt.toISOString(),
          provisionalTitle,
          tasks,
        })),
        nextCursor: page.next && encodeCursor(page.next),
      };
    });
}
