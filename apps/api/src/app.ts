import {
  contract,
  IMAGE_EDITING_MAX_LENGTH,
  IMAGE_MAX_BYTES,
  MIB,
  WRITER_HEADER,
} from '@knowledge/contract';
import {
  authenticateUploadSecret,
  checkReadiness,
  REQUEST_MAX_BYTES,
  readViewableImage,
  siteSettings,
} from '@knowledge/core';
import { getLogger } from '@knowledge/logger';
import { OpenAPIHandler } from '@orpc/openapi/fetch';
import { ORPCError, onError, type Router } from '@orpc/server';
import { ResponseHeadersPlugin } from '@orpc/server/plugins';
import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie } from 'hono/cookie';
import { csrf } from 'hono/csrf';
import { HTTPException } from 'hono/http-exception';
import { secureHeaders } from 'hono/secure-headers';
import { adminRouter } from './admin.js';
import { announcementRouter } from './announcement.js';
import { attachmentsRouter } from './attachments.js';
import { authRouter, meRouter } from './auth.js';
import {
  authenticateRequest,
  bearerSecret,
  LOGIN_CHALLENGE_COOKIE,
  SESSION_COOKIE,
} from './authenticate.js';
import { authorsRouter } from './authors.js';
import { avatarsRoute } from './avatars.js';
import { bookmarkedRouter, bookmarksRouter } from './bookmarks.js';
import { booksRouter } from './books.js';
import { changesRouter } from './changes.js';
import { commentsRouter } from './comments.js';
import { API_PREFIX, type AppDeps, os, type RequestContext } from './context.js';
import { createDownloadUrlRouter, downloadsRoute } from './downloads.js';
import { draftsRouter, openTasksRouter, ownNotesRouter } from './drafts.js';
import { DOWNLOAD_URL_PREFIX, shareFairly, UPLOAD_PATH, UPLOAD_URL_PREFIX } from './fair-queue.js';
import { feedRouter } from './feed.js';
import { filesRoute, htmlRoute } from './files.js';
import { myFollowsRouter, tagFollowRouter, userFollowRouter } from './follows.js';
import { insightsRouter, noteInsightRouter, yearReviewRouter } from './insights.js';
import { linkCardsRoute } from './link-cards.js';
import { manualRouter } from './manual.js';
import { mcpEndpoint } from './mcp.js';
import { noteMarkdownRoute } from './note-markdown.js';
import { notesRouter, previewRouter } from './notes.js';
import { notesZipRoute } from './notes-zip.js';
import { notificationsRouter } from './notifications.js';
import { generateOpenApi } from './openapi.js';
import { operationRequestsRouter } from './operation-requests.js';
import { peerReviewsRouter } from './peer-reviews.js';
import { PROBLEM_CONTENT_TYPE, problemResponse, toProblem } from './problem.js';
import { type RequestLogEnv, requestLog } from './request-log.js';
import { reviewsRouter } from './reviews.js';
import { revisionsRouter } from './revisions.js';
import { searchRouter } from './search.js';
import { siteGuideRouter } from './site-guide.js';
import { ssoRoute } from './sso.js';
import { storableUrl } from './storable-text.js';
import { readerSuggestionsRouter, suggestionsRouter } from './suggestions.js';
import { tagsRouter } from './tags.js';
import { limitTokenRequests } from './token-rate-limit.js';
import { tokensRouter } from './tokens.js';
import { readBatchesRouter, unreadCountRouter } from './unread.js';
import { type BodyLimit, limitUploads, MULTIPART_OVERHEAD_BYTES } from './uploads.js';
import {
  recordStumbles,
  usageRecordSettingsRouter,
  usageRouter,
  usageStatsRouter,
} from './usage.js';
import { pickNotesRouter, recentReadersRouter, usersRouter } from './users.js';

