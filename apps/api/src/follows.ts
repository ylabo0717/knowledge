import type { followedNote, myFollows } from '@knowledge/contract';
import {
  type FollowedNote,
  followAuthor,
  followTag,
  listFollowedNotes,
  listFollows,
  type MyFollows,
  muteAuthor,
  muteTag,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireScope, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { decodeCursor, encodeCursor, summaryOutputs, type ToSummaryOutput } from './notes.js';

function toFollowsOutput(follows: MyFollows): z.input<typeof myFollows> {
  const { tags, mutedTags, authors, mutedAuthors, mutedNotes } = follows;
  return {
    tags: tags.map(({ name, at }) => ({ name, followedAt: at.toISOString() })),
    mutedTags: mutedTags.map(({ name, at }) => ({ name, mutedAt: at.toISOString() })),
    authors: authors.map(({ author, at }) => ({ ...author, followedAt: at.toISOString() })),
    mutedAuthors: mutedAuthors.map(({ author, at }) => ({ ...author, mutedAt: at.toISOString() })),
    mutedNotes: mutedNotes.map(({ note, at }) => ({
      id: note.id,
      title: note.title,
      author: note.owner,
      mutedAt: at.toISOString(),
    })),
  };
}

function toFollowedNoteOutput(
  { note, reasons }: FollowedNote,
  toSummary: ToSummaryOutput,
): z.input<typeof followedNote> {
  return { note: toSummary(note), publishedRevision: note.revision, reasons };
}

/** タグのフォローとミュート（PUT / DELETE /tags/{tag}/follow・/tags/{tag}/mute） */
export function tagFollowRouter(deps: AppDeps) {
  return {
    follow: os.tags.follow
      .use(signedIn(deps))
      .use(requireScope)
      .handler(({ context, input }) => followTag(deps, context.viewer, input.tag, true)),
    unfollow: os.tags.unfollow
      .use(signedIn(deps))
      .use(requireScope)
      .handler(({ context, input }) => followTag(deps, context.viewer, input.tag, false)),
    mute: os.tags.mute
      .use(signedIn(deps))
      .use(requireScope)
      .handler(({ context, input }) => muteTag(deps, context.viewer, input.tag, true)),
    unmute: os.tags.unmute
      .use(signedIn(deps))
      .use(requireScope)
      .handler(({ context, input }) => muteTag(deps, context.viewer, input.tag, false)),
  };
}

/** 人のフォローとミュート（PUT / DELETE /users/{handle}/follow・/users/{handle}/mute） */
export function userFollowRouter(deps: AppDeps) {
  return {
    follow: os.users.follow
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await followAuthor(deps, context.viewer, input.handle, true);
        if (result === 'not_found') throw errors.USER_NOT_FOUND();
        if (result === 'not_allowed') throw errors.CANNOT_FOLLOW();
        return result;
      }),
    unfollow: os.users.unfollow
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await followAuthor(deps, context.viewer, input.handle, false);
        // やめるときは、いない人のほかに断る理由はない
        if (typeof result === 'string') throw errors.USER_NOT_FOUND();
        return result;
      }),
    mute: os.users.mute
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await muteAuthor(deps, context.viewer, input.handle, true);
        if (result === 'not_found') throw errors.USER_NOT_FOUND();
        if (result === 'not_allowed') throw errors.CANNOT_MUTE();
        return result;
      }),
    unmute: os.users.unmute
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const result = await muteAuthor(deps, context.viewer, input.handle, false);
        if (typeof result === 'string') throw errors.USER_NOT_FOUND();
        return result;
      }),
  };
}

/** 自分のフォローとミュート、フォロー中のノート（GET /me/follows・GET /me/follows/notes） */
export function myFollowsRouter(deps: AppDeps) {
  return {
    list: os.me.follows.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context }) => {
        const follows = await listFollows(deps, context.viewer);
        return toFollowsOutput(follows);
      }),
    notes: os.me.follows.notes
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input }) => {
        const page = await listFollowedNotes(deps, context.viewer, {
          after: input.cursor === undefined ? undefined : decodeCursor(input.cursor),
          limit: input.limit,
          excludeAiGenerated: input.aiGenerated === 'hide',
        });
        const toSummary = await summaryOutputs(
          deps,
          page.items.map((item) => item.note),
        );
        return {
          items: page.items.map((item) => toFollowedNoteOutput(item, toSummary)),
          nextCursor: page.next && encodeCursor(page.next),
        };
      }),
  };
}
