import { contract } from '@knowledge/contract';
import {
  type ApiEntry,
  type ApiTokenRepository,
  type AttachmentRepository,
  type AuditLogRepository,
  type BookmarkRepository,
  type BookRepository,
  type CommentRepository,
  currentEmbedding,
  type EventOutbox,
  type FeedRepository,
  type FollowRepository,
  type JobMonitor,
  type LikeRepository,
  type LinkCardRepository,
  type LoginAttemptRepository,
  type LoginCodeRepository,
  type LoginEnv,
  type Mailer,
  type MailSettingsDeps,
  type ManualRepository,
  type MarkdownRenderer,
  type NoteDeps,
  type NoteViewRepository,
  type NotificationRepository,
  type ObjectStorage,
  type OperationRequestRepository,
  type OutboundPolicy,
  type PeerReviewRepository,
  type ReviewRepository,
  type SearchIndex,
  type SemanticIndex,
  type SemanticSearchSettingsDeps,
  type SessionRepository,
  type SettingGroupRepository,
  type SiteSettingsRepository,
  type SsoSettingsDeps,
  type StorageCleanupRepository,
  type SuggestionRepository,
  type UsageEventRepository,
  type UsageStatsRepository,
  type UserRepository,
  type WebhookRepository,
} from '@knowledge/core';
import { implement } from '@orpc/server';
import type { ResponseHeadersPluginContext } from '@orpc/server/plugins';
import { storableInput } from './storable-text.js';

/** REST の手続きのパスの前に付くもの */
export const API_PREFIX = '/api/v1';

/** API が使う接続口。起動時（server.ts）に本物を組み立てて渡す */
export interface AppDeps extends NoteDeps {
  markdown: MarkdownRenderer;
  /** 添付ファイルの情報。本体は storage に置く */
  attachments: AttachmentRepository;
  /** 添付ファイルの本体を置く S3 互換のストレージ */
  storage: ObjectStorage;
  /** storage の、消してよいかもしれない実体の予約。API は書くだけで、実体を消すのはジョブ処理 */
  storageCleanups: StorageCleanupRepository;
  /** 全文検索の索引。API は読むだけで、書くのはジョブ処理のイベントの配信 */
  search: SearchIndex;
  /**
   * 意味検索の索引。おすすめの検索（match が hybrid）が探し、管理者が状態を読んで隔離したノートを再実行する。
   * 節を書くのはジョブ処理
   */
  semanticIndex: SemanticIndex;
  /** 環境変数で決めた意味検索の推論サーバーと、管理画面で意味検索の設定を変えて確かめるのに使うもの */
  embeddingServer: SemanticSearchSettingsDeps['embeddingServer'];
  /** 管理画面で決めた送り先に送ってよいか */
  outbound: OutboundPolicy;
  /** 投稿された HTML を、スクリプトを動かさず、外から何も読み込まずに表示する */
  staticHtml?: boolean;
  /** イベントの配信の状態。管理者が読み、隔離したイベントを再実行する。配るのはジョブ処理 */
  outbox: Pick<EventOutbox, 'status' | 'retry' | 'oldestDueAt'>;
  /** ジョブ処理が動いているか */
  jobs: JobMonitor;
  /** フィードの項目。API は読むだけで、書くのはジョブ処理のイベントの配信 */
  feed: FeedRepository;
  likes: LikeRepository;
  /** 外のサイトのリンクのカード。API は読むだけで、書くのはジョブ処理 */
  linkCards: Pick<LinkCardRepository, 'listForNote'>;
  bookmarks: BookmarkRepository;
  /** 本。ノートを読む順に並べたもの */
  books: BookRepository;
  /** アプリの「使い方」のページ。API が起動のときに入れ替える */
  manual: ManualRepository;
  /** フォロー。本人の一覧のためだけに読み書きする */
  follows: FollowRepository;
  comments: CommentRepository;
  /** 下書きへの修正提案。出すのはトークン、下書きに入れるかを決めるのは画面のログイン */
  suggestions: SuggestionRepository;
  /** 書き手が編集画面から、自分の PC の AI に頼んだレビュー */
  reviews: ReviewRepository;
  /** 書き手が人に頼んだ、原稿の確認 */
  peerReviews: PeerReviewRepository;
  /** 自分への通知。API は読むのと、見たこと・読んだことを書くだけで、通知を作るのはジョブ処理のイベントの配信 */
  notifications: NotificationRepository;
  /** 閲覧の記録。イベントを通さず、API が要求を受けたときに書く */
  views: NoteViewRepository;
  /** 利用の記録。閲覧と同じく、API が要求を受けたときに書く */
  usage: Pick<UsageEventRepository, 'record'>;
  /** 利用の統計。管理者に見せる */
  usageStats: UsageStatsRepository;
  tokens: ApiTokenRepository;
  /** トークンからの依頼。本人が画面で確かめて実行する */
  operationRequests: OperationRequestRepository;
  users: UserRepository;
  /** 監査ログ。API は読むだけで、書くのは各接続口が自分の変更と同じトランザクションで行う */
  auditLogs: AuditLogRepository;
  /** Webhook の送り先。知らせを送るのはジョブ処理（apps/worker） */
  webhooks: Pick<WebhookRepository, 'list' | 'create' | 'delete' | 'retry' | 'rotateSecret'>;
  siteSettings: SiteSettingsRepository;
  /** 最初の管理者にする人のメールアドレス（設定 ADMIN_EMAILS） */
  adminEmails: ReadonlySet<string>;
  /** 管理画面で変えるサーバーの設定（ログインの設定など） */
  settingGroups: SettingGroupRepository;
  /** 環境変数で決めたログインの設定（LOGIN_EMAIL_DOMAINS・LOGIN_REQUIRE_APPROVAL）。管理画面の設定より優先する */
  loginEnv: LoginEnv;
  /** 画面のオリジン（設定 WEB_ORIGIN）。SSO のログインのあとに戻る先と、一時 URL の起点にする */
  webOrigin: string;
  sessions: SessionRepository;
  loginCodes: LoginCodeRepository;
  loginAttempts: LoginAttemptRepository;
  /** ログインのコードなどを、いま効いているメールの設定で送る */
  mailer: Mailer;
  /** 環境変数で決めたメールの接続先と、管理画面でメールの設定を変えて確かめるのに使うもの */
  mailServer: MailSettingsDeps['mailServer'];
  /** 環境変数で決めた SSO の ID プロバイダーと、管理画面で SSO の設定を変えて確かめるのに使うもの */
  ssoServer: SsoSettingsDeps['ssoServer'];
  /** 画面サーバーが公開ノートの本文を読むときに Bearer で送る秘密の値（WEB_READER_SECRET） */
  webReaderSecret: string;
  /** 動いているバージョン。イメージに入れた KNOWLEDGE_VERSION で、なければ dev */
  version: string;
}

