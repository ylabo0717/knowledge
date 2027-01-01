import type { introduction as introductionSchema } from '@knowledge/contract';
import { COMMON_COMMENTED_NOTES_MAX, COMMON_TAGS_MAX, PICKED_NOTES_MAX } from '@knowledge/contract';
import {
  commonGround,
  type Introduction,
  isAdmin,
  listCommentMentionCandidates,
  listMentionCandidates,
  listPickedNotes,
  matchPeople,
  pickNotes,
  recentReaders,
  siteSettings,
} from '@knowledge/core';
import type { z } from 'zod';
import { requireScope, requireSession, signedIn } from './authenticate.js';
import { type AppDeps, os } from './context.js';
import { summaryOutputs } from './notes.js';

/** 中核の自己紹介を、応答の形にする */
export const toIntroductionOutput = ({
  interestsUpdatedAt,
  ...written
}: Introduction): z.input<typeof introductionSchema> => ({
  ...written,
  interestsUpdatedAt: interestsUpdatedAt?.toISOString() ?? null,
});

/** ユーザーの手続き。GET /users/{ユーザー名} の決まりは packages/contract にある */
export function usersRouter(deps: AppDeps) {
  return {
    list: os.users.list
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const { noteId, ...query } = input;
        const users =
          noteId === undefined
            ? await listMentionCandidates(deps, context.viewer, query)
            : await listCommentMentionCandidates(deps, context.viewer, noteId, query);
        if (users === null) throw errors.NOT_FOUND();
        return { users };
      }),
    names: os.users.names
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ input }) => ({ users: await deps.users.findByHandles(input.handles) })),
    match: os.users.match
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input }) => {
        return { matches: await matchPeople(deps, context.viewer, input.entries) };
      }),
    get: os.users.get
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const user = await deps.users.findByHandle(input.handle);
        if (user === null) throw errors.USER_NOT_FOUND();
        const { viewer } = context;
        const [pickedNotes, settings] = await Promise.all([
          listPickedNotes(deps, viewer, user),
          siteSettings(deps),
        ]);
        const toOutput = await summaryOutputs(deps, pickedNotes);
        const profile = {
          id: user.id,
          handle: user.handle,
          displayName: user.displayName,
          pickedNotes: pickedNotes.map(toOutput),
        };
        if (user.disabled) return { ...profile, disabled: true, email: null, introduction: null };
        const showEmail = viewer.userId === user.id || isAdmin(viewer) || settings.showProfileEmail;
        return {
          ...profile,
          disabled: false,
          email: showEmail ? user.email : null,
          introduction: toIntroductionOutput(user.introduction),
        };
      }),
    commonGround: os.users.commonGround
      .use(signedIn(deps))
      .use(requireScope)
      .handler(async ({ context, input, errors }) => {
        const [me, them] = await Promise.all([
          deps.users.findById(context.viewer.userId),
          deps.users.findByHandle(input.handle),
        ]);
        if (me === null) throw errors.UNAUTHORIZED();
        if (them === null) throw errors.USER_NOT_FOUND();
        return {
          items: await commonGround(deps, me, them, {
            maxTags: COMMON_TAGS_MAX,
            maxCommentedNotes: COMMON_COMMENTED_NOTES_MAX,
          }),
        };
      }),
  };
}

/** 前に公開したノートの読める人（GET /me/recent-readers） */
export function recentReadersRouter(deps: AppDeps) {
  return os.me.recentReaders
    .use(signedIn(deps))
    .use(requireSession)
    .handler(async ({ context }) => ({ groups: await recentReaders(deps, context.viewer) }));
}

/** 自分の「まず読んでほしいノート」を選び直す（PUT /me/picked-notes） */
export function pickNotesRouter(deps: AppDeps) {
  return os.me.pickNotes
    .use(signedIn(deps))
    .use(requireSession)
    .handler(async ({ context, input, errors }) => {
      const picked = await pickNotes(
        deps,
        context.viewer,
        input.noteIds,
        input.baseNoteIds,
        PICKED_NOTES_MAX,
      );
      if (picked === 'conflict') throw errors.CONFLICT();
      if (picked === null) throw errors.NOT_FOUND();
      const toOutput = await summaryOutputs(deps, picked);
      return { pickedNotes: picked.map(toOutput) };
    });
}
