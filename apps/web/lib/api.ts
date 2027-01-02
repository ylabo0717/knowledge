import type {
  adminUser,
  announcement,
  announcementSettings,
  apiToken,
  attachmentDetail,
  auditLog,
  authorCount,
  backlink,
  book,
  bookmarkItem,
  bookSummary,
  Contract,
  comment,
  commentThread,
  commonGroundItem,
  diffLine,
  draftItem,
  draftRelation,
  editorMode,
  editSuggestion,
  failedDelivery,
  feedItem,
  followedNote,
  followNews,
  introduction,
  likeState,
  linkCard,
  linkPreview,
  listedEditSuggestion,
  loginSettings,
  mailSettings,
  mailSettingsInput,
  mailTemplate,
  mailTemplateProblem,
  mailTexts,
  managedLoginSettings,
  managedMailSettings,
  managedSemanticSearchSettings,
  managedSsoSettings,
  manualEntry,
  myFollows,
  myInsights,
  newRelation,
  note,
  noteConnections,
  noteDraft,
  noteInsight,
  noteSummary,
  notification,
  notificationMails,
  openTasksNote,
  operationRequest,
  operationRequestReview,
  ownNote,
  readerSuggestion,
  review,
  revisionSummary,
  revokedToken,
  searchParaphrase,
  searchResult,
  secretScan,
  semanticIndex,
  semanticSearchSettings,
  shownNotifications,
  siteGuideSettings,
  siteSettings,
  ssoSettings,
  ssoSettingsInput,
  tagCount,
  taskAssignee,
  taskMarks,
  tokenWrite,
  tokenWritePreview,
  trashedNote,
  unseenNotifications,
  usageContent,
  usageDistribution,
  usagePeople,
  usageReading,
  usageRecordSettings,
  usageRetention,
  usageSearches,
  usageSeries,
  usageWriting,
  userProfile,
  waitingOperationRequest,
  webhook,
  yearReview,
} from '@knowledge/contract';
import { contract, WRITER_HEADER } from '@knowledge/contract';
import { createORPCClient, ORPCError } from '@orpc/client';
import type { ContractRouterClient, InferSchemaInput, InferSchemaOutput } from '@orpc/contract';
import { ResponseValidationPlugin } from '@orpc/contract/plugins';
import { OpenAPILink } from '@orpc/openapi-client/fetch';
import { isOtherUser } from './other-user';
import { beginSignInCheck, writerSignedIn } from './signed-in';
import { sendWithProgress } from './upload-request';

/**
 * 契約（@knowledge/contract）から作る API のクライアント。画面の API の呼び出しはすべてこれを通す。
 * ブラウザーからは同じオリジンの /api/v1 を呼び、proxy.ts が API サーバーへ中継する。
 */

export const API_PREFIX = '/api/v1';

/** 呼び出しごとの指定 */
interface ApiContext {
  /** ページを離れるとき（pagehide）の保存に使う */
  keepalive?: boolean;
  /** 書いた人のユーザー ID。送るときにログインしているのが別の人なら、API が断る（契約の WRITER_HEADER） */
  writer?: string;
  /** 要求の本文を送った割合（0〜1）を受け取る。ファイルのアップロードに使う */
  onUploadProgress?: (ratio: number) => void;
}