/**
 * API サーバー。画面とは独立して動き、REST（/api/v1）・添付ファイルの本体（/files）・MCP（/mcp）を提供する。
 * 業務ロジックは @knowledge/core に置き、手続きは機能ごとのファイル（notes.ts、drafts.ts、revisions.ts、attachments.ts、comments.ts、suggestions.ts、reviews.ts、peer-reviews.ts、books.ts、manual.ts、site-guide.ts、tags.ts、authors.ts、search.ts、feed.ts、notifications.ts、operation-requests.ts、follows.ts、auth.ts、tokens.ts、insights.ts、unread.ts、admin.ts、usage.ts）に置く。
 * ここでは手続きを束ね、HTTP の共通の処理（ヘッダー・本文の上限・CSRF・エラーの形）をつなぐ。
 */

export type { AppDeps } from './context.js';
export { API_PREFIX } from './context.js';

/** 一時 URL（prefix のあとに秘密の値が続く）の秘密の値。一時 URL でなければ null */
const secretAfter = (prefix: string) => (path: string) =>
  path.startsWith(prefix) ? path.slice(prefix.length).replace(/\/+$/, '') : null;
const uploadUrlSecret = secretAfter(UPLOAD_URL_PREFIX);
const downloadUrlSecret = secretAfter(DOWNLOAD_URL_PREFIX);
const temporaryUrlSecret = (path: string) => uploadUrlSecret(path) ?? downloadUrlSecret(path);

const logger = getLogger(['api']);

/** 長さの分からない本文だけを、数えながら読む。bodyLimit は長さが分かっていても本文のストリームに触れる */
const countWhileReading = (limit: BodyLimit): MiddlewareHandler => {
  const read = bodyLimit(limit);
  return (c, next) => (c.req.header('content-length') === undefined ? read(c, next) : next());
};

/**
 * 本文が maxSize バイトを超える要求を 413 で断る。
 * 長さ（Content-Length）が分かれば、本文に触れずに決める。本文のストリームに触れてから読み切らずに答えると（413 だけでなく、あとの処理が返す
 * 403 や 404 も）、あとで接続が切れ、同じ接続を使い回していたほかの人の要求が失敗する。触れなければ、Node のサーバーが残りを読み捨てる。
 * 長さを偽った要求は Node のサーバーが断る。長さが分からなければ receive が数えながら読むしかないので、超えたら接続を閉じると知らせて
 * 使い回させない
 */
function limitBody(
  maxSize: number,
  message: string,
  receive: (limit: BodyLimit) => MiddlewareHandler,
  data?: unknown,
): MiddlewareHandler {
  const refuse = () =>
    problemResponse(toProblem({ code: 'PAYLOAD_TOO_LARGE', status: 413, message, data }));
  const received = receive({
    maxSize,
    onError: () => {
      const response = refuse();
      response.headers.set('connection', 'close');
      return response;
    },
  });
  return async (c, next) => {
    const length = c.req.header('content-length');
    return Number(length ?? 0) > maxSize ? refuse() : received(c, next);
  };
}

/**
 * ログインした人ごとの内容なので、既定では共有のキャッシュにもブラウザーのキャッシュにも残させない。
 * 手続きごとに書くと付け忘れるので、ここでまとめて付ける。残してよいもの（ファイルの本体・アイコン）だけが、自分のルートで決める
 */
const noStoreByDefault: MiddlewareHandler = async (c, next) => {
  await next();
  if (!c.res.headers.has('cache-control')) c.res.headers.set('cache-control', 'private, no-store');
};

