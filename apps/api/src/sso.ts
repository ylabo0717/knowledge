import {
  displayNameInput,
  locale as localeSchema,
  SSO_START_PATH,
  type ssoFailure,
} from '@knowledge/contract';
import {
  currentSso,
  LOGIN_CODE_LIFETIME_MS,
  loginWithSso,
  type SsoAccount,
  type SsoLoginResult,
} from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { type Context, Hono } from 'hono';
import { getCookie } from 'hono/cookie';
import { z } from 'zod';
import {
  loginChallengeCookie,
  SESSION_COOKIE,
  SSO_COOKIE,
  secondsUntil,
  sessionCookie,
  ssoCookie,
} from './authenticate.js';
import { API_PREFIX, type AppDeps } from './context.js';

/** ID プロバイダーから戻るパス（/api/v1 の下）。ID プロバイダーに登録する URL になる */
export const SSO_CALLBACK_PATH = '/auth/oidc/callback';

/** ID プロバイダーに登録する戻り先 */
export const ssoRedirectUri = (webOrigin: string) =>
  `${webOrigin}${API_PREFIX}${SSO_CALLBACK_PATH}`;

/** ID プロバイダーの画面でログインを終えるまでの時間（秒） */
const SSO_LIFETIME_SECONDS = 10 * 60;

const logger = getLogger(['api', 'sso']);

/**
 * SSO（OpenID Connect）のログイン。始めるときに ID プロバイダーへ移し、戻りを確かめてセッションの Cookie を渡す。
 * 戻り先（next）は Cookie に預かって画面へ渡すだけで、同じサイトのパスかは画面（safeNextPath）が確かめる
 */
export function ssoRoute(deps: AppDeps) {
  const app = new Hono();
  const { webOrigin } = deps;

  // 画面の中継（Next.js の proxy）は相対の移動先を受け付けないので、オリジンから書く
  const toWeb = (path: string, query: Record<string, string>) =>
    `${webOrigin}${path}?${new URLSearchParams(query)}`;
  // ログインの画面を開いている間に、管理者が SSO をやめていることもある
  const enabledSso = async () => {
    const sso = await currentSso(deps);
    if (sso === null) throw new Error('SSO を設定していない');
    return sso;
  };
  const toFailure = (
    reason: z.infer<typeof ssoFailure>,
    { next, confirm }: Pick<Started, 'next' | 'confirm'>,
  ) => toWeb('/login', { sso: reason, next, ...(confirm && { confirm: '1' }) });

  app.get(SSO_START_PATH, async (c) => {
    const next = c.req.query('next') ?? '/';
    // 知らない言語は、選んでいないのと同じにしてログインを続ける
    const locale = localeSchema.safeParse(c.req.query('locale')).data;
    // 重要な操作の前の本人確認。ID プロバイダーにログイン済みでも、確かめ直させる
    const confirm = c.req.query('confirm') === '1';
    try {
      const { provider } = await enabledSso();
      const { url, secret } = await provider.begin({ confirm });
      setCookie(
        c,
        ssoCookie(encodeCookie({ secret, next, locale, confirm }), SSO_LIFETIME_SECONDS),
      );
      return moveTo(c, url);
    } catch (error) {
      logger.error('SSO のログインを始められなかった', { error });
      return moveTo(c, toFailure('failed', { next, confirm }));
    }
  });

  app.get(SSO_CALLBACK_PATH, async (c) => {
    // 合っても違っても 1 回で使い終える
    setCookie(c, ssoCookie('', 0));
    const cookie = decodeCookie(getCookie(c, SSO_COOKIE));
    if (cookie === null) return moveTo(c, toFailure('failed', { next: '/', confirm: false }));
    const { secret, next } = cookie;
    let account: SsoAccount;
    let trustSsoEmail: boolean;
    try {
      const { provider, trustEmail } = await enabledSso();
      trustSsoEmail = trustEmail;
      account = await provider.finish(new URL(c.req.url).search, secret);
    } catch (error) {
      logger.warn('SSO の戻りを確かめられなかった', { error });
      return moveTo(c, toFailure('failed', cookie));
    }
    const previous = getCookie(c, SESSION_COOKIE);
    let result: SsoLoginResult;
    try {
      // 表示名に使えない氏名（長すぎるなど）は、ないものとしてログインを続ける
      const name = displayNameInput.safeParse(account.name).data ?? null;
      result = await loginWithSso(
        { ...deps, trustSsoEmail },
        { ...account, name },
        { ...cookie, ...(previous !== undefined && { session: previous }) },
      );
    } catch (error) {
      // ブラウザーが開いているページなので、API のエラーの JSON を見せずに画面へ戻す
      logger.error('SSO で確かめた人をログインさせられなかった', { error });
      return moveTo(c, toFailure('failed', cookie));
    }
    if (result.kind === 'unconfirmed') {
      logger.warn('ID プロバイダーが、いま本人を確かめたと知らせなかった', {
        hasAuthTime: account.authenticatedAt !== null,
      });
    }
    if (result.kind === 'email_unusable') {
      // アドレスは個人の情報なので書かない。確かめてあるかだけで、SSO の設定の trustEmail が要るかが分かる
      logger.warn('SSO で届いたメールアドレスを使えないので断った', {
        hasEmail: account.email !== null,
        emailVerified: account.emailVerified,
      });
      return moveTo(c, toFailure('email', cookie));
    }
    if (result.kind === 'link_code') {
      setCookie(c, loginChallengeCookie(result.challenge, LOGIN_CODE_LIFETIME_MS / 1000));
    }
    if (result.kind !== 'ok') return moveTo(c, toFailure(result.kind, cookie));
    // コードでのログイン（auth.ts の startedSession）と同じで、前のセッションを残さない
    if (previous !== undefined) await deps.sessions.deleteBySecret(previous);
    setCookie(c, sessionCookie(result.secret, secondsUntil(deps.clock, result.expiresAt)));
    return moveTo(c, toWeb('/login/done', { next }));
  });

  return app;
}

const setCookie = (c: Context, value: string) => c.header('set-cookie', value, { append: true });

const moveTo = (c: Context, url: string) => {
  c.header('cache-control', 'no-store');
  return c.redirect(url, 302);
};

/** ログインを始めたブラウザーに預ける値 */
const started = z.object({
  secret: z.string(),
  next: z.string(),
  locale: localeSchema.optional(),
  // この項目がない前の版の Cookie を持って、更新のあとに戻ってくる人がいる
  confirm: z.boolean().default(false),
});
type Started = z.infer<typeof started>;

const encodeCookie = (value: Started) => Buffer.from(JSON.stringify(value)).toString('base64url');

/** なければ（期限切れ、ほかのブラウザー）null。書き換えられて読めないときも同じ */
function decodeCookie(value: string | undefined): Started | null {
  if (!value) return null;
  try {
    return started.parse(JSON.parse(Buffer.from(value, 'base64url').toString()));
  } catch {
    return null;
  }
}