export type ApiClient = ContractRouterClient<Contract, ApiContext>;
export type AttachmentDetail = InferSchemaOutput<typeof attachmentDetail>;
export type Note = InferSchemaOutput<typeof note>;
/** 自分用のチェックの印 */
export type TaskMarks = InferSchemaOutput<typeof taskMarks>;
export type Book = InferSchemaOutput<typeof book>;
export type BookmarkItem = InferSchemaOutput<typeof bookmarkItem>;
export type BookSummary = InferSchemaOutput<typeof bookSummary>;
export type ManualEntry = InferSchemaOutput<typeof manualEntry>;
export type NoteSummary = InferSchemaOutput<typeof noteSummary>;
export type Backlink = InferSchemaOutput<typeof backlink>;
export type LinkCard = InferSchemaOutput<typeof linkCard>;
export type LinkPreview = InferSchemaOutput<typeof linkPreview>;
export type NoteConnections = InferSchemaOutput<typeof noteConnections>;
export type NoteDraft = InferSchemaOutput<typeof noteDraft>;
export type DraftRelation = InferSchemaOutput<typeof draftRelation>;
export type EditSuggestion = InferSchemaOutput<typeof editSuggestion>;
export type ListedSuggestion = InferSchemaOutput<typeof listedEditSuggestion>;
export type Review = InferSchemaOutput<typeof review>;
export type ReaderSuggestion = InferSchemaOutput<typeof readerSuggestion>;
export type NewRelation = InferSchemaInput<typeof newRelation>;
export type DraftItem = InferSchemaOutput<typeof draftItem>;
export type OpenTasksNote = InferSchemaOutput<typeof openTasksNote>;
export type TaskAssignee = InferSchemaOutput<typeof taskAssignee>;
export type OwnNote = InferSchemaOutput<typeof ownNote>;
export type LikeState = InferSchemaOutput<typeof likeState>;
export type NoteComment = InferSchemaOutput<typeof comment>;
export type CommentThread = InferSchemaOutput<typeof commentThread>;
export type SecretScan = InferSchemaOutput<typeof secretScan>;
export type Notification = InferSchemaOutput<typeof notification>;
export type FollowNews = InferSchemaOutput<typeof followNews>;
/** 画面に出したところ（見たことにする・既読にするときに送る） */
export type ShownNotifications = InferSchemaInput<typeof shownNotifications>;
export type UnseenNotifications = InferSchemaOutput<typeof unseenNotifications>;
export type NotificationMails = InferSchemaOutput<typeof notificationMails>;
export type Introduction = InferSchemaOutput<typeof introduction>;
/** 人のページの「あなたとの接点」の 1 つ */
export type CommonGroundItem = InferSchemaOutput<typeof commonGroundItem>;
/** 人のページと、ノートの「書いた人」に出す人 */
export type UserProfile = InferSchemaOutput<typeof userProfile>;
export type FeedItem = InferSchemaOutput<typeof feedItem>;
export type MyFollows = InferSchemaOutput<typeof myFollows>;
export type FollowedNote = InferSchemaOutput<typeof followedNote>;
export type SearchResult = InferSchemaOutput<typeof searchResult>;
export type SearchParaphrase = InferSchemaOutput<typeof searchParaphrase>;
export type TagCount = InferSchemaOutput<typeof tagCount>;
export type AuthorCount = InferSchemaOutput<typeof authorCount>;
export type ApiToken = InferSchemaOutput<typeof apiToken>;
export type WaitingRequest = InferSchemaOutput<typeof waitingOperationRequest>;
export type OperationRequest = InferSchemaOutput<typeof operationRequest>;
export type OperationRequestReview = InferSchemaOutput<typeof operationRequestReview>;
export type RevokedToken = InferSchemaOutput<typeof revokedToken>;
export type TokenWritePreview = InferSchemaOutput<typeof tokenWritePreview>;
export type TokenWrite = InferSchemaOutput<typeof tokenWrite>;
export type AdminUser = InferSchemaOutput<typeof adminUser>;
export type AuditLog = InferSchemaOutput<typeof auditLog>;
export type FailedDelivery = InferSchemaOutput<typeof failedDelivery>;
export type Webhook = InferSchemaOutput<typeof webhook>;
export type SemanticIndex = InferSchemaOutput<typeof semanticIndex>;
export type SiteSettings = InferSchemaOutput<typeof siteSettings>;
export type LoginSettings = InferSchemaOutput<typeof loginSettings>;
export type ManagedLoginSettings = InferSchemaOutput<typeof managedLoginSettings>;
export type MailSettings = InferSchemaOutput<typeof mailSettings>;
export type MailSettingsInput = InferSchemaInput<typeof mailSettingsInput>;
export type ManagedMailSettings = InferSchemaOutput<typeof managedMailSettings>;
export type MailTexts = InferSchemaOutput<typeof mailTexts>;
export type MailTemplate = InferSchemaOutput<typeof mailTemplate>;
export type MailTemplateProblem = InferSchemaOutput<typeof mailTemplateProblem>;
export type SsoSettings = InferSchemaOutput<typeof ssoSettings>;
export type SsoSettingsInput = InferSchemaInput<typeof ssoSettingsInput>;
export type ManagedSsoSettings = InferSchemaOutput<typeof managedSsoSettings>;
export type Announcement = InferSchemaOutput<typeof announcement>;
export type SiteGuideSettings = InferSchemaOutput<typeof siteGuideSettings>;
/** 案内の、言語ごとの本文 */
export type SiteGuideMarkdown = Omit<SiteGuideSettings, 'defaults'>;
export type AnnouncementSettings = InferSchemaOutput<typeof announcementSettings>;
export type SemanticSearchSettings = InferSchemaOutput<typeof semanticSearchSettings>;
export type ManagedSemanticSearchSettings = InferSchemaOutput<typeof managedSemanticSearchSettings>;
export type UsageRecordSettings = InferSchemaOutput<typeof usageRecordSettings>;
export type TrashedNote = InferSchemaOutput<typeof trashedNote>;
/** 自分のノート 1 つの読まれた数 */
export type NoteInsight = InferSchemaOutput<typeof noteInsight>;
export type MyInsights = InferSchemaOutput<typeof myInsights>;
export type YearReview = InferSchemaOutput<typeof yearReview>;
export type EditorMode = InferSchemaOutput<typeof editorMode>;
export type UsageSeries = InferSchemaOutput<typeof usageSeries>;
export type UsageUnit = UsageSeries['unit'];
export type UsageDistribution = InferSchemaOutput<typeof usageDistribution>;
export type UsagePeople = InferSchemaOutput<typeof usagePeople>;
export type UsageRetention = InferSchemaOutput<typeof usageRetention>;
export type UsageSearches = InferSchemaOutput<typeof usageSearches>;
export type UsageReading = InferSchemaOutput<typeof usageReading>;
export type UsageWriting = InferSchemaOutput<typeof usageWriting>;
export type UsageContent = InferSchemaOutput<typeof usageContent>;
export type RevisionSummary = InferSchemaOutput<typeof revisionSummary>;
export type DiffLine = InferSchemaOutput<typeof diffLine>;

