import { createHash, timingSafeEqual } from 'node:crypto';
import { type OperationAuth, otherUser, recentLoginRequired } from '@knowledge/contract';
import {
  authenticateSession,
  authenticateToken,
  authorizeReview,
  type Clock,
  hasRecentLogin,
  hasScope,
  type ReviewGrant,
  type SessionViewer,
  type TokenScope,
  type TokenViewer,
  type Viewer,
} from '@knowledge/core';
import { type MiddlewareNextFn, type MiddlewareResult, ORPCError } from '@orpc/server';
import type { Context } from 'hono';
import { getCookie } from 'hono/cookie';
import type { AppDeps, RequestContext } from './context.js';
import { problemResponse, toProblem } from './problem.js';

/**
 * 認証のミドルウェア。操作ごとの認証の条件は契約の OperationAuth が正本で、条件に合わないミドルウェアを付けると型の検査で止まる。
 * 手続きは `.use(signedIn(deps))` を付けたものだけが context.viewer を読めるので、認証を付け忘れた手続きも型の検査で止まる。
 * トークンのスコープは `.use(requireScope)` で重ねて確かめ、トークンからはさせない操作は `.use(requireSession)` で
 * 画面のログインのセッションに限る（重ね忘れは openapi.test.ts が見つける）。管理者かどうかは中核が確かめる。
 * 付けない手続き（死活確認・ログイン）は DB に触れない。
 */

/** at までの秒数（切り上げ）。Cookie の Max-Age と Retry-After に書く */
export const secondsUntil = (clock: Clock, at: Date) =>
  Math.ceil((at.getTime() - clock.now().getTime()) / 1000);

/**
 * 画面のログインのセッションの Cookie。__Host- の名前は、Secure で Path=/ で Domain なしのときだけ
 * ブラウザーが受け付けるので、このホストの外に Cookie が広がらない
 */
export const SESSION_COOKIE = '__Host-knowledge-session';

/**
 * スクリプトから読めず（HttpOnly）、HTTPS だけで送り（Secure。localhost は http でも送る）、
 * ほかのサイトからの POST には付かない（SameSite=Lax）
 */
