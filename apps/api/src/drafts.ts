import {
  dateTimeInput,
  type draftItem,
  MENTION_REF,
  type ownNote,
  TEMPLATE_TAG,
} from '@knowledge/contract';
import {
  countNoteViews,
  countOwnNotes,
  type DraftCursor,
  type DraftListItem,
  listDrafts,
  listOpenTasks,
  listOwnNotes,
  type OwnNoteItem,
  type TextSearch,
  termPattern,
} from '@knowledge/core';
import { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { cursorCodec } from './cursor.js';
import { decodeCursor, encodeCursor } from './notes.js';
import { textSearchOf } from './search-terms.js';

function toDraftItemOutput({
  draft,
  provisionalTitle,
  excerpt,
}: DraftListItem): z.input<typeof draftItem> {
  return {
    id: draft.id,
    number: draft.number,
    title: draft.title,
    provisionalTitle,
    excerpt,
    publishedRevision: draft.publishedRevision,
    aiGenerated: draft.aiGenerated,
    lastEditedByType: draft.lastEditedByType,
    updatedAt: draft.updatedAt.toISOString(),
  };
}

/** 下書きを探した語に一致したところに、題と抜粋で印を付ける正規表現。照合と同じ決まりで作る */
const highlightsOf = ({ terms = [], wholeIdentifiers = false }: TextSearch): string[] =>
  terms.map((term) => termPattern(term, wholeIdentifiers));

/** 自分の下書きの一覧（GET /me/drafts） */
export function draftsRouter(deps: AppDeps) {
  return os.me.drafts
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const search = textSearchOf(input);
      const page = await listDrafts(deps, context.viewer, {
        ...search,
        state: input.state === 'unpublished' ? 'unpublished' : 'drafts',
        after: input.cursor === undefined ? undefined : decodeCursor(input.cursor),
        limit: input.limit,
      });
      return {
        drafts: page.items.map(toDraftItemOutput),
        nextCursor: page.next && encodeCursor(page.next),
        highlights: highlightsOf(search),
      };
    });
}

function toOwnNoteOutput(
  { draft, owner, provisionalTitle, opening, excerpt }: OwnNoteItem,
  { readers, views }: { readers: number | null; views: number | null },
): z.input<typeof ownNote> {
  return {
    id: draft.id,
    number: draft.number,
    version: draft.version,
    title: draft.title,
    tags: draft.tags,
    emoji: draft.emoji,
    aiGenerated: draft.aiGenerated,
    visibility: draft.visibility,
    provisionalTitle,
    opening,
    excerpt,
    publishedRevision: draft.publishedRevision,
    inherited: draft.inherited,
    hasUnpublishedChanges: draft.hasUnpublishedChanges,
    hasUnpublishedAgentEdits: draft.hasUnpublishedAgentEdits,
    pinned: draft.pinned,
    status: draft.status,
    owner,
    dailyDate: draft.dailyDate,
    coEditors: owner === null && draft.coEditors.length > 0 ? draft.coEditors : undefined,
    readers,
    views,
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
        const search = textSearchOf(input);
        const page = await listOwnNotes(deps, context.viewer, {
          state: input.state,
          tag: input.tag,
          title: input.title,
          dailyDate: input.dailyDate,
          ...search,
          after: input.cursor === undefined ? undefined : decodeOwnNotesCursor(input.cursor),
          limit: input.limit,
        });
        const views = await countNoteViews(
          deps,
          page.items.flatMap(({ draft, owner }) => (owner === null ? [draft.id] : [])),
        );
        return {
          notes: page.items.map((item) =>
            // 読まれた数は持ち主だけに見せる。上で数えたのは、自分が持ち主のノートだけ
            toOwnNoteOutput(item, views.get(item.draft.id) ?? { readers: null, views: null }),
          ),
          nextCursor: page.next && encodeOwnNotesCursor(page.next),
          highlights: highlightsOf(search),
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

/**
 * タスクの文で呼んでいる人のユーザー名（小文字）。変換せずに読むので、_@sato_ のような強調の印は除いて読む。
 * 名前の終わりの _ は、名前か印か分からないので、付けたものと除いたものの両方を返す
 */
function handlesIn(text: string): string[] {
  const plain = text.replace(/(?<![A-Za-z0-9_])_+(?=@)/g, ' ');
  return [...plain.matchAll(MENTION_REF)].flatMap(([, name = '']) => {
    const handle = name.toLowerCase();
    return [handle, handle.replace(/(?<!_)_+$/, '')];
  });
}

/** 自分に関わる未完了タスク（GET /me/tasks） */
export function openTasksRouter(deps: AppDeps) {
  return os.me.tasks
    .use(signedIn(deps))
    .use(requireScope)
    .handler(async ({ context, input }) => {
      const page = await listOpenTasks(deps, context.viewer, {
        exceptTag: TEMPLATE_TAG,
        tag: input.tag,
        assignee: input.assignee,
        handlesIn,
        after: input.cursor === undefined ? undefined : decodeCursor(input.cursor),
        limit: input.limit,
      });
      return {
        notes: page.items.map(({ note, provisionalTitle, tasks, moreTasks }) => ({
          id: note.id,
          title: note.title,
          owner: note.owner.id === context.viewer.userId ? null : note.owner,
          published: note.published,
          updatedAt: note.updatedAt.toISOString(),
          provisionalTitle,
          version: note.version,
          tasks: tasks?.map(({ text }) => text) ?? null,
          taskDetails: tasks,
          moreTasks,
          taskLines: tasks?.map(({ line }) => line) ?? null,
        })),
        nextCursor: page.next && encodeCursor(page.next),
      };
    });
}