const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/** API のエラーの本文（RFC 9457）を oRPC のエラーに戻す。title が説明、code がエラーの種類 */
function decodeProblem(
  body: unknown,
  retryAfter: string | string[] | undefined,
): ORPCError<string, unknown> | null {
  if (typeof body !== 'object' || body === null) return null;
  const { code, title, status, data } = body as Record<string, unknown>;
  if (typeof code !== 'string' || typeof title !== 'string' || typeof status !== 'number') {
    return null;
  }
  if (
    code === 'TOO_MANY_LOGIN_ATTEMPTS' &&
    typeof retryAfter === 'string' &&
    /^\d+$/.test(retryAfter)
  ) {
    const retryAt = new Date(Date.now() + Number(retryAfter) * 1000);
    if (Number.isFinite(retryAt.getTime()))
      return new ORPCError(code, { status, message: title, data: retryAt });
  }
  return new ORPCError(code, { status, message: title, data });
}

/**
 * oRPC は application/json の本文しか JSON として読まないので、problem+json を JSON として渡す。
 * 本文と状態はそのまま。API のエラーはどれも problem+json なので、ほかの形のエラーは、API の手前の中継や
 * ロードバランサーが返したもの（502・503・429 など）。英語の状態の名前しか分からないので、届かなかったときと同じ失敗にする。
 * ただし 413 は、大きさの上限で断られたと分かり、送り直しても通らないので、oRPC に渡して PAYLOAD_TOO_LARGE にする
 * （deploy/Caddyfile は 413 も problem+json で返す。自分で置いた中継やロードバランサーのため）
 */
async function fetchApi(
  request: Request,
  init: RequestInit,
  { keepalive = false, onUploadProgress }: ApiContext,
) {
  const response =
    onUploadProgress === undefined
      ? await fetch(request, { ...init, keepalive })
      : await sendWithProgress(request, onUploadProgress);
  if (!response.headers.get('content-type')?.startsWith(PROBLEM_CONTENT_TYPE)) {
    if (!response.ok && response.status !== 413) throw new Error(`HTTP ${response.status}`);
    return response;
  }
  const headers = new Headers(response.headers);
  headers.set('content-type', 'application/json');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

/**
 * url は API の /api/v1 までの URL。headers はすべての要求に付ける（サーバー側で Cookie を渡すのに使う）。
 * 応答とエラーは契約の型で確かめる。契約に定義したエラーは isDefinedError で見分けられ、data も型どおりになる
 */
export function createApiClient(
  url: string | (() => string),
  headers: Record<string, string> = {},
): ApiClient {
  const link = new OpenAPILink<ApiContext>(contract, {
    url,
    headers: ({ context: { writer } }) =>
      writer === undefined ? headers : { ...headers, [WRITER_HEADER]: writer },
    fetch: (request, init, { context }) => fetchApi(request, init, context),
    customErrorResponseBodyDecoder: (body, response) =>
      decodeProblem(body, response.headers['retry-after']),
    interceptors: [
      async ({ context: { writer }, next }) => {
        if (writer === undefined) return next();
        const check = beginSignInCheck();
        try {
          const output = await next();
          writerSignedIn(writer, true, check);
          return output;
        } catch (error) {
          if (isOtherUser(error)) writerSignedIn(writer, false, check);
          // 契約にあるそのほかのわけは、書いた人だと確かめたあとに返る
          else if (error instanceof ORPCError && error.defined && error.code !== 'UNAUTHORIZED') {
            writerSignedIn(writer, true, check);
          }
          throw error;
        }
      },
    ],
    plugins: [new ResponseValidationPlugin(contract)],
  });
  return createORPCClient(link);
}

/** ブラウザーで使うクライアント。URL は呼び出すときに決める（サーバーでの描画中は呼ばない） */
export const browserApi = createApiClient(() => `${window.location.origin}${API_PREFIX}`);