/** oRPC の手続きに渡す、要求ごとの情報。resHeaders には応答に足すヘッダー（Set-Cookie）を書く */
export interface RequestContext extends ResponseHeadersPluginContext {
  /** Authorization ヘッダーの値。認証のミドルウェアだけが読む */
  authorization: string | undefined;
  /** セッションの Cookie の値 */
  session: string | undefined;
  /** ログインのコードを頼んだブラウザーの Cookie の値。ログインの手続きだけが読む */
  loginChallenge: string | undefined;
  /** 書いた人のユーザー ID（契約の WRITER_HEADER）。付いていなければ undefined */
  writer: string | undefined;
  /** 要求が来た入口。REST（/api/v1）は api、MCP（/mcp）は mcp。トークンでの取得を記録するときの経路にする */
  entry: ApiEntry;
  /** 当たった手続きのパスの型（/notes/{id} など）を、要求の記録に渡す。REST の入口だけが受け取る */
  onRoute?: (path: string) => void;
}

/**
 * 契約を実装する起点。手続きはすべてここから作る。どの手続きも、入力を検証したすぐあと（認証の前）に storableInput を通る。
 * oRPC が入力を検証する位置は、ここで足したミドルウェアの数だけ後ろへずれるので、storableInput が検証のあとになるよう 1 つ前にする
 */
export const os = implement(contract, { initialInputValidationIndex: -1 })
  .$context<RequestContext>()
  .use(storableInput);

/** いま使える意味検索。設定がなければ undefined で、おすすめの検索は全文検索だけで返す */
export async function currentSemanticSearch(deps: AppDeps) {
  const embedding = await currentEmbedding(deps);
  return embedding === null ? undefined : { index: deps.semanticIndex, ...embedding };
}