export const sessionCookie = (value: string, maxAgeSeconds: number) =>
  `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;

/** ログインのコードを頼んだブラウザーの Cookie。セッションの Cookie と同じ属性で、ホストの外に広げない */
export const LOGIN_CHALLENGE_COOKIE = '__Host-knowledge-login';

export const loginChallengeCookie = (value: string, maxAgeSeconds: number) =>
  `${LOGIN_CHALLENGE_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;

/** SSO のログインを始めたブラウザーの Cookie。ID プロバイダーからの戻り（ほかのサイトからの GET の移動）にも付くよう Lax にする */
export const SSO_COOKIE = '__Host-knowledge-sso';

export const ssoCookie = (value: string, maxAgeSeconds: number) =>
  `${SSO_COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAgeSeconds}`;

/** Bearer の値を取り出す。方式の名前は大文字小文字を区別しない（RFC 6750）。ほかの形はトークンなしとみなす */
export function bearerSecret(authorization: string | undefined): string | null {
  return /^Bearer +(\S+)$/i.exec(authorization ?? '')?.[1] ?? null;
}

/** 契約で認証の条件（OperationAuth）が TAuth の手続き */
interface ProcedureWith<TAuth extends OperationAuth> {
  '~orpc': { meta: { auth: TAuth } };
}

/** 認証したあとの context */
export interface SignedInContext {
  viewer: Viewer;
}

/**
 * 要求の持ち主を確かめる。Bearer トークンがあればそれを、なければセッションの Cookie を確かめる。
 * どちらも使えなければ null
 */
export async function authenticateRequest(
  deps: Pick<AppDeps, 'tokens' | 'sessions' | 'clock'>,
  { authorization, session }: Pick<RequestContext, 'authorization' | 'session'>,
): Promise<Viewer | null> {
  const secret = bearerSecret(authorization);
  if (secret !== null) return authenticateToken(deps, secret);
  return session === undefined ? null : authenticateSession(deps, session);
}

/**
 * 手続きにしない Hono のルートで、要求の持ち主を確かめる。ダウンロード用の一時 URL から呼ばれたら（downloads.ts）、
 * 確かめ終えた持ち主が c.env に入っている。外から来た要求の c.env は Node のサーバーが作るので、外からは入れられない
 */
export async function routeViewer(
  deps: Pick<AppDeps, 'tokens' | 'sessions' | 'clock'>,
  c: Context,
): Promise<Viewer | null> {
  const { viewer } = (c.env ?? {}) as { viewer?: Viewer };
  return (
    viewer ??
    authenticateRequest(deps, {
      authorization: c.req.header('authorization'),
      session: getCookie(c, SESSION_COOKIE),
    })
  );
}

/** 契約が決めたエラーの status と文言 */
interface DefinedError {
  status: number;
  message: string;
}

/**
 * 手続きにしない Hono のルートの認証。契約に沿ってトークンの可否とスコープを確かめ、通れば要求の持ち主を、
 * 通らなければ契約の文言で 401 か 403 の応答を返す
 */
export async function authenticateRoute(
  deps: Pick<AppDeps, 'tokens' | 'sessions' | 'clock'>,
  c: Context,
  procedure: {
    '~orpc': {
      meta: {
        auth:
          | { kind: 'signedIn'; scope: TokenScope }
          | { kind: 'session' | 'admin'; recentLogin?: never };
      };
      errorMap: { UNAUTHORIZED: DefinedError; FORBIDDEN: DefinedError };
    };
  },
): Promise<Viewer | Response> {
  const { meta, errorMap } = procedure['~orpc'];
  const viewer = await routeViewer(deps, c);
  if (viewer === null) {
    const { status, message } = errorMap.UNAUTHORIZED;
    const response = problemResponse(toProblem({ code: 'UNAUTHORIZED', status, message }));
    // トークンで認証する方式であることを示す（RFC 6750）。/api/v1 の手続きと同じ
    response.headers.set('www-authenticate', 'Bearer');
    return response;
  }
  if (
    viewer.kind === 'token' &&
    (meta.auth.kind !== 'signedIn' || !hasScope(viewer.scopes, meta.auth.scope))
  ) {
    const { status, message } = errorMap.FORBIDDEN;
    return problemResponse(toProblem({ code: 'FORBIDDEN', status, message }));
  }
  return viewer;
}

/**
 * 要求の持ち主（authenticateRequest）を context に入れる。確かめられなければ 401、
 * 書いた人（契約の WRITER_HEADER）が添えてあって持ち主と違えば 409、最近のログインが要る手続きでそうでなければ 403
 */
export const signedIn =
  (deps: Pick<AppDeps, 'tokens' | 'sessions' | 'clock'>) =>
  async <TOutput>({
    context,
    procedure,
    next,
    errors,
  }: {
    context: RequestContext;
    procedure: ProcedureWith<
      Extract<OperationAuth, { kind: 'signedIn' | 'token' | 'session' | 'admin' | 'adminOrToken' }>
    >;
    next: MiddlewareNextFn<TOutput>;
    errors: { UNAUTHORIZED: () => Error };
  }): Promise<MiddlewareResult<SignedInContext, TOutput>> => {
    const viewer = await authenticateRequest(deps, context);
    if (viewer === null) throw errors.UNAUTHORIZED();
    if (context.writer !== undefined && context.writer !== viewer.userId) {
      const { code, status, message } = otherUser;
      throw new ORPCError(code, { status, message });
    }
    // 手続きごとに付け足すと忘れるので、どの手続きにも付けるここで、契約の条件を見て確かめる。
    // もともとできない人（トークン、管理者でない人）には、ログインし直させずに、このあとで断る
    const { auth } = procedure['~orpc'].meta;
    if (
      'recentLogin' in auth &&
      viewer.kind === 'session' &&
      (auth.kind !== 'admin' || viewer.role === 'admin') &&
      !(await hasRecentLogin(deps, context.session ?? ''))
    ) {
      const { code, status, message } = recentLoginRequired;
      throw new ORPCError(code, { status, message });
    }
    return next({ context: { viewer } });
  };

/** トークンなら契約が決めたスコープを持っているかを確かめ、なければ 403。画面のログインはここでは止めない。signedIn のあとに付ける */
export const requireScope = async <TOutput>({
  context,
  procedure,
  next,
  errors,
}: {
  context: SignedInContext;
  procedure: ProcedureWith<OperationAuth & { scope: TokenScope }>;
  next: MiddlewareNextFn<TOutput>;
  errors: { FORBIDDEN: () => Error };
}): Promise<MiddlewareResult<Record<never, never>, TOutput>> => {
  const { viewer } = context;
  const { scope } = procedure['~orpc'].meta.auth;
  if (viewer.kind === 'token' && !hasScope(viewer.scopes, scope)) throw errors.FORBIDDEN();
  return next();
};

/**
 * 画面のログインのセッションの人だけを通し、context.viewer をその人（SessionViewer）に、context.session をそのセッションの秘密の値に狭める。トークンなら 403。
 * トークンから許すと権限を広げられてしまう操作（トークンの管理）に付ける。signedIn のあとに付ける
 */
export const requireSession = async <TOutput>({
  context,
  next,
  errors,
}: {
  context: SignedInContext & Pick<RequestContext, 'session'>;
  procedure: ProcedureWith<{ kind: 'session' }>;
  next: MiddlewareNextFn<TOutput>;
  errors: { FORBIDDEN: (options: { message: string }) => Error };
}): Promise<MiddlewareResult<{ viewer: SessionViewer; session: string }, TOutput>> => {
  const { viewer, session } = context;
  if (viewer.kind !== 'session' || session === undefined) {
    throw errors.FORBIDDEN({
      message: 'この操作は API トークンではできません。画面にログインして行ってください。',
    });
  }
  return next({ context: { viewer, session } });
};

/** API トークンの人だけを通し、context.viewer をその人（TokenViewer）に狭める。画面のログインなら 403。signedIn のあとに付ける */
export const requireToken = async <TOutput>({
  context,
  next,
  errors,
}: {
  context: SignedInContext;
  procedure: ProcedureWith<{ kind: 'token'; scope: TokenScope }>;
  next: MiddlewareNextFn<TOutput>;
  errors: { FORBIDDEN: (options: { message: string }) => Error };
}): Promise<MiddlewareResult<{ viewer: TokenViewer }, TOutput>> => {
  const { viewer } = context;
  if (viewer.kind !== 'token') {
    throw errors.FORBIDDEN({ message: 'この操作は API トークンでだけできます。' });
  }
  return next({ context: { viewer } });
};

export const digest = (value: string) => createHash('sha256').update(value).digest();

/** 画面サーバーの秘密の値か。比べる時間で値が漏れないよう、ハッシュを定数時間で比べる */
export const isWebReaderSecret = (deps: Pick<AppDeps, 'webReaderSecret'>, secret: string) =>
  timingSafeEqual(digest(secret), digest(deps.webReaderSecret));

/**
 * 画面サーバーだけが使う手続きの認証。Bearer の値が画面サーバーの秘密の値と同じでなければ 401。
 * 人の権限を持たないので context.viewer は入れない
 */
export const webReader =
  (deps: Pick<AppDeps, 'webReaderSecret'>) =>
  async <TOutput>({
    context,
    next,
    errors,
  }: {
    context: RequestContext;
    procedure: ProcedureWith<{ kind: 'webServer' }>;
    next: MiddlewareNextFn<TOutput>;
    errors: { UNAUTHORIZED: () => Error };
  }): Promise<MiddlewareResult<Record<never, never>, TOutput>> => {
    const secret = bearerSecret(context.authorization);
    if (secret === null || !isWebReaderSecret(deps, secret)) throw errors.UNAUTHORIZED();
    return next();
  };

/**
 * 編集画面から頼んだレビューの、原稿を読んで結果を届ける手続きの認証。Bearer の値を、パスの reviewId の依頼だけに使える秘密の値として確かめ、
 * 認めた依頼を context.grant に入れる。人の権限を持たないので context.viewer は入れない（ほかの手続きでは signedIn が、ただの使えない値として断る）
 */
export const reviewGrant =
  (deps: Pick<AppDeps, 'reviews' | 'notes'>) =>
  async <TOutput>(
    {
      context,
      next,
      errors,
    }: {
      context: RequestContext;
      procedure: ProcedureWith<{ kind: 'reviewGrant' }>;
      next: MiddlewareNextFn<TOutput>;
      errors: { UNAUTHORIZED: () => Error; REVIEW_NOT_FOUND: () => Error };
    },
    input: { params: { reviewId: string } },
  ): Promise<MiddlewareResult<{ grant: ReviewGrant }, TOutput>> => {
    const secret = bearerSecret(context.authorization);
    if (secret === null) throw errors.UNAUTHORIZED();
    const result = await authorizeReview(deps, secret, input.params.reviewId);
    switch (result.kind) {
      case 'granted':
        return next({ context: { grant: result.grant } });
      case 'unauthorized':
        throw errors.UNAUTHORIZED();
      case 'not_found':
        throw errors.REVIEW_NOT_FOUND();
    }
  };
