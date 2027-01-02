import { AsyncLocalStorage } from 'node:async_hooks';
import type { Server } from 'node:http';
import { serve } from '@hono/node-server';
import {
  CachedSecretScanner,
  databaseUrlFromEnv,
  flagFromEnv,
  GitleaksSecretScanner,
  loginSettingsFromEnv,
  mailServerFromEnv,
  OidcSsoConnector,
  outboundPolicyFromEnv,
  PostgresApiTokenRepository,
  PostgresAttachmentRepository,
  PostgresAuditLogRepository,
  PostgresBookmarkRepository,
  PostgresBookRepository,
  PostgresCommentRepository,
  PostgresEventOutbox,
  PostgresFeedRepository,
  PostgresFollowRepository,
  PostgresJobMonitor,
  PostgresLikeRepository,
  PostgresLinkCardRepository,
  PostgresLoginAttemptRepository,
  PostgresLoginCodeRepository,
  PostgresManualRepository,
  PostgresNoteRepository,
  PostgresNoteViewRepository,
  PostgresNotificationRepository,
  PostgresOperationRequestRepository,
  PostgresPeerReviewRepository,
  PostgresReviewRepository,
  PostgresSearchIndex,
  PostgresSemanticIndex,
  PostgresSessionRepository,
  PostgresSettingGroupRepository,
  PostgresSiteSettingsRepository,
  PostgresStorageCleanupRepository,
  PostgresSuggestionRepository,
  PostgresUsageEventRepository,
  PostgresUsageStatsRepository,
  PostgresUserRepository,
  PostgresWebhookRepository,
  requiredFromEnv,
  S3ObjectStorage,
  SmtpMailSender,
  s3ConfigFromEnv,
  secretCipherFromEnv,
  semanticSearchFromEnv,
  ssoServerFromEnv,
  systemClock,
  TeiConnector,
  uuidV7Ids,
  WorkerMarkdownRenderer,
  webOriginFromEnv,
} from '@knowledge/adapters';
import {
  anyoneCanLogin,
  configuredMailer,
  loginSettings,
  parseAddressList,
  replaceManual,
  usesSso,
} from '@knowledge/core';
import { createDb, schema } from '@knowledge/db';
import { getLogger, setupLogger } from '@knowledge/logger';
import { logUncaught } from '@knowledge/logger/uncaught';
import { readManual } from '@knowledge/manual';
import { setupMetrics } from '@knowledge/metrics';
import { createApp } from './app.js';
import type { AppDeps } from './context.js';
import { drain } from './drain.js';
import { ssoRedirectUri } from './sso.js';

// 要求の間に書いたログのすべてに、リクエスト ID を付ける（request-log.ts）
setupLogger({ contextLocalStorage: new AsyncLocalStorage() });
setupMetrics('knowledge-api');

const logger = getLogger(['api']);
logUncaught(logger);

/**
 * API の SQL 1 つの時間の上限（ミリ秒）。終わらない SQL が接続を使い切り、ほかの要求まで待たせ続けるのを防ぐ。
 * 重い統計でも 0.5 秒ほどで終わるので、ふつうの SQL は切らない。SQL 1 つずつの上限なので、要求の全体はこれより長くなりうる。
 * ジョブ処理とマイグレーションは、長くかかってよいので付けない
 */
const STATEMENT_TIMEOUT_MS = 20_000;

const { db } = createDb(databaseUrlFromEnv(process.env), {
  statementTimeoutMs: STATEMENT_TIMEOUT_MS,
});

/**
 * おすすめの検索で検索語を埋め込むときの、推論サーバーの待ち時間の上限（ミリ秒）。超えたら全文検索だけで返す（semanticSearch: unavailable）。
 * 4 コアの CPU で同時に 16 件を推論しても、この時間に収まった（値は deploy/README.md の「意味検索」）
 */
const SEARCH_EMBED_TIMEOUT_MS = 1000;

const webOrigin = webOriginFromEnv(process.env);
const cipher = secretCipherFromEnv(process.env);
const ssoServer = {
  env: ssoServerFromEnv(process.env),
  connector: new OidcSsoConnector(ssoRedirectUri(webOrigin)),
  cipher,
};

// ログインの設定のうち、環境変数で決めたもの。残りは管理画面で決める
const loginEnv = loginSettingsFromEnv(process.env);
// 初めてログインしたときか、有効な管理者が 1 人もいないときに管理者にする人のメールアドレス（カンマ区切り）。なければ設定で管理者にする人はいない
const adminEmails = parseAddressList(process.env.ADMIN_EMAILS);

const settingGroups = new PostgresSettingGroupRepository(db);
const mailServer = {
  env: mailServerFromEnv(process.env),
  sender: new SmtpMailSender(),
  cipher,
};