function createRouter(deps: AppDeps) {
  const router: Router<typeof contract, RequestContext> = os.router({
    health: os.health.handler(() => ({ status: 'ok' as const })),
    readiness: os.readiness.handler(async ({ errors }) => {
      const unready = await checkReadiness(deps);
      if (unready.length === 0) return { status: 'ok' as const };
      for (const { part, error } of unready) logger.error('{part} を使えない', { part, error });
      throw errors.NOT_READY();
    }),
    notes: { ...notesRouter(deps), insights: noteInsightRouter(deps) },
    revisions: revisionsRouter(deps),
    attachments: attachmentsRouter(deps),
    comments: commentsRouter(deps),
    suggestions: suggestionsRouter(deps),
    readerSuggestions: readerSuggestionsRouter(deps),
    reviews: reviewsRouter(deps),
    peerReviews: peerReviewsRouter(deps),
    books: booksRouter(deps),
    manual: manualRouter(deps),
    siteGuide: siteGuideRouter(deps),
    tags: { ...tagsRouter(deps), ...tagFollowRouter(deps) },
    createDownloadUrl: createDownloadUrlRouter(deps),
    // 依頼された操作は、画面から呼ばれたときと同じ手続きで実行する
    operationRequests: operationRequestsRouter(deps, () => router),
    preview: previewRouter(deps),
    search: searchRouter(deps),
    changes: changesRouter(deps),
    feed: feedRouter(deps),
    notifications: notificationsRouter(deps),
    announcement: announcementRouter(deps),
    recordUsage: usageRouter(deps),
    usageRecordSettings: usageRecordSettingsRouter(deps),
    usage: usageStatsRouter(deps),
    auth: authRouter(deps),
    users: { ...usersRouter(deps), ...userFollowRouter(deps) },
    authors: authorsRouter(deps),
    admin: adminRouter(deps),
    me: {
      ...meRouter(deps),
      insights: insightsRouter(deps),
      yearReview: yearReviewRouter(deps),
      pickNotes: pickNotesRouter(deps),
      recentReaders: recentReadersRouter(deps),
      bookmarks: bookmarksRouter(deps),
      bookmarked: bookmarkedRouter(deps),
      unreadCount: unreadCountRouter(deps),
      readBatches: readBatchesRouter(deps),
      follows: myFollowsRouter(deps),
      drafts: draftsRouter(deps),
      notes: ownNotesRouter(deps),
      tasks: openTasksRouter(deps),
      tokens: tokensRouter(deps),
    },
  });
  return router;
}

