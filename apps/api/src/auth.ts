import { AVATAR_MAX_BYTES, type me as meSchema } from '@knowledge/contract';
import {
  LOGIN_CODE_LIFETIME_MS,
  login,
  loginSettings,
  loginWithLink,
  MailNotConfiguredError,
  removeAvatar,
  requestLoginCode,
  type SiteSettings,
  setAvatar,
  siteSettings,
  type User,
  usesCodeLogin,
  usesMail,
  usesSso,
} from '@knowledge/core';
import type { z } from 'zod';
import {
  loginChallengeCookie,
  requireSession,
  secondsUntil,
  sessionCookie,
  signedIn,
} from './authenticate.js';
import { type AppDeps, os, type RequestContext } from './context.js';
import { toIntroductionOutput } from './users.js';

/** 中核のユーザーを、自分の情報の応答の形にする */
const toMeOutput = (user: User, settings: SiteSettings): z.input<typeof meSchema> => ({
  id: user.id,
  handle: user.handle,
  displayName: user.displayName,
  disabled: user.disabled,
  role: user.role,
  profileConfirmed: user.profileConfirmed,
  siteGuideSeen: user.siteGuideSeen,
  editorMode: user.editorMode,
  locale: user.locale,
  defaultEditorMode: settings.defaultEditorMode,
  timeZone: settings.timeZone,
  fileMaxMib: settings.fileMaxMib,
  notificationMails: user.notificationMails,
  introduction: toIntroductionOutput(user.introduction),
});

/**
 * ログインできたあとの応答。セッションの Cookie を渡し、本人を返す。
 * ログイン中に入り直したとき（重要な操作の前の本人確認）は、Cookie が入れ替わって前のセッションをログアウトで消せなくなるので、ここで消す
 */
async function startedSession(
  deps: AppDeps,
  context: RequestContext,
  { secret, expiresAt, user }: { secret: string; expiresAt: Date; user: User },
) {
  if (context.session !== undefined) await deps.sessions.deleteBySecret(context.session);
  context.resHeaders?.append(
    'set-cookie',
    sessionCookie(secret, secondsUntil(deps.clock, expiresAt)),
  );
  return toMeOutput(user, await siteSettings(deps));
}

/** 画面のログイン・ログアウト */
export function authRouter(deps: AppDeps) {
  return {
    methods: os.auth.methods.handler(async () => {
      const [settings, sso, mail] = await Promise.all([
        loginSettings(deps),
        usesSso(deps),
        usesMail(deps),
      ]);
      return { code: usesCodeLogin(settings, sso), sso, mail };
    }),
    requestCode: os.auth.requestCode.handler(async ({ context, input, errors }) => {
      const result = await requestLoginCode(deps, input.email, input.locale).catch((error) => {
        throw error instanceof MailNotConfiguredError ? errors.MAIL_NOT_CONFIGURED() : error;
      });
      if (result.kind === 'domain_not_allowed') {
        throw errors.EMAIL_DOMAIN_NOT_ALLOWED({ data: { guide: result.guide } });
      }
      if (result.kind === 'throttled') {
        context.resHeaders?.set('retry-after', String(secondsUntil(deps.clock, result.retryAt)));
        throw errors.TOO_MANY_LOGIN_ATTEMPTS();
      }
      context.resHeaders?.append(
        'set-cookie',
        loginChallengeCookie(result.challenge, LOGIN_CODE_LIFETIME_MS / 1000),
      );
    }),
    login: os.auth.login.handler(async ({ context, input, errors }) => {
      if (context.loginChallenge === undefined) throw errors.LOGIN_FAILED();
      const result = await login(deps, context.loginChallenge, input.code, input.locale);
      if (result.kind === 'failed') throw errors.LOGIN_FAILED();
      if (result.kind === 'throttled') {
        context.resHeaders?.set('retry-after', String(secondsUntil(deps.clock, result.retryAt)));
        throw errors.TOO_MANY_LOGIN_ATTEMPTS();
      }
      // コードは使ったので、コードの Cookie は承認待ちでも消させる
      context.resHeaders?.append('set-cookie', loginChallengeCookie('', 0));
      if (result.kind === 'pending') throw errors.APPROVAL_PENDING();
      return startedSession(deps, context, result);
    }),
    loginWithLink: os.auth.loginWithLink.handler(async ({ context, input, errors }) => {
      const result = await loginWithLink(deps, input.token, input.locale);
      if (result === null) throw errors.LOGIN_LINK_INVALID();
      return startedSession(deps, context, result);
    }),
    logout: os.auth.logout.handler(async ({ context }) => {
      if (context.session !== undefined) await deps.sessions.deleteBySecret(context.session);
      context.resHeaders?.append('set-cookie', sessionCookie('', 0));
    }),
  };
}

/** 自分の情報 */
export function meRouter(deps: AppDeps) {
  return {
    get: os.me.get.use(signedIn(deps)).handler(async ({ context, errors }) => {
      const user = await deps.users.findById(context.viewer.userId);
      if (user === null) throw errors.UNAUTHORIZED();
      return toMeOutput(user, await siteSettings(deps));
    }),
    update: os.me.update
      .use(signedIn(deps))
      .use(requireSession)
      .handler(async ({ context, input, errors }) => {
        const { introduction, ...changes } = input;
        const user = await deps.users.updateProfile(context.viewer.userId, {
          ...changes,
          ...(introduction && { introduction: { ...introduction, savedAt: deps.clock.now() } }),
        });
        if (user === null) {
          if (input.baseDisplayName !== undefined || input.baseIntroduction)
            throw errors.CONFLICT();
          throw errors.UNAUTHORIZED();
        }
        return toMeOutput(user, await siteSettings(deps));
      }),
    avatar: {
      set: os.me.avatar.set
        .use(signedIn(deps))
        .use(requireSession)
        .handler(
          async ({
            input: {
              headers,
              body: { file },
            },
            context,
            errors,
          }) => {
            const expected = headers['if-match'];
            if (expected === undefined) throw errors.PRECONDITION_REQUIRED();
            const bytes = new Uint8Array(await file.arrayBuffer());
            const result = await setAvatar(
              deps,
              context.viewer.userId,
              bytes,
              AVATAR_MAX_BYTES,
              expected,
            );
            if (result.kind === 'conflict') throw errors.CONFLICT();
            if (result.kind === 'unsupported_type') throw errors.UNSUPPORTED_MEDIA_TYPE();
            if (result.kind === 'too_large') throw errors.PAYLOAD_TOO_LARGE();
          },
        ),
      delete: os.me.avatar.delete
        .use(signedIn(deps))
        .use(requireSession)
        .handler(async ({ context, input, errors }) => {
          const expected = input.headers['if-match'];
          if (expected === undefined) throw errors.PRECONDITION_REQUIRED();
          if ((await removeAvatar(deps, context.viewer.userId, expected)) === 'conflict')
            throw errors.CONFLICT();
        }),
    },
  };
}