const deps: AppDeps = {
  notes: new PostgresNoteRepository(db),
  attachments: new PostgresAttachmentRepository(db),
  storage: new S3ObjectStorage(s3ConfigFromEnv(process.env)),
  storageCleanups: new PostgresStorageCleanupRepository(db),
  search: new PostgresSearchIndex(db),
  semanticIndex: new PostgresSemanticIndex(db),
  embeddingServer: {
    env: semanticSearchFromEnv(process.env),
    connector: new TeiConnector(schema.EMBEDDING_DIMENSIONS, SEARCH_EMBED_TIMEOUT_MS),
  },
  outbound: outboundPolicyFromEnv(process.env),
  staticHtml: flagFromEnv(process.env, 'HTML_ATTACHMENT_SCRIPTS') === false,
  outbox: new PostgresEventOutbox(db),
  jobs: new PostgresJobMonitor(db),
  feed: new PostgresFeedRepository(db),
  linkCards: new PostgresLinkCardRepository(db),
  likes: new PostgresLikeRepository(db),
  bookmarks: new PostgresBookmarkRepository(db),
  books: new PostgresBookRepository(db),
  manual: new PostgresManualRepository(db),
  follows: new PostgresFollowRepository(db),
  comments: new PostgresCommentRepository(db),
  suggestions: new PostgresSuggestionRepository(db),
  reviews: new PostgresReviewRepository(db),
  peerReviews: new PostgresPeerReviewRepository(db),
  notifications: new PostgresNotificationRepository(db),
  views: new PostgresNoteViewRepository(db),
  usage: new PostgresUsageEventRepository(db),
  usageStats: new PostgresUsageStatsRepository(db),
  tokens: new PostgresApiTokenRepository(db),
  operationRequests: new PostgresOperationRequestRepository(db),
  users: new PostgresUserRepository(db),
  auditLogs: new PostgresAuditLogRepository(db),
  webhooks: new PostgresWebhookRepository(db, cipher),
  siteSettings: new PostgresSiteSettingsRepository(db),
  settingGroups,
  adminEmails,
  loginEnv,
  sessions: new PostgresSessionRepository(db),
  loginCodes: new PostgresLoginCodeRepository(db),
  loginAttempts: new PostgresLoginAttemptRepository(db),
  mailer: configuredMailer({ settingGroups, mailServer }),
  mailServer,
  ssoServer,
  webReaderSecret: requiredFromEnv(process.env, 'WEB_READER_SECRET'),
  version: process.env.KNOWLEDGE_VERSION ?? 'dev',
  webOrigin,
  ids: uuidV7Ids,
  clock: systemClock,
  markdown: new WorkerMarkdownRenderer(),
  secrets: new CachedSecretScanner(new GitleaksSecretScanner()),
};
const app = createApp(deps);

// 管理画面で決めた設定も見て、だれもログインできないなら、直す設定を知らせて止まる。DB を読めないだけなら止めない（/health/ready が知らせる）
const canLogin = await Promise.all([loginSettings(deps), usesSso(deps)]).then(
  ([login, sso]) => anyoneCanLogin(login, deps, sso),
  () => true,
);
if (!canLogin) {
  throw new Error(
    'だれもログインできません。最初の管理者のメールアドレスを ADMIN_EMAILS に書いてください',
  );
}

// 「使い方」のページを、このイメージに入っているものに入れ替える。マイグレーションではなくここで行うので、開発の環境でも、前の版に戻したときも、
// 動いている画面と同じ版の説明になる。使い方が古いままでも、ほかの機能は使えるので、失敗しても止めない
try {
  await replaceManual(deps, readManual());
} catch (error) {
  logger.error('使い方のページを入れ替えられなかった。API を起動し直すと、もう一度試す', { error });
}

const port = Number(process.env.API_PORT ?? 8787);
// 直に動かすとき（pnpm dev など）は .env.example の公開してある値を使うので、ほかの機械から届かないよう、この機械の中だけで待ち受ける。
// コンテナでは、ほかのコンテナから届くように deploy/Dockerfile が 0.0.0.0 を渡す。
// 空の値は、Node.js がどこからでも受け付けるので、ないものとして扱う
const hostname = process.env.API_HOST || 'localhost';

/**
 * 要求を受け取り終えるまでの時間の上限（ミリ秒）。Node の既定の 5 分では、遅い回線（10 Mbps ほど）で送る大きい動画が途中で切れる。
 * 上限いっぱいの 500 MiB（FILE_MAX_MIB_LIMIT）を 2.5 Mbps で送りきれる長さにする
 */
const REQUEST_TIMEOUT_MS = 30 * 60_000;

const server = serve(
  { fetch: app.fetch, port, hostname, serverOptions: { requestTimeout: REQUEST_TIMEOUT_MS } },
  (info) => {
    logger.info('起動した: http://localhost:{port}/api/v1', { port: info.port });
  },
) as Server;

// コンテナを止める・入れ替えるときに届く。コンテナの最初のプロセスは、自分で止まらない限り強制終了されるまで動き続けるので、
// 受けている要求に応え終えてから自分で終わる
process.once('SIGTERM', async () => {
  logger.info('SIGTERM を受けたので、受けている要求に応え終えてから止まる');
  if (await drain(server)) logger.info('止まった');
  else logger.warn('応え終えない要求が残ったので、接続を切って止まった');
  process.exit(0);
});