export function createApp(deps: AppDeps) {
  const app = new Hono<RequestLogEnv>();
  // ほかの処理より先に置き、断った要求も書く
  app.use('*', requestLog());
  app.use('*', noStoreByDefault);
  const router = createRouter(deps);
  const handler = new OpenAPIHandler(router, {
    customErrorResponseBodyEncoder: toProblem,
    plugins: [new ResponseHeadersPlugin()],
    clientInterceptors: [
      ({ next, context, procedure }) => {
        context.onRoute?.(procedure['~orpc'].route.path ?? '');
        return next();
      },
      // 画面からの書き込みを断ったら、つまずきとして記録する
      recordStumbles(deps),
    ],
    interceptors: [
      // 手続きの中で起きた想定外のエラー（DB につながらないなど）。応答は 500 にし、中身は記録だけする
      onError((error) => {
        if (!(error instanceof ORPCError)) logger.error('想定外のエラー', { error });
      }),
    ],
  });

  // 投稿された HTML の表示。下の共通の CSP（すべて禁じる）では動かないので、先に受けて専用の CSP を付ける
  const limited = limitTokenRequests(deps, temporaryUrlSecret);
  const fairly = shareFairly(deps, (c) => temporaryUrlSecret(c.req.path));
  app.use('/html/*', storableUrl);
  // htmlRoute が答える要求だけに付ける。下の共通の処理まで進む要求にも付けると、1 つの要求を 2 回と数え、2 つ分の順番を取って、互いに待って進まなくなる
  app.get('/html/:id', limited, fairly);
  app.route('/html', htmlRoute(deps));

  // API の応答は、開いても何も読み込ませず、ほかのページの枠にも入れさせない
  app.use(
    '*',
    secureHeaders({
      contentSecurityPolicy: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] },
      xFrameOptions: 'DENY',
    }),
  );
  app.use('*', storableUrl);
  // 断る要求で DB にも本文にも触れないよう、ほかの確かめより先に置く
  app.use('*', limited);
  app.use('*', fairly);
  const uploads = limitUploads();
  const jsonBodyLimit = limitBody(REQUEST_MAX_BYTES, '本文が大きすぎます', countWhileReading);
  const uploadBodyLimit: MiddlewareHandler = async (c, next) => {
    const { fileMaxMib } = await siteSettings(deps);
    const { message } = contract.attachments.upload['~orpc'].errorMap.PAYLOAD_TOO_LARGE;
    // いちばん大きいのは、画像に編集（UTF-8 では 1 字が 3 バイトまで）を添えたものか、管理者が決めた上限のそのほかのファイル
    const image = IMAGE_MAX_BYTES + IMAGE_EDITING_MAX_LENGTH * 3;
    const maxSize = Math.max(image, fileMaxMib * MIB) + MULTIPART_OVERHEAD_BYTES;
    return limitBody(maxSize, message, uploads.receive, { fileMaxMib })(c, next);
  };
  // ログインなしで大きな本文を読ませないよう、一時 URL の秘密の値は本文を読む前に確かめる。
  // 手続きの照合は末尾の / を見ないので、パスの形で絞らず、この前置きの要求をすべて確かめる
  app.post(`${UPLOAD_URL_PREFIX}*`, async (c, next) => {
    const secret = uploadUrlSecret(c.req.path) ?? '';
    const viewer = await authenticateUploadSecret(deps, secret);
    if (viewer !== null) return uploads.enter(viewer.userId, c, next);
    const { status, message } =
      contract.attachments.uploadToUrl['~orpc'].errorMap.UPLOAD_URL_NOT_FOUND;
    return problemResponse(toProblem({ code: 'UPLOAD_URL_NOT_FOUND', status, message }));
  });
  // アップロードの本文は大きいので、だれのものか分からない要求の分は読まない。スコープなどは手続きが確かめる
  app.post(UPLOAD_PATH, async (c, next) => {
    const viewer = await authenticateRequest(deps, {
      authorization: c.req.header('authorization'),
      session: getCookie(c, SESSION_COOKIE),
    });
    if (viewer !== null) return uploads.enter(viewer.userId, c, next);
    const { message } = contract.attachments.upload['~orpc'].errorMap.UNAUTHORIZED;
    const res = problemResponse(toProblem({ code: 'UNAUTHORIZED', status: 401, message }));
    res.headers.set('www-authenticate', 'Bearer');
    return res;
  });

  // セッションの Cookie で認証するので、ほかのサイトからのフォーム送信（CORS の事前確認がない要求）を断る。
  // JSON の要求と、PUT・DELETE・PATCH はほかのサイトからは事前確認が要り、CORS を許していないので届かない。
  // フォームが送れるのは GET と POST だけなので、本文のない PUT・DELETE（いいね）まで断らないよう、POST だけを確かめる。
  // Bearer トークンの要求は Cookie で認証せず（signedIn）、フォームは Authorization を付けられないので確かめない
  // （トークンで multipart のアップロードを送れるようにする）。アップロード用の一時 URL も、Cookie ではなく URL の秘密の値で
  // 確かめるので同じ。同じオリジンの画面からの送信は Sec-Fetch-Site で通す
  const rejectCrossSiteForm = csrf();
  app.use(`${API_PREFIX}/*`, (c, next) =>
    c.req.method === 'POST' &&
    bearerSecret(c.req.header('authorization')) === null &&
    !c.req.path.startsWith(UPLOAD_URL_PREFIX)
      ? rejectCrossSiteForm(c, next)
      : next(),
  );
  // 本文はここで初めて読むので、本文を見ない確かめをすべて終えたあとに置く
  app.use('*', (c, next) =>
    c.req.path === UPLOAD_PATH || c.req.path.startsWith(UPLOAD_URL_PREFIX)
      ? uploadBodyLimit(c, next)
      : jsonBodyLimit(c, next),
  );

  // だれでも読める口なので、要求のたびに作り直さず、JSON の文字にしたものを使い回す。契約だけから作るので、動いている間は変わらない。
  // 作れなかったときは残さず、次の要求で作り直す
  let openApi: Promise<string> | undefined;
  app.get(`${API_PREFIX}/openapi.json`, async (c) => {
    openApi ??= generateOpenApi(API_PREFIX).then(
      (doc) => JSON.stringify(doc),
      (error: unknown) => {
        openApi = undefined;
        throw error;
      },
    );
    return c.body(await openApi, 200, { 'content-type': 'application/json' });
  });

  // 公開中の版の Markdown の原文（/notes/{id}.md）。手続きの /notes/{id} に取られないよう先に受ける
  app.route(`${API_PREFIX}/notes`, noteMarkdownRoute(deps));
  // 一時 URL からのファイル。応答は JSON ではなく、発行したときのパスのファイルになる
  app.route(DOWNLOAD_URL_PREFIX, downloadsRoute(deps));
  // 公開ノートと自分のノートの ZIP の書き出し
  app.route(API_PREFIX, notesZipRoute(deps));

  // SSO のログイン。ブラウザーを ID プロバイダーへ移して戻すので、手続きではなく移動の応答を返す
  app.route(API_PREFIX, ssoRoute(deps));

  app.use(`${API_PREFIX}/*`, async (c, next) => {
    const { matched, response } = await handler.handle(c.req.raw, {
      prefix: API_PREFIX,
      context: {
        authorization: c.req.header('authorization'),
        session: getCookie(c, SESSION_COOKIE),
        loginChallenge: getCookie(c, LOGIN_CHALLENGE_COOKIE),
        writer: c.req.header(WRITER_HEADER),
        entry: 'api',
        onRoute: (path) => c.set('route', `${API_PREFIX}${path}`),
      },
    });
    if (matched) {
      if (response.status >= 400) response.headers.set('content-type', PROBLEM_CONTENT_TYPE);
      // トークンで認証する方式であることを示す（RFC 6750）
      if (response.status === 401) response.headers.set('www-authenticate', 'Bearer');
      return c.newResponse(response.body, response);
    }
    await next();
  });

  // 添付ファイルの本体。本文に貼る URL なので /api/v1 の外に置く
  app.route('/files', filesRoute(deps));
  // 人のアイコンの画像。画面が <img> で読むので /files と同じく /api/v1 の外に置く
  app.route('/avatars', avatarsRoute(deps));

  // 外のサイトのリンクのカードの画像。同じく画面が <img> で読む
  app.route('/link-cards', linkCardsRoute(deps));

  // MCP は同じサーバーの /mcp に載せ、REST と同じ手続きを呼ぶ
  const mcp = mcpEndpoint(router, {
    ...deps,
    readImage: (viewer, id) => readViewableImage(deps, viewer, id),
  });
  app.all('/mcp', (c) => mcp(c.req.raw));

  app.notFound(() =>
    problemResponse(
      toProblem({ code: 'NOT_FOUND', status: 404, message: 'ページが見つかりません' }),
    ),
  );
  // oRPC の外で起きた想定外のエラー。中身は応答に出さず、記録だけする
  app.onError((error) => {
    // csrf() が断った要求
    if (error instanceof HTTPException && error.status === 403) {
      return problemResponse(
        toProblem({
          code: 'FORBIDDEN',
          status: 403,
          message: 'ほかのサイトからのフォーム送信は受け付けません',
        }),
      );
    }
    logger.error('想定外のエラー', { error });
    return problemResponse(
      toProblem({
        code: 'INTERNAL_SERVER_ERROR',
        status: 500,
        message: 'サーバーでエラーが発生しました',
      }),
    );
  });

  return app;
}
