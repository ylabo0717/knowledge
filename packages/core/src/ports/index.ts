/**
 * 外部とのやり取りの接続口（ポート）。
 * 実装（アダプター）は @knowledge/adapters などに置き、起動時に組み立てる。
 * 接続口の形はこちらの言葉で定義し、製品固有の型（SQL、OpenSearch のクエリ、S3 の型など）を漏らさない。
 */

import type { AskedFact } from '../domain/asked-fact.js';
import type {
  Attachment,
  AttachmentContent,
  AttachmentContentResult,
  AttachmentKind,
  AttachmentWriter,
  ImageContentType,
  ImageEditing,
  PreviewableContentType,
  PreviewState,
  StoredImage,
} from '../domain/attachment.js';
import type {
  AdminUserFilter,
  AdminUserSummary,
  AuditEntry,
  AuditFilter,
  AuditLogRecord,
} from '../domain/audit.js';
import type { CommentPlace, CommentQuote, StoredComment } from '../domain/comment.js';
import type { PublishedRelation } from '../domain/connection.js';
import type {
  AttachmentChunk,
  EmbeddingChunk,
  EmbeddingGeneration,
  EmbeddingModel,
  InitialBuild,
} from '../domain/embedding.js';
import type { EmbeddingServer, SemanticSearchSettings } from '../domain/embedding-server.js';
import type { DomainEvent } from '../domain/event.js';
import type { ByteSpan } from '../domain/file-body.js';
import type {
  DailyViewTotals,
  DayCount,
  NoteRollup,
  PeriodViewTotals,
} from '../domain/insights.js';
import type { LikeState } from '../domain/like.js';
import type { LinkPageFailure } from '../domain/link-card.js';
import type { Locale } from '../domain/locale.js';
import type { MailConnection, MailSettings } from '../domain/mail-server.js';
import type { MailTemplates } from '../domain/mail-template.js';
import type { ManualEntry, ManualPage, SearchableManualPage } from '../domain/manual.js';
import type {
  AuthorCount,
  AuthorType,
  Backlink,
  DraftHead,
  LinkContext,
  LinkedNote,
  LinkPreview,
  Note,
  NoteDraft,
  NoteHeading,
  NoteOwner,
  NoteSummary,
  NoteTrash,
  OutdatedState,
  OutgoingLink,
  PublicNote,
  PublishedNote,
  StatusChange,
  SuccessorError,
  TrashedNote,
  Visibility,
} from '../domain/note.js';
import type {
  InboxKind,
  MailedKind,
  MailKind,
  NotificationMails,
  NotificationTarget,
} from '../domain/notification.js';
import type {
  OperationOutcome,
  OperationRequest,
  WaitingOperationRequest,
} from '../domain/operation-request.js';
import type {
  PeerReview,
  PeerReviewAccess,
  PeerReviewState,
  ReviewManuscript,
} from '../domain/peer-review.js';
import type { NoteRelation } from '../domain/relation.js';
import type { Review, ReviewState } from '../domain/review.js';
import type {
  DiffStats,
  FeedKind,
  NewRevision,
  OpenSession,
  Revision,
  RevisionScope,
  RevisionSummary,
} from '../domain/revision.js';
import type { SearchAttachment, SearchTarget } from '../domain/search.js';
import type { LoginSession } from '../domain/session.js';
import type { SiteGuide } from '../domain/site-guide.js';
import type { ImageSize } from '../domain/size.js';
import type { ShrinkableContentType } from '../domain/small-image.js';
import type { SsoConnection, SsoSettings } from '../domain/sso-server.js';
import type {
  BodyText,
  Suggestion,
  SuggestionContent,
  SuggestionOutcome,
  SuggestionSender,
} from '../domain/suggestion.js';
import type { Tag, TagKey, TagNameCount } from '../domain/tag.js';
import type { TimeCondition } from '../domain/time-condition.js';
import type { ApiToken, ApiTokenSummary, RevokedToken, TokenScope } from '../domain/token.js';
import type { UsageEntrance, UsageEvent, VisitSource } from '../domain/usage.js';
import type {
  DayRange,
  PersonAct,
  PublishCheckOutcome,
  QuestOutcome,
  TallyMetric,
  UsageFeature,
  UsageUnit,
} from '../domain/usage-stats.js';
import type { UserRole } from '../domain/user.js';
import type { NoteView } from '../domain/view.js';
import type { Webhook, WebhookFailure, WebhookMessage } from '../domain/webhook.js';

/* ---------- API トークン ---------- */

export interface ApiTokenRepository {
  /**
   * 秘密の値（Bearer に付いてきた文字列）で探す。見つからなければ null。
   * 失効・期限切れでも保存されていれば返す（使えるかは中核が決める）
   */
  findBySecret(secret: string): Promise<ApiToken | null>;
  /**
   * トークンを保存し、ID と秘密の値（持ち主に一度だけ見せる）を返す。保存するのは秘密の値のハッシュだけ。
   * session（発行を頼んだ画面のセッションの秘密の値）が userId のものとして残っていなければ、保存せずに null。
   * 一括の失効（UserRepository の revokeAccess）と同時でも、失効したセッションで作ったトークンは残らない。
   * 保存したら、同じトランザクションで監査ログに token.issued を書く
   */
  create(
    token: {
      userId: string;
      name: string;
      scopes: TokenScope[];
      createdAt: Date;
      expiresAt: Date | null;
    },
    session: string,
  ): Promise<{ id: string; secret: string } | null>;
  /** userId のトークンのうち失効していないもの（期限切れも含む）を、作った日時の新しい順（同じなら ID の大きい順）にすべて返す */
  listActive(userId: string): Promise<ApiTokenSummary[]>;
  /** userId のトークンのうち since 以降に失効させたものを、失効した日時の新しい順（同じなら ID の大きい順）にすべて返す */
  listRevoked(userId: string, since: Date): Promise<RevokedToken[]>;
  /** userId の tokenId のトークンの名前。失効・期限切れでも返す。ないか、ほかの人のトークンか、ID の形が正しくなければ null */
  findName(userId: string, tokenId: string): Promise<string | null>;
  /**
   * userId の tokenId のトークンを at に失効させる。もう失効していれば、失効した日時を変えない。
   * userId のトークンなら（もう失効していても）true。ないか、ほかの人のトークンか、ID の形が正しくなければ false。
   * 失効させたときだけ、同じトランザクションで監査ログに token.revoked を書く
   */
  revoke(userId: string, tokenId: string, at: Date): Promise<boolean>;
  /** tokenId のトークンの最終利用を at にする。なければ何もしない */
  markUsed(tokenId: string, at: Date): Promise<void>;
  /**
   * tokenId のトークンの持ち主としてファイルをアップロードするためだけの、新しい秘密の値を作って返す。
   * 保存するのは秘密の値のハッシュだけ。トークンの秘密の値（findBySecret）としては使えない
   */
  createUploadSecret(tokenId: string, expiresAt: Date): Promise<string>;
  /**
   * アップロード用の秘密の値で、発行に使ったトークンを探す。ないか、期限（expiresAt ちょうどから使えない）が切れていれば null。
   * トークンが失効・期限切れでも返す（使えるかは中核が決める）
   */
  findByUploadSecret(secret: string, now: Date): Promise<ApiToken | null>;
  /** tokenId のトークンの持ち主として path のファイルを読むためだけの秘密の値を作って返す。アップロード用・トークンの値としては使えない */
  createDownloadSecret(tokenId: string, path: string, expiresAt: Date): Promise<string>;
  /** ダウンロード用の秘密の値で、発行に使ったトークンと、読めるパスを探す。null になる場合は findByUploadSecret と同じ */
  findByDownloadSecret(
    secret: string,
    now: Date,
  ): Promise<{ token: ApiToken; path: string } | null>;
  /** 期限が now 以前の一時 URL（アップロード用とダウンロード用）の秘密の値を消し、消した数を返す */
  deleteExpiredUrlSecrets(now: Date): Promise<number>;
}

/** トークンからの依頼の保存。ID の形が正しくなければ、ない依頼として扱う */
export interface OperationRequestRepository {
  /** 待っている依頼（state が pending）を作って返す。同じトークンの、操作と入力が同じ依頼が待っていて、期限（createdAt で比べる）も切れていなければ、作らずにそれを返す。同じトークンの依頼が（終わったものも含めて）limit 件残っていれば、作らずに null */
  create(
    request: Pick<
      OperationRequest,
      'userId' | 'operation' | 'input' | 'createdAt' | 'expiresAt'
    > & {
      tokenId: string;
    },
    limit: number,
  ): Promise<OperationRequest | null>;
  /** userId の依頼を探す。ないか、ほかの人のものなら null */
  find(userId: string, id: string): Promise<OperationRequest | null>;
  /** userId あての待っている依頼のうち、期限（now）の切れていないものを、新しい順に limit 件まで返す */
  listWaiting(userId: string, now: Date, limit: number): Promise<WaitingOperationRequest[]>;
  /** 待っている依頼を取り消し、そのあとの依頼を返す。待っていなければ、変えずにいまの依頼を返す。なければ null */
  cancel(id: string): Promise<OperationRequest | null>;
  /**
   * 待っている依頼を running にし、できたら started が true。待っていないか、期限（expiresAt ちょうどから使えない）が切れたか、
   * 依頼したトークンが失効していれば、変えずに false。request はそのあとの依頼。同時に呼んでも true は 1 回だけ。なければ null
   */
  start(id: string, now: Date): Promise<{ started: boolean; request: OperationRequest } | null>;
  /** running の依頼の結果を書く */
  finish(id: string, outcome: OperationOutcome): Promise<void>;
  /** createdAt が before 以前の依頼を消し、消した数を返す */
  deleteCreatedBefore(before: Date): Promise<number>;
}

/* ---------- ログイン ---------- */

/**
 * ログインのコードと、サーバーで発行する 1 回限りのログインのリンク。アドレスごとに最新の 1 つだけを持ち、
 * コードも、コードを頼んだブラウザーに渡す秘密の値（challenge）も、ハッシュ値だけを保存する
 */
export interface LoginCodeRepository {
  /**
   * email（normalizeEmail でまとめたもの）の新しいコード（6 桁の数字）と秘密の値を作り、前のコードと置き換えて、
   * 秘密の値とコードを返す。前のコードはもう使えない
   */
  issue(
    email: string,
    expiresAt: Date,
    /** コードが合ったら email の人につなぐ SSO の ID。省けばログインのコード */
    sso?: SsoIdentity,
  ): Promise<{ challenge: string; code: string }>;
  /** 秘密の値のコードのアドレスと、つなぐ SSO の ID（ログインのコードなら null）。ないか、期限（expiresAt ちょうどから使えない）が切れていれば null */
  find(challenge: string, now: Date): Promise<{ email: string; sso: SsoIdentity | null } | null>;
  /**
   * 秘密の値のコードが code と同じで期限が切れていなければ、コードを消してアドレスを返す。違えば消さずに null。
   * 同時に呼ばれても、1 つのコードで返すアドレスは 1 回だけ
   */
  consume(challenge: string, code: string, now: Date): Promise<string | null>;
  /**
   * email（normalizeEmail でまとめたもの）の人がコードなしでログインするためのリンクに入れる秘密の値を作って返す。
   * 前のリンクはもう使えない。コードには影響しない
   */
  issueLink(email: string, expiresAt: Date): Promise<string>;
  /** リンクの秘密の値が期限の前なら、使わずにアドレスを返す。なければ null */
  findLink(token: string, now: Date): Promise<string | null>;
  /** リンクの秘密の値が期限（expiresAt ちょうどから使えない）の前なら、消してアドレスを返す。なければ null。同時に呼ばれても、アドレスを返すのは 1 回だけ */
  consumeLink(token: string, now: Date): Promise<string | null>;
  /** 期限が now 以前のコードとリンクを消し、消したコードの数を返す */
  deleteExpired(now: Date): Promise<number>;
}

/** エディタの表示方式。source は記法を見せる、live はライブプレビュー */
export type EditorMode = 'source' | 'live';

/** 全体設定（管理画面の /admin/settings） */
export interface SiteSettings {
  /** エディタの表示方式を自分で選んでいない人（User.editorMode が null）が使う方式 */
  defaultEditorMode: EditorMode;
  /** 検索の言い換えの辞書。組ごとに、同じことを指す言い方（2 つ以上）。検索の言い換えの提案（paraphrasesOf）に使う */
  searchParaphrases: string[][];
  /** 画像でないファイルの 1 件の大きさの上限（MiB） */
  fileMaxMib: number;
  /** 1 人がアップロードして残しているファイルの大きさの合計の上限（GiB）。null なら上限なし */
  uploadQuotaGib: number | null;
  /** 本人と管理者以外にもプロフィールでメールアドレスを見せるか */
  showProfileEmail: boolean;
  /** 外のサイトのリンクをカードで見せるか。false の間は、ジョブ処理もリンク先のページを読まない */
  linkCards: boolean;
  /** カードにしないサイトのホスト（小文字の Punycode）。サブドメインも含む。ジョブ処理は、このサイトにつながない */
  linkCardExcludedHosts: string[];
  /**
   * 暦の日と、画面に出す日時の時間帯。「Asia/Tokyo」のような地域の名前。変えても、もう日ごとに残した数（閲覧・使った日・今日のメモの日）は数え直さない
   */
  timeZone: string;
}

/** 全体設定の保存 */
export interface SiteSettingsRepository {
  /** 保存した全体設定。まだ一度も保存していなければ null（中核が初期値を使う） */
  get(): Promise<SiteSettings | null>;
  /**
   * 保存した全体設定が base（まだ保存していなければ null）のままなら、settings に替え、同じトランザクションで監査ログに audit を書いて true。
   * ほかの書き込みが先に変えていれば、何も書かずに false
   */
  update(settings: SiteSettings, base: SiteSettings | null, audit: AuditEntry): Promise<boolean>;
}

/** ログインの設定 */
export interface LoginSettings {
  /** メールのコードでログインできるアドレスのドメイン（小文字。下位のドメインは含まない） */
  emailDomains: string[];
  /** 初めてログインした人を、管理者が承認するまで待たせるか */
  requireApproval: boolean;
  /** 使えないメールアドレスを断るときに、ログインの画面に添える案内。空なら添えない。ログインしていない人に見える */
  emailGuide: string;
}

/** 管理者が全員に出すお知らせ */
export interface Announcement {
  /** 掲載を終える日時（UTC）。指定しなければ取り下げるまで掲載する */
  expiresAt?: string | undefined;
  /** 文を変えたときと、期限後に再び出すときに新しくする。画面が、読む人が閉じたお知らせを見分ける */
  id: string;
  /** そのままの文。空ならお知らせを出さない */
  message: string;
}

/** だれが何をしたかの記録（利用の記録・閲覧・使った日）の残し方 */
export interface UsageRecordSettings {
  /** 検索した言葉を残すか。残さなくても、検索したこととその件数は残す */
  keepSearchWords: boolean;
  /** 残す日数。null なら期限なし */
  retentionDays: 90 | 365 | 1095 | null;
}

/** 管理画面で変えるサーバーの設定。まとまりごとに 1 つの値として読み書きする */
export interface SettingGroups {
  login: LoginSettings;
  /** sealedPassword は SecretCipher で暗号化したパスワード。認証しなければ null */
  mail: MailSettings & { sealedPassword: string | null };
  mailTemplates: MailTemplates;
  /** sealedSecret は SecretCipher で暗号化したクライアントシークレット。SSO を使わなければ null */
  sso: SsoSettings & { sealedSecret: string | null };
  semanticSearch: SemanticSearchSettings;
  announcement: Announcement;
  usageRecords: UsageRecordSettings;
  siteGuide: SiteGuide;
}

/** 保存する秘密の値（SMTP のパスワードなど）の暗号化。鍵は DB の外（環境変数）に置き、DB だけが漏れても読めないようにする */
export interface SecretCipher {
  seal(value: string): string;
  /** seal した値を戻す。別の鍵で暗号化したか、書き換えられていて読めなければ null */
  open(sealed: string): string | null;
}

/**
 * サーバーの設定の保存。環境変数で決めた値は入らない（どちらを使うかは中核が決める）。
 * API とジョブ処理を再起動しなくても効くよう、使うたびに読む
 */
export interface SettingGroupRepository {
  // update でサイト案内を保存するときは、その本文の添付の未使用日時を同じトランザクションで消す（AttachmentRepository.deleteUnused）。
  /** 保存した値。まだ一度も保存していなければ null */
  get<K extends keyof SettingGroups>(name: K): Promise<SettingGroups[K] | null>;
  /**
   * 保存した値が base（まだ保存していなければ null）のままなら、value に替え、同じトランザクションで監査ログに audit を書いて true。
   * ほかの書き込みが先に変えていれば、何も書かずに false
   */
  update<K extends keyof SettingGroups>(
    name: K,
    value: SettingGroups[K],
    base: SettingGroups[K] | null,
    audit: AuditEntry,
  ): Promise<boolean>;
}

/** ユーザー本体のうち、ログインと自分の情報（/me）で使うもの */
export interface User {
  id: string;
  handle: string;
  displayName: string;
  /** ログインに使うメールアドレス（normalizeEmail でまとめたもの）。通知の宛先にもする */
  email: string;
  role: UserRole;
  disabled: boolean;
  /** 管理者の承認を待っているか（初回の承認の設定のとき、初めてログインした人）。待っている間はログインできない */
  pending: boolean;
  /** エディタの表示方式。null なら未設定で、全体の既定値を使う */
  editorMode: EditorMode | null;
  /** 本人が選んだ表示する言語。選んでいなければ null */
  locale: Locale | null;
  /** アイコンの画像の ID（ストレージの avatars/{ID}）。上げていなければ null */
  avatarId: string | null;
  /** メールの種類ごとに、受け取るか。既定はどれも true。通知は、画面の一覧にはどちらでも出す */
  notificationMails: NotificationMails;
  /** 表示名を本人が一度でも決めたか。false なら初回の画面（/welcome）で決めてもらう */
  profileConfirmed: boolean;
  /** 「このサイトについて」を開いたか、トップの案内のカードを閉じたか。false の間、トップにカードを出す */
  siteGuideSeen: boolean;
  introduction: Introduction;
  /** 「まず読んでほしいノート」に選んだノートの ID。選んだ順。いまも見せられるかは読むときに確かめる */
  pickedNoteIds: string[];
}

/** @ユーザー名 で呼べる人 */
export interface MentionTarget {
  userId: string;
  handle: string;
  displayName: string;
}

/** 読者・共同編集者・メンションの候補。同姓同名の人を見分けるため、公開している所属も返す */
export type MentionCandidate = NoteOwner & Pick<Introduction, 'affiliation'>;

/** 本人が書いた自己紹介。人のページに出す。書いていない項目は空 */
export interface Introduction {
  /** 所属や役割 */
  affiliation: string;
  /** ひとこと */
  bio: string;
  /** 最近の興味 */
  interests: string[];
  /** 最近の興味を最後に変えた日時。興味を書いていなければ null */
  interestsUpdatedAt: Date | null;
}

/** 本人が変えられる自分の設定。書いた項目だけ変える */
export interface UserProfileChanges {
  /** 書き換える前に確認した値。比較と保存を同時に行う */
  baseDisplayName?: string;
  baseIntroduction?: Omit<Introduction, 'interestsUpdatedAt'>;
  editorMode?: EditorMode;
  locale?: Locale;
  /** 前後の空白を除いたもの。変えると profileConfirmed が true になる */
  displayName?: string;
  /** 書いた種類だけ変える */
  notificationMails?: { [K in MailKind]?: NotificationMails[K] | undefined };
  /** 3 つともまとめて書き換える。savedAt は、最近の興味が変わったときに interestsUpdatedAt にする日時 */
  introduction?: Omit<Introduction, 'interestsUpdatedAt'> & { savedAt: Date };
  /** 選び直す前の並び。表示から消えたものも含む保存先の値と違えば、何も書かずに null を返す */
  basePickedNoteIds?: string[];
  pickedNoteIds?: string[];
  siteGuideSeen?: boolean;
}

/** ID プロバイダーでの本人の ID。発行者（issuer）と、その中で変わらない ID（subject）の組で一意 */
export interface SsoIdentity {
  issuer: string;
  subject: string;
}

/** ID プロバイダーが確かめた人 */
export interface SsoAccount extends SsoIdentity {
  /** ID プロバイダーが知らせたメールアドレスそのまま。知らせなければ null */
  email: string | null;
  /** メールアドレスが本人のものだと確かめてあるか。ID プロバイダーが知らせなければ null（Entra ID など） */
  emailVerified: boolean | null;
  /** 氏名。ID プロバイダーが知らせなければ null。新しく作るユーザーの表示名の最初の値にだけ使う */
  name: string | null;
  /** ID プロバイダーが本人だと確かめた時刻（前からログインしていれば、そのときの時刻）。知らせなければ null */
  authenticatedAt: Date | null;
}

/** SSO（OpenID Connect）の ID プロバイダー */
export interface SsoProvider {
  /**
   * ログインを始める。url はブラウザーを送り出す ID プロバイダーの URL、secret は戻りを確かめる値。
   * secret は始めたブラウザーの Cookie にだけ入れ、finish に渡す。
   * confirm なら、ID プロバイダーにログイン済みでも本人だと確かめ直すよう頼む。頼みは URL に入り、ブラウザーで外せるので、
   * 確かめ直したかは finish の authenticatedAt で見る
   */
  begin(options: { confirm: boolean }): Promise<{ url: string; secret: string }>;
  /**
   * 戻りの URL のクエリ（query）を secret と ID プロバイダーで確かめ、ログインした人を返す。
   * 確かめられないとき（本人が取りやめた、ほかのブラウザーで始めた、使ったあとのコードなど）と、届かないときは投げる
   */
  finish(query: string, secret: string): Promise<SsoAccount>;
}

/** 管理画面のユーザーの一覧の条件（UserRepository の list） */
export interface AdminUserListQuery {
  text: string;
  filter: AdminUserFilter | null;
  after: Pick<AdminUserSummary, 'handle' | 'pending'> | null;
  limit: number;
}

/** 設定ごとの ID プロバイダーへの口 */
export interface SsoConnector {
  /** connection の ID プロバイダーを返す。ここではつながない */
  connect(connection: SsoConnection): SsoProvider;
  /** 実際につないで、設定が使えるかを確かめる。だめなら SsoConnectionError を投げる */
  check(connection: SsoConnection): Promise<void>;
}

export interface SignInOptions {
  pending?: boolean;
  admin?: boolean;
  sso?: SsoIdentity;
  linkConfirmedAt?: number;
  displayName?: string;
  locale?: Locale;
}

/** SSO の ID を、もういるユーザーに紐付けようとしたが、本人がその人だと確かめていない */
export class SsoLinkUnconfirmedError extends Error {
  constructor() {
    super('SSO の ID を、確かめずにいるユーザーへ紐付けられません');
  }
}

export interface UserRepository {
  /**
   * 確かめたメールアドレス（normalizeEmail でまとめたもの）の人のユーザーを返す。なければ作る。
   * 作るときのユーザー名はアドレスの @ の前（使われていれば -2、-3 と番号を付ける）。
   * 表示名は displayName で、省けばアドレスの @ の前（もういるユーザーの表示名は変えない）。
   * ユーザー名は作ったときのまま変えない。最終ログインを at にする。1 つのトランザクションで行う。
   * pending なら、作るユーザーを承認待ちにする（もういるユーザーの状態は変えない）。
   * admin なら、作るユーザーを管理者にし、監査ログに操作した人なしの user.role_changed を書く（もういるユーザーの役割は変えない）。
   * sso は SSO でログインした人の ID。紐付いたユーザーがいれば、email によらずその人を返し、いなければ email の人に紐付ける。
   * もういる人に紐付けるのは linkConfirmedAt（本人がその人だと確かめたときの accessGeneration）がいまと同じときだけで、確かめていないか、そのあとに一括で失効していれば、何も書かずに SsoLinkUnconfirmedError を投げる。
   * 新しく紐付けたときは、同じトランザクションで監査ログに user.sso_linked を書く。省けばメールのコードでのログインとして記録する。
   * locale はログインの前に選んだ言語。本人がまだ選んでいなければ残す（承認待ちで作るユーザーにも）
   */
  signIn(email: string, at: Date, options?: SignInOptions): Promise<User>;
  /**
   * email の人のアクセスを一括で失効させた回数（revokeAccess のたびに 1 増える）。いない人は 0。
   * ログインの手段を確かめる前に読んで signIn とセッションの作成に渡すと、その間に失効した手段では入れない
   */
  accessGeneration(email: string): Promise<number>;
  /** SSO の ID に紐付いたユーザーを探す。見つからなければ null */
  findBySsoIdentity(identity: SsoIdentity): Promise<User | null>;
  /** メールアドレス（normalizeEmail でまとめたもの）で探す。見つからなければ null */
  findByEmail(email: string): Promise<User | null>;
  /** 受信箱 mailbox（mailboxOf でまとめたアドレス）に届く、無効なユーザーがいるか */
  hasDisabledIn(mailbox: string): Promise<boolean>;
  /** 見つからなければ null */
  findById(id: string): Promise<User | null>;
  /** ユーザーを作った（初めてログインした）日時。id は、いるユーザーのもの */
  startedAt(id: string): Promise<Date>;
  /** ユーザー名（大文字と小文字を区別する。ノートの一覧の author と同じ）で探す。見つからなければ null */
  findByHandle(handle: string): Promise<User | null>;
  /** ユーザー名が handles のどれかとそのまま一致する有効な人を返す（無効な人と承認を待っている人は除く）。順番は決めない。handles の数に上限はない */
  findActiveByHandles(handles: string[]): Promise<MentionTarget[]>;
  /** ユーザー名が handles のどれかと同じ人（大文字と小文字を区別する）。無効になった人も返し、いない名前は飛ばす。並びは決めない */
  findByHandles(handles: string[]): Promise<NoteOwner[]>;
  /**
   * 表示名かユーザー名に text を含む有効な人を limit 人まで返す。excludeId の人は除く。text は authorSearchText でそろえたもので、空なら全員から返す。
   * 表示名と比べるときだけ、両方の空白を除く。並びは、表示名かユーザー名が text と同じ人、text で始まる人、ほかの人の順で、その中ではユーザー名の文字コードの順
   */
  searchActive(query: {
    text: string;
    excludeId: string;
    limit: number;
  }): Promise<MentionCandidate[]>;
  /**
   * アイコンの画像の ID を avatarId に替える（null なら外す）。同じトランザクションで、新しい画像の予約（StorageCleanupRepository）を消し、
   * 前の画像の予約を期限 at で書く。確認した画像 expected と違えば予約も触らず conflict。新しい画像の予約がないか回収が始まっているか、ユーザーがいなければ、何もせず false
   */
  setAvatar(
    id: string,
    avatarId: string | null,
    at: Date,
    expected: string | null,
  ): Promise<boolean | 'conflict'>;
  /** 保存先のキーが storageKey の画像を、アイコンにしている人がいるか */
  usesStorageKey(storageKey: string): Promise<boolean>;
  /** 自分の設定を変え、変えたユーザーを返す。見つからないか確認した値にも保存する値にも一致しなければ、何も変えず null */
  updateProfile(id: string, changes: UserProfileChanges): Promise<User | null>;
  /**
   * 役割を変え、変えたユーザーを返す。見つからなければ何もせず null。
   * audit.actorId があれば、操作した人がいまも有効な管理者であることを同じトランザクションで（行をロックして）確かめ、
   * 違えば何もせず 'actor_not_admin'（2 人の管理者が同時に外し合って、管理者がいなくなるのを防ぐ）。
   * 役割が変わったときだけ、同じトランザクションで監査ログに audit を書く（同じ役割なら書かない）
   */
  setRole(id: string, role: UserRole, audit: AuditEntry): Promise<User | null | 'actor_not_admin'>;
  /**
   * 承認待ちのユーザーを有効にし、変えたあとのユーザーを返す。承認待ちでなければ何もせず、いまのユーザーを返す。見つからなければ null。
   * 操作した人の確かめ方（actor_not_admin）と監査ログの書き方は setRole と同じ
   */
  approve(id: string, audit: AuditEntry): Promise<User | null | 'actor_not_admin'>;
  /** 承認待ちのユーザーを無効にする。ほかは approve と同じ */
  reject(id: string, audit: AuditEntry): Promise<User | null | 'actor_not_admin'>;
  /**
   * ユーザーを無効にするか、有効に戻し、変えたユーザーを返す。見つからなければ何もせず null。
   * 操作した人の確かめ方（actor_not_admin）と監査ログの書き方は setRole と同じ。
   * 承認待ちの人は、無効にはできるが、有効にはしない（承認は approve で行う）。
   * 有効に戻すときは、同じトランザクションでその人の画面のセッションをすべて消す（無効にする前のセッションが、また使えるようにならないため）
   */
  setDisabled(
    id: string,
    disabled: boolean,
    audit: AuditEntry,
  ): Promise<User | null | 'actor_not_admin'>;
  /**
   * ユーザーの画面のセッションと、ログインのコードとリンクをすべて消し、API トークンをすべて audit の時刻に失効させて、ユーザーを返す
   * （一時 URL は、発行に使ったトークンと一緒に使えなくなる）。あとから紐付けた SSO の ID も外す。他人が紐付けたものが残ると、
   * その人は失効のあとも入れてしまう。ユーザーを作った紐付けは残す（外すと、メールの設定がない構成で、本人も入れなくなる）。
   * accessGeneration を 1 増やし、途中のログインも終わらせない。最終ログインは変えない。
   * ユーザーの状態は変えない。見つからなければ何もせず null。
   * 操作した人の確かめ方（actor_not_admin）は setRole と同じ。監査ログは、消すものがなくても毎回書く
   */
  revokeAccess(id: string, audit: AuditEntry): Promise<User | null | 'actor_not_admin'>;
  /** 有効な管理者のメールアドレスと選んだ言語（承認を待っている人がいると知らせる宛先） */
  activeAdminContacts(): Promise<Pick<User, 'email' | 'locale'>[]>;
  /** 有効な人（無効な人と承認を待っている人を除く）全員の、メールの受け取り方。順番は決めない */
  listActiveMailChoices(): Promise<Pick<User, 'id' | 'notificationMails'>[]>;
  /**
   * 管理画面の一覧。承認待ちの人を先に、同じならユーザー名の順に、after の人より後ろを limit 件まで。無効な人も含める。
   * 表示名・ユーザー名・メールアドレスのどれかに text を含み、filter（null なら絞らない）に当てはまる人だけにする。
   * text は authorSearchText でそろえたもので、空ならだれでも含む
   */
  list(query: AdminUserListQuery): Promise<AdminUserSummary[]>;
}

/** 監査ログ（どのモジュールからも書く共通のテーブル）。書くのは各モジュールの接続口が自分の変更と同じトランザクションで行う */
export interface AuditLogRepository {
  /** 1 件書く。ほかの変更と同じトランザクションに入れる必要がない操作（閲覧など）に使う */
  add(entry: AuditEntry): Promise<void>;
  /** 新しい順（同じ日時なら ID の大きい順）に、before より前を limit 件まで */
  list(
    before: { at: Date; id: string } | null,
    limit: number,
    filter?: AuditFilter,
  ): Promise<AuditLogRecord[]>;
}

export interface SessionRepository {
  /**
   * セッションを保存し、秘密の値（Cookie に入れる）を返す。保存するのは秘密の値のハッシュだけ。
   * accessGeneration（UserRepository の同名の関数でログインの前に読んだ値）がいまと違えば、確かめた手段はもう失効しているので、作らず null
   */
  create(session: {
    userId: string;
    createdAt: Date;
    expiresAt: Date;
    confirmedAt: Date | null;
    accessGeneration: number;
  }): Promise<string | null>;
  /** 秘密の値で探す。見つからなければ null。期限切れでも保存されていれば返す（使えるかは中核が決める） */
  findBySecret(secret: string): Promise<LoginSession | null>;
  /** 秘密の値のセッションを消す。なければ何もしない */
  deleteBySecret(secret: string): Promise<void>;
  /** 期限が now 以前のセッション（もう使えないもの）を消し、消した数を返す */
  deleteExpired(now: Date): Promise<number>;
}

/** ログインの試行の回数。窓ごとに数える */
export interface LoginAttemptRepository {
  /**
   * key の試行を 1 回数え、いまの窓の回数と終わりの時刻を返す。窓がない、または終わっている（終わりが now 以前）
   * なら、回数 1、終わり expiresAt の新しい窓を始める。同時に呼ばれても数え落とさない
   */
  hit(key: string, now: Date, expiresAt: Date): Promise<{ count: number; expiresAt: Date }>;
  /** hit で数えた 1 回を取り消す。expiresAt は hit が返した窓の終わりで、その窓がもうなければ何もしない */
  undo(key: string, expiresAt: Date): Promise<void>;
  /** key の回数を消す。なければ何もしない */
  clear(key: string): Promise<void>;
  /** 終わりが now 以前の窓を消し、消した数を返す */
  deleteExpired(now: Date): Promise<number>;
}

/* ---------- ノート ---------- */

/**
 * 作った時点の版とセッションの状態。
 * - empty: タイトルも本文も空。版もセッションもない
 * - session: 人が中身を書いて作った。持ち主の編集セッションを開き、版は区切りのきっかけで作る
 * - revision: AI が中身を書いて作ったか、公開していない AI の編集があるノートを人が複製した。セッションを開かずに版 1 を作る
 */
export type NoteHistory =
  { kind: 'empty' } | { kind: 'session' } | { kind: 'revision'; revision: NewRevision };

/**
 * 作成の要求（ノートと本の作成、コメントの投稿）に付いてきた Idempotency-Key。
 * 同じ人が同じ key で送り直したら、新しく作らずに先に作ったものを返す
 */
export interface IdempotencyKey {
  /** 要求に付いてきた値。ノート・コメント・本のそれぞれで人ごとに一意で、作ったものとともに残る */
  key: string;
  /** 要求の中身の指紋。中核は中身を見ず、先の要求と同じかどうかだけを比べる */
  fingerprint: string;
}

/** 「指定した人だけ」に公開しているノートの、公開中の版のタイトルと読める人（無効になった人も入る） */
export type RestrictedNote = Pick<Note, 'id' | 'title'> & { readers: NoteOwner[] };

/** ノートの作成で書き込むものすべて。リポジトリはこれを 1 つのトランザクションで書く */
export interface NoteCreation {
  /** 持ち主が「今日のメモ」を開いた日（day.ts の暦の日） */
  dailyDate?: string;
  id: string;
  ownerId: string;
  authorType: AuthorType;
  /** 下書きのタイトル・タグ（付けた人の表記）・絵文字・AI 生成の印・本文。版を作るときはこれを写す */
  title: string;
  tags: string[];
  emoji: string | null;
  aiGenerated: boolean;
  body: string;
  visibility: Visibility;
  /** 作成日時。セッションを開くときはその開始・最終編集の時刻にもなる */
  at: Date;
  history: NoteHistory;
  /** 同じトランザクションでアウトボックスに記録するイベント */
  events: DomainEvent[];
  /** 要求に Idempotency-Key が付いていなければ null */
  idempotency: IdempotencyKey | null;
  /** 読める人として指定する人。visibility が restricted でなければ空 */
  readerIds: string[];
  /** 本文にあるファイルを書き入れた人。もとのノートがなければ作る人、あればもとのノートに書き入れた人 */
  attachmentWriters: AttachmentWriter[];
  /** もとのノートがあれば、その下書きに書いた人（持ち主も入る）。なければ空。誰が書いたかを調べられなければ、利用者でない ID を 1 つ入れて、公開のノートにだけリンクさせる。listWriters が、版を書いた人と合わせて返す */
  inheritedWriterIds: string[];
}

/**
 * 作成の結果。created の draft は、作ったのと同じトランザクションで読んだ下書き（あとからほかの画面が書いた内容は混ざらない）。
 * exists は、同じ持ち主のノートがすでにその Idempotency-Key を持っていたことで、何も書いていない。fingerprint と draft は
 * その先のノートのもので、draft はいまの下書き（作ったあとにほかの画面が書き換えていれば、その内容）。trashed は、その
 * ノートがゴミ箱にあるか
 */
export type NoteCreationResult =
  | { kind: 'daily_exists'; draft: NoteDraft }
  | { kind: 'created'; draft: NoteDraft }
  | { kind: 'exists'; fingerprint: string; draft: NoteDraft; trashed: boolean };

/** 更新のためにノートの行をロックして読み直した内容 */
export interface NoteForUpdate {
  /** ゴミ箱に入れるたびに増やし、復元後も保持する。 */
  trashGeneration: number;
  /** 本体の日付。ゴミ箱では移す前の日付を復元の照合にだけ使う。 */
  dailyDate?: string;
  ownerId: string;
  visibility: Visibility;
  /** 読める人として指定した人。visibility が restricted でなければ空 */
  readers: NoteOwner[];
  /** 共同編集者。非公開ノートでは空 */
  coEditors: NoteOwner[];
  deletedAt: Date | null;
  version: number;
  title: string;
  tags: string[];
  emoji: string | null;
  aiGenerated: boolean;
  body: string;
  relations: NoteRelation[];
  /** 最後に開いた編集の番号。閉じても保持し、次に開くときに増やす */
  sessionGeneration: number;
  /** 編集中の人のセッション。閉じていれば null */
  session: OpenSession | null;
  /** 最新の版。まだ版がなければ null */
  latestRevision: {
    id: string;
    number: number;
    body: string;
    authorType: AuthorType;
    agentRevision: number | null;
  } | null;
  /** 公開中の版。まだ公開していなければ null */
  publishedRevision: {
    id: string;
    number: number;
    title: string;
    tags: string[];
    emoji: string | null;
    aiGenerated: boolean;
    body: string;
    relations: NoteRelation[];
    authorType: AuthorType;
  } | null;
  /**
   * ほかの人に最後に見せた版。まだ見せていなければ null。
   * 見せる版は番号の順にしか増えないので、見せた版のうち番号のいちばん大きいもの
   */
  sharedRevision: { number: number; body: string } | null;
  /** このノートが最後にフィードに流れた時刻 */
  lastFeedAt: Date | null;
}

/**
 * 更新で版とセッションをどうするか。
 * - autosave: 人の自動保存。版は作らず、編集セッションを session のとおり開いたまま（なければ開き）、最終編集を at にする
 * - standalone: 人の編集と混ぜず、書いた内容を独立した版にする書き込み（AI の書き込み）。開いている人のセッションがあれば、
 *   書く前の内容で interrupted の人の版にして閉じ、書いた内容で revision を作る。セッションは閉じたままにする。
 *   下書きを最後に書いた人の種類は revision を書いた人の種類にする
 */
export type NoteUpdateHistory =
  | { kind: 'autosave'; session: Pick<OpenSession, 'editorId' | 'startedAt'> }
  | { kind: 'standalone'; interrupted: NewRevision | null; revision: NewRevision };

/**
 * ロックした行で decide が決めたことと、同じトランザクションで決めたとおりに書き終えたときの下書き（書かなければロックした行のまま）。
 * トランザクションを終えたあとに読み直すと、ほかの書き込みが挟まって、決めたときと違う下書きを返してしまう。
 * ノートがないか ID の形が正しくなければ draft は null
 */
export interface Decided<D> {
  decision: D;
  draft: NoteDraft | null;
}

/**
 * ノートの更新で書き込むものすべて。リポジトリは、ロックした行にこれを同じトランザクションで書く。
 * 書くのは下書きだけで、公開中の版・一覧や絞り込みのタグ・フィードは変えない
 */
export interface NoteUpdate {
  /** 新しいバージョン番号 */
  version: number;
  title: string;
  /** タグ（付けた人の表記、付けた順） */
  tags: string[];
  /** 絵文字。付けていなければ null */
  emoji: string | null;
  aiGenerated: boolean;
  body: string;
  /** ほかのノートとの種類のある関係（付けた順） */
  relations: NoteRelation[];
  /**
   * 本文に新しく入ったファイルを書き入れた人（listAttachmentWriters）。前の版に戻す書き込みは、戻した人が中のファイルを
   * 書き入れたわけではないので null
   */
  filesWrittenBy: string | null;
  /** 更新日時。自動保存なら最終編集の時刻にもなる */
  at: Date;
  /**
   * この更新で下書きに入れる修正提案と、入れる人。リポジトリは同じトランザクションで、案を更新の時刻と新しいバージョン番号で applied に閉じる。
   * 案がもう開いていなければ、ノートにも何も書かずに conflict を返す
   */
  applies?: { suggestionId: string; by: string } | undefined;
  history: NoteUpdateHistory;
  /** 同じトランザクションでアウトボックスに記録するイベント */
  events: DomainEvent[];
}

/** ロックした行を見て決めた、更新の扱い。write 以外は何も書かない。unchanged は書くものがない（戻す版が下書きと同じ） */
export type NoteUpdateDecision =
  | { kind: 'write'; update: NoteUpdate }
  | { kind: 'unchanged' }
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  /** ほかの人が編集している */
  | { kind: 'being_edited' }
  | { kind: 'conflict' };

/** 開いている編集セッション。区切りのジョブがロックせずに候補を選ぶのに使う */
export interface OpenSessionEntry {
  noteId: string;
  session: OpenSession;
}

/** 編集中の人のセッションを閉じるときに書くもの。本文は変えず、バージョン番号も上げない。公開中の版も変えない */
export interface SessionClosing {
  /**
   * セッションを区切った版。ロックして読み直した時点の下書きのタイトル・タグ・絵文字・AI 生成の印・本文を写す。
   * 引き継いでからまだ書いていないセッションなら null で、版を作らない
   */
  revision: NewRevision | null;
  /** 同じトランザクションで開く、引き継いだ人のセッション。閉じるだけなら null */
  next: Pick<OpenSession, 'editorId' | 'startedAt'> | null;
  /** 閉じた時刻 */
  at: Date;
  /** 同じトランザクションでアウトボックスに記録するイベント */
  events: DomainEvent[];
}

/**
 * 「公開する」で書くもの。本文は変えず、バージョン番号も上げない。リポジトリは、ロックした行にこれを同じトランザクションで書く。
 * revision があれば下書きを写して版を作ってセッションを閉じ、その版を公開中の版にする。null なら最新の版を公開中の版にする。
 * 一覧や絞り込みに使うノートのタグは、公開中の版のタグに置き換える。絵文字は版に写っているので、ここでは書かない
 */
export interface NotePublication {
  revision: NewRevision | null;
  /** 公開する版の本文を変換・無害化した HTML。公開する版に保存し、閲覧時はこれを返す */
  renderedHtml: string;
  /** 公開する本文の書き出しの平文。公開する版に保存し、内部リンクの下見に出す */
  excerpt: string;
  /**
   * 公開する本文の内部リンクのリンク先（重複なし）と、そのまわり。バックリンクに使うこのノートのリンクを、これに置き換える。
   * 公開中の版を変えるのは公開だけなので、保存したまわりはいつも公開中の版の本文のもの
   */
  links: OutgoingLink[];
  /** 公開する本文で呼んだ人（重複なし）と、呼んだ所の一文。links と同じく、このノートのものをこれに置き換える */
  mentions: NoteMention[];
  /** 公開する本文の見出し。公開する版に保存し、見出しの節を取り出すのに使う */
  headings: NoteHeading[];
  /** 公開する版をフィードに流すか */
  feedWorthy: boolean;
  /**
   * 公開する版をほかの人に見せるなら（公開ノートなら）、1 つ前に見せた版（NoteForUpdate.sharedRevision。なければ空の本文）から
   * 足した・消した文字数。リポジトリは公開する版をほかの人に見せた版にし、これを保存する。null なら見せた版にしない
   */
  share: DiffStats | null;
  /**
   * 公開と一緒に変える、だれに見せるか。リポジトリは公開と同じトランザクションで書き、外部連携向けの変更履歴（listChanges）には
   * 公開範囲の変更も書く。null なら変えない
   */
  access: NoteAccess | null;
  /** 公開と一緒に「この情報は古い」の印を外す（新しいノートの選択も忘れる）。印がなければ何も変わらない。変更履歴に残すのは公開だけ */
  clearOutdated: boolean;
  /** 公開した時刻 */
  at: Date;
  lastFeedAt: Date | null;
  /** 同じトランザクションでアウトボックスに記録するイベント */
  events: DomainEvent[];
}

/** ロックした行を見て決めた、公開の扱い。publish 以外は何も書かない。unchanged は公開するものがない（下書きが公開中の版と同じ） */
export type NotePublishDecision =
  | { kind: 'successor_replaced' }
  | { kind: 'publish'; publication: NotePublication }
  | { kind: 'unchanged' }
  /** 題・タグ・本文・関係の条件か、また読めるようになる以前の版に秘密情報があり（調べきれないときも）、公開させない */
  | { kind: 'secrets' }
  /** 本文を変換しきれず（MarkdownRenderer.render が null）、HTML を作れないので、公開させない */
  | { kind: 'too_complex' }
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  /** ほかの人が編集している */
  | { kind: 'being_edited' }
  | { kind: 'conflict' }
  /** 押した人が確かめた公開範囲か、比べた公開中の版が、いまのノートと違うので、公開させない */
  | { kind: 'target_changed' }
  /** 読める人に選んだ人の中に、いない人か有効でない人（handles）がいるので、公開させない */
  | { kind: 'user_not_found'; handles: string[] };

/** だれに見せ、だれに書かせるか */
export interface NoteAccess {
  visibility: Visibility;
  /** 読める人として指定した人の ID（重複なし）。リポジトリはこれに置き換える。visibility が restricted でなければ空 */
  readerIds: string[];
  /** 共同編集者の ID（重複なし）。リポジトリはこれに置き換える。非公開ノートでは空 */
  coEditorIds: string[];
}

/**
 * 公開範囲とゴミ箱の書き換えで書くもの。本文・バージョン番号・更新日時・編集セッション・公開中の版は変えない（ほかの人に見せた版は share のとおり）。
 * リポジトリは、ロックした行にこれを同じトランザクションで書く
 */
export interface NoteAccessChange extends NoteAccess {
  /** 復元する本体の日付。すでに別の本体があれば何も書かず target_changed にする。 */
  restoreDailyDate?: string;
  /** コメントと返信の照合を求める場合、保存時に食い違えば何も書かずに target_changed（commentsChanged）を返す */
  expectedCommentVersion?: string;
  /** 変えた日時。外部連携向けの変更履歴（listChanges）に書く */
  at: Date;
  /** ゴミ箱にあるなら、移した日時と完全に消す予定の日時。ゴミ箱になければ（戻すなら）null */
  trash: NoteTrash | null;
  /**
   * 公開中の版をここからほかの人に見せるなら（公開ノートにして、公開中の版をまだ見せていなければ）、1 つ前に見せた版
   * （NoteForUpdate.sharedRevision。なければ空の本文）から足した・消した文字数。リポジトリは公開中の版をほかの人に見せた版にし、
   * これを保存する。null なら見せた版を変えない
   */
  share: DiffStats | null;
  /** フィードに流すなら、その時刻（NoteForUpdate.lastFeedAt）。省けば変えない */
  lastFeedAt?: Date;
  /** 同じトランザクションでアウトボックスに記録するイベント */
  events: DomainEvent[];
}

/** ロックした行を見て決めた、公開範囲とゴミ箱の扱い。write 以外は何も書かない。unchanged は変えるものがない */
export type NoteAccessDecision =
  | { kind: 'write'; change: NoteAccessChange }
  | { kind: 'unchanged' }
  | { kind: 'not_found' }
  | { kind: 'forbidden' }
  /** 公開範囲か読める人を変える人が確かめた公開先が、いまのノートと違うので、変えさせない */
  | { kind: 'target_changed'; commentsChanged?: true; trashChanged?: true }
  /** 足すか、読める人に選んだ人の中に、いない人か有効でない人（handles）がいるので、変えさせない */
  | { kind: 'user_not_found'; handles: string[] }
  /** 新しく読める人に見せる公開中の版に秘密情報があるので、変えさせない */
  | { kind: 'secrets' };

/** 一覧の並び（更新日時の新しい順、同じなら ID の大きい順）の中の、1 つのノートの位置 */
export interface NoteCursor {
  updatedAt: Date;
  id: string;
}

/** 下書きの一覧の中の位置。pinnedFirst で並べたときだけ、留めたノートの組の中かを pinned に持つ */
export interface DraftCursor extends NoteCursor {
  pinned?: boolean;
}

/** ノートの ID と、公開中の版の題 */
export interface NoteRef {
  id: string;
  title: string;
}

/** ノートの一覧の絞り込み。指定しなかった条件では絞らない */
export interface NoteListQuery {
  /** 指定したノートだけ。空なら 0 件 */
  noteIds?: string[];
  /** 読む人のユーザー ID。isListedFor(ノート, readableBy) が真のノートだけを返す */
  readableBy: string;
  /** 公開したことのあるノートだけ。省けば、readableBy のまだ公開していないノートも返す */
  publishedOnly?: boolean;
  /** 公開範囲が公開のノートだけ。省けば、読む人が読める、指定した人だけのノートと本人の非公開ノートも返す */
  publicOnly?: boolean;
  /** 持ち主のユーザー名 */
  ownerHandle?: string;
  tag?: TagKey;
  /** この時刻以降（この時刻を含む）に更新したノートだけ */
  updatedSince?: Date;
  /**
   * フォロー中の一覧（listFollowedNotes）。持ち主が ownerIds のだれかか、公開中の版に tags のどれかが付いたノートだけ。
   * 両方に当たっても 1 件で、どちらも空ならどのノートも返さない
   */
  followed?: { ownerIds: string[]; tags: TagKey[] };
  /** 持ち主が authorIds のだれかか、公開中の版に tags のどれかが付いたノートと、noteIds のノートを除く。readableBy 本人のノートは除かない */
  muted?: Muted;
  /** まだ読んでいないノートだけ */
  unread?: UnreadFilter;
  /** true なら、AI 生成の印が付いたノートを除く。印は一覧に並べる見出し（NoteSummary）のもの。readableBy 本人のノートも除く */
  excludeAiGenerated?: boolean;
  /** 前のページの next。並びの中でこの位置より後ろのノートを返す */
  after?: NoteCursor;
  /** 1 ページに返す最大の件数 */
  limit: number;
}

/** 未読の絞り込み。readableBy 本人のノートと、readNoteIds のノートと、since より前に公開し、そのあと公開し直しても、読める人が増えてもいないノートを除く */
export interface UnreadFilter {
  readNoteIds: string[];
  since: Date;
}

/** 一覧の絞り込みのうち、位置と件数を除いたもの */
export type NoteListFilter = Omit<NoteListQuery, 'after' | 'limit'>;

/** ノートの ID だけを読むときの絞り込み。一覧（NoteListQuery）と同じ範囲と並びで、sharedUntil はこの時刻まで（この時刻を含む）に公開し、そのあと読める人も増えていないノートだけ */
export type NoteIdsQuery = NoteListFilter & {
  sharedUntil?: Date;
  /** 省けばすべて */
  limit?: number;
};

export interface NoteListPage {
  notes: NoteSummary[];
  /** 続きがあれば、このページの最後のノートの位置。なければ null */
  next: NoteCursor | null;
}

/**
 * 下書きを返すノートの範囲。unpublished はまだ公開していないもの、changed は公開したことのあるもののうち公開中の版と違う内容があるもの、
 * drafts はその 2 つのどちらか、public・restricted・private は公開したことのあるもののうち公開範囲がそれのもの、all はどれも。
 * ここまでは自分のノートだけで、co_editing だけは、自分が共同編集者になっているほかの人のノート（公開したかによらない）
 */
export type DraftState = 'drafts' | 'unpublished' | 'changed' | Visibility | 'all' | 'co_editing';

/** 自分のノートの数。all は unpublished・public・restricted・private の和で、changed は公開したことのあるもののうちの数 */
export interface OwnNoteCounts {
  all: number;
  unpublished: number;
  changed: number;
  public: number;
  restricted: number;
  private: number;
  /** 自分が共同編集者になっているほかの人のノートの数。all にもタグの数にも入らない */
  co_editing: number;
  /** 下書きに付いたタグの、表記ごとの数。順番は決めない */
  tags: TagNameCount[];
}

/** 下書き・本・「使い方」を言葉で探す条件（検索の索引を使わず、行をそのまま読む） */
export interface TextSearch {
  /**
   * 探す語（濁点などを 1 文字にまとめた形（NFC））。どの語も、探すところのどれかにそのまま含むものだけを返す（英字の大小と、
   * 探すところの文字が濁点を分けて書いてあるかは区別しない）。省けば絞らない
   */
  terms?: readonly string[];
  /** SearchQuery の wholeIdentifiers と同じ（true なら、語の頭と終わりの識別子を識別子全体で照合する）。省けば部分一致 */
  wholeIdentifiers?: boolean;
}

/** 自分の下書きの一覧（GET /me/drafts と GET /me/notes）の読み方。言葉は下書きの題と本文から探す */
export interface DraftListQuery extends TextSearch {
  /** このユーザーのノートだけを返す。state が co_editing なら、このユーザーが共同編集者になっているノートだけを返す */
  userId: string;
  /** どのノートを返すか。省けば drafts */
  state?: DraftState;
  /** 下書きにこのタグが付いたものだけを返す */
  tag?: TagKey;
  /** 下書きの題がこれとそのまま同じものだけを返す */
  title?: string;
  /** 自分のこの日の「今日のメモ」だけを返す */
  dailyDate?: string;
  /** 留めたノートを先に並べるか。省けば留めたかによらない */
  pinnedFirst?: boolean;
  /** 同じ pinnedFirst で読んだ前のページの next。並び（下書きを更新した日時の新しい順、同じなら ID の大きい順）の中でこの位置より後ろを返す */
  after?: DraftCursor;
  /** 1 ページに返す最大の件数 */
  limit: number;
}

export interface DraftListPage {
  /** number はノートの通し番号 */
  drafts: (NoteDraft & { number: number; dailyDate?: string })[];
  /** 続きがあれば、このページの最後の下書きの位置（updatedAt は下書きを更新した日時）。なければ null */
  next: DraftCursor | null;
}

/** 未完了タスクを探すノートの一覧（GET /me/tasks）の読み方 */
export interface TaskNoteQuery {
  /** このユーザーのノートを返す */
  userId: string;
  /** ほかの人のノートのうち、userId の人を呼んでいるかもしれないもの（TaskNote）も返すか */
  assigned: boolean;
  /** 自分のノートのうち、下書きにこのタグが付いたものだけを返す。assigned とは一緒に使わない */
  tag?: TagKey;
  /** 前のページの next。並びの中でこの位置より後ろを返す */
  after?: NoteCursor;
  limit: number;
}

/**
 * 未完了タスクを探すノート。userId の人が書けるノート（自分のものと、共同編集者になっているもの）は下書きの、
 * 読むだけのノートは公開中の版の内容を持ち、書きかけをほかの人に見せない
 */
export interface TaskNote {
  id: string;
  owner: NoteOwner;
  title: string;
  tags: string[];
  body: string;
  /** 下書きのバージョン番号。読むだけのノートでは null */
  version: number | null;
  /** ほかの人が読める公開中の版があるか */
  published: boolean;
  /** 下書きを更新した日時。読むだけのノートでは公開した日時 */
  updatedAt: Date;
}

/** ノートの公開中の版の本文 */
export interface PublishedBody {
  /** ノートの ID */
  id: string;
  /** 公開中の版の番号 */
  revision: number;
  /** Markdown の原文 */
  body: string;
  /** 公開中の版の見出し（出現順）。一致したところを含む節を決めるのに使う */
  headings: NoteHeading[];
}

/**
 * 外部連携向けの変更履歴（note_changes）の 1 行。publish は公開、visibility は公開範囲の変更とゴミ箱から戻したこと、
 * delete はゴミ箱に移したこと、status は「この情報は古い」の切り替え。seq は書いた順に増える
 */
export interface NoteChange {
  seq: number;
  noteId: string;
  kind: 'publish' | 'visibility' | 'delete' | 'status';
  at: Date;
}

/** トークンが版を書いたノート（NoteRepository.listTokenWrites）。「トークンの版」は、そのトークンが since 以降に書いた版 */
export interface TokenWrittenNote extends Pick<NoteDraft, 'updatedAt'> {
  id: string;
  /** ノートの通し番号 */
  number: number;
  /** 下書きの題 */
  title: string;
  createdByType: AuthorType;
  /** 人の編集セッションが開いているか */
  editing: boolean;
  latestRevision: number;
  /** トークンの版でない版のうち、番号のいちばん大きいもの。すべてトークンの版なら null */
  revisionBefore: number | null;
  /** revisionBefore から latestRevision までの版のどれかが、引き継ぎでほかのノートに移っているか。トークンの書き込みの前の内容がこのノートにない */
  beforeMoved: boolean;
  /** トークンの最後の版よりあとに、版を戻したか */
  restoredSince: boolean;
  /** 下書きの内容（題・タグ・絵文字・AI 生成の印・本文）が、revisionBefore の版（null なら何も書いていないノート）と同じか */
  draftAsBefore: boolean;
  /** 公開中の版。まだ公開していなければ null */
  publishedRevision: number | null;
  /** 公開中の版の内容が、draftAsBefore と同じ比べ方で同じか。まだ公開していなければ false */
  publishedAsBefore: boolean;
}

/** タグの表記ごとの数を数える範囲（countTags） */
export interface TagCountQuery {
  readableBy: string;
  /** 付けると、この人（ユーザー名）のノートだけを数える */
  author?: string;
  /** 公開範囲が公開のノートだけを数える */
  publicOnly?: boolean;
  /** 付けると、これらのタグだけを数える */
  keys?: readonly TagKey[];
}

export interface TransferPreview {
  /** 指定がなければ従来どおり全件。指定時は count・changed・books は選択分だけの数 */
  selection?:
    | {
        noteNumbers: number[];
        bookIds: string[];
        totalNotes: number;
        totalBooks: number;
      }
    | undefined;
  count: number;
  changed: number;
  books: number;
}

/** 無効の人のノートの引き継ぎ（NoteRepository の transferNotes） */
export interface NoteTransfer {
  confirmed?: { expected: TransferPreview; to: string };
  fromId: string;
  toId: string;
  audit: Omit<AuditEntry, 'detail'>;
  /** 監査ログの detail。noteIds は引き継いだノートの ID */
  detail: (noteIds: readonly string[]) => string;
}

export type NoteTransferRefusal =
  | 'book_access_denied'
  | 'transfer_changed'
  | 'actor_not_admin'
  | 'owner_not_disabled'
  | 'recipient_not_active';

export interface NoteRepository {
  // create・update・publish で本文を書き込むときは、その本文の添付の未使用日時を同じトランザクションで消す（AttachmentRepository.deleteUnused）。
  /**
   * ノートを作る。creation.idempotency の key を同じ持ち主のノートがすでに持っていれば、何も書かずに exists を返す。
   * 同じ key の作成が同時に届いても、作るのは 1 つだけ
   */
  create(creation: NoteCreation): Promise<NoteCreationResult>;
  /** 公開中の版の内容を返す。見つからないか、まだ公開していなければ null。ID の形が正しくないときも null を返す */
  findById(id: string): Promise<Note | null>;
  /** 下書きを返す。見つからなければ null。ID の形が正しくないときも null を返す */
  findDraft(id: string): Promise<NoteDraft | null>;
  /** 下書きのうち、題と、読める人を決めるものだけを返す。本文を使わない所で、長い本文を読み込まないために使う。ほかは findDraft と同じ */
  findDraftHead(id: string): Promise<DraftHead | null>;
  /** 絞り込んだノートを、更新日時の新しい順（同じなら ID の大きい順）に limit 件まで返す */
  list(query: NoteListQuery): Promise<NoteListPage>;
  /** list と同じ絞り込みと並びで、ノートの ID だけを返す */
  listIds(query: NoteIdsQuery): Promise<string[]>;
  /**
   * query.ownerId のノートのうち、ゴミ箱になく query.state に当たるもの（省けば、まだ公開していないもの（書いたものがなくても）と、
   * 公開中の版と違う内容があるもの（findDraft の hasUnpublishedChanges が真））の下書きを、下書きを更新した日時（updatedAt）の新しい順（同じなら ID の大きい順）に
   * limit 件まで返す。ほかの人のノートは返さない
   */
  listDrafts(query: DraftListQuery): Promise<DraftListPage>;
  /**
   * 本文に `[ ]` があり、ゴミ箱にないノートを、updatedAt の新しい順（同じなら ID の大きい順）に limit 件まで返す。返すのは次のもの。
   * - 自分のノート
   * - assigned なら、自分が共同編集者になっているノート（だれを呼んでいるかは見ない）
   * - assigned なら、公開中の版の本文で自分を呼んでいて、自分に並べてよい（isListedFor）ほかの人のノート
   */
  listTaskNotes(query: TaskNoteQuery): Promise<{ notes: TaskNote[]; next: NoteCursor | null }>;
  /**
   * 書き出し用の最新の下書き。持ち主が ownerId でゴミ箱にないものに限り、ids があればその中だけから返す。
   * 書き出し中に更新されても並びが変わらないように、afterId（初回は null）より大きい ID の順に limit 件まで返す
   */
  listOwnDraftsAfter(
    ownerId: string,
    afterId: string | null,
    limit: number,
    ids?: string[],
  ): Promise<NoteDraft[]>;
  /** ownerId の、「指定した人だけ」に公開しているノートのうち、ゴミ箱になく読める人がいるものを、公開した日時の新しい順（同じなら ID の大きい順）に limit 件まで返す */
  listOwnRestricted(ownerId: string, limit: number): Promise<RestrictedNote[]>;
  /** ownerId のノートのうち、ゴミ箱にないものの数。それぞれの数は listDrafts が同じ state・tag で返す件数と同じ */
  countOwn(userId: string): Promise<OwnNoteCounts>;
  /**
   * ownerId の、ゴミ箱にないノートを一覧の先頭に留める（pinned が true）か外す（false）。何度しても同じ結果になる。
   * 更新した日時もバージョン番号も変えない。当てはまるノートがなければ（ID の形が正しくないときも）false
   */
  setPinned(id: string, ownerId: string, pinned: boolean): Promise<boolean>;
  /**
   * ownerId の、ゴミ箱にないノートがコメントを受け付けるかを変える。何度しても同じ結果になる。
   * 更新した日時・バージョン番号・版・変更履歴は変えない。当てはまるノートがなければ（ID の形が正しくないときも）false
   */
  setAcceptsComments(id: string, ownerId: string, acceptsComments: boolean): Promise<boolean>;
  /**
   * ownerId の、ゴミ箱にないノートの「この情報は古い」の印を change のとおりに変え（changedStatus）、変えたあとの印を返す。
   * リンクを変えるときは、選んだ版・外す相手・持ち主が読める範囲の循環を保存と同じトランザクションで確認し、失敗したら何も書かずに理由を返す。
   * 更新した日時・バージョン番号・版・公開の状態は変えない。いまと違うときだけ書き、同じトランザクションで変更履歴と note.status_changed を残す
   * （同じ切り替えが同時に届いても 1 行だけ）。当てはまるノートがなければ（ID の形が正しくないときも）null
   */
  setStatus(
    id: string,
    ownerId: string,
    change: StatusChange,
    at: Date,
  ): Promise<OutdatedState | SuccessorError | null>;
  /** 公開中の版があり、案内元の持ち主と閲覧者がともに読める場合だけ、次の案内をたどるための情報を返す */
  findSuccessorStep(
    id: string,
    fromOwnerId: string,
    viewerId: string,
  ): Promise<
    | (Pick<NoteSummary, 'id' | 'title' | 'status'> & {
        ownerId: string;
        successorId: string | null;
      })
    | null
  >;
  /**
   * ids のノートのうち、isListedFor(ノート, readableBy) が真のものを、一覧と同じ形で返す。
   * ないノートと、readableBy に並べないノート（他人の非公開、ゴミ箱）は含めない。順番は決めない
   */
  findSummaries(ids: string[], readableBy: string): Promise<NoteSummary[]>;
  /**
   * ids のノートのうち、いまの持ち主が ownerId の人のものの ID。公開範囲やゴミ箱にあるかは問わない。ないノートと、ID の形が正しくないものは
   * 含めない。順番は決めない。通知のたびに呼ぶので、一覧の形を組み立てる findSummaries は使わない
   */
  findOwnedIds(ids: string[], ownerId: string): Promise<string[]>;
  /**
   * ids のノートのうち、公開中の版があって isListedFor(ノート, readableBy) が真のものの、一覧と同じ形の見出しと、公開中の版に保存した
   * 抜粋を返す。ないノート、まだ公開していないノート、readableBy に並べないノート（他人の非公開、ゴミ箱）と、ID の形が正しくないものは
   * 含めない。順番は決めない。内部リンクの下見、フィードの項目の書き出し、ブックマーク一覧の見出しと書き出しに使う
   */
  findLinkPreviews(ids: string[], readableBy: string): Promise<LinkPreview[]>;
  /**
   * revisionIds の版の番号を、版の ID ごとに返す。ない版と、ID の形が正しくないものは含めない。
   * 読めるかは確かめないので、ノートを読めるかは呼ぶ側がほかの口で確かめる。フィードの項目が指す版を見せるのに使う
   */
  findRevisionNumbers(revisionIds: string[]): Promise<Map<string, number>>;
  /**
   * ownerId のノートに、ほかの人に見せた版があるか。
   * いま非公開のノートとゴミ箱のノートも数え、完全に消したノートは数えない
   */
  hasSharedNotes(ownerId: string): Promise<boolean>;
  /**
   * ids のノートのうち、公開中の版があって isListedFor(ノート, readableBy) が真のものの、公開中の版の番号と本文と見出しを返す。
   * ないノート、まだ公開していないノート、readableBy に並べないノート（他人の非公開、ゴミ箱）は含めない。順番は決めない。
   * 索引が追いついていない検索の結果を、公開中の版で確かめ直すのに使う
   */
  findPublishedBodies(ids: string[], readableBy: string): Promise<PublishedBody[]>;
  /**
   * 公開範囲が公開で、公開中の版があり、ゴミ箱にないノートのうち、番号が afterNumber より大きいものを、番号の小さい順に limit 件まで返す。
   * 番号は変わらないので、最後のノートの番号を渡して続きを読む間に公開し直されたノートも抜けない
   */
  listPublicAfter(afterNumber: number, limit: number): Promise<PublicNote[]>;
  /**
   * 変更履歴を seq の順に、afterSeq より後ろから limit 件まで返す。publish は公開と同じトランザクションで、
   * visibility と delete は changeAccess と同じトランザクションで書く
   */
  listChanges(afterSeq: number | null, limit: number): Promise<NoteChange[]>;
  /** ids のノートごとの、変更履歴の最後の seq。変更のないノートは含めない */
  latestChangeSeqs(ids: string[]): Promise<Map<string, number>>;
  /** 変更履歴の最後の seq。1 行もなければ 0。これより小さい seq の行が、あとから現れることはない */
  latestChangeSeq(): Promise<number>;
  /**
   * タグの表記ごとに、isListedFor(ノート, readableBy) が真のノートのうち、公開中の版にその表記で付いたものの数を返す。
   * そういうノートが 1 つもない表記は含めない（ほかの人の非公開ノートや下書きにだけある表記を明かさない）。順番は決めない。
   */
  countTags(query: TagCountQuery): Promise<TagNameCount[]>;
  /**
   * fromOwnerId のノートから toOwnerId のノートへのリンクのうち、リンク元を公開した日時がいちばん新しいもの（同じならリンク元、リンク先の
   * ID の大きいもの）。どちらも公開範囲が公開で、公開中の版があり、ゴミ箱にないノートだけを見る。なければ null
   */
  latestPublicLink(
    fromOwnerId: string,
    toOwnerId: string,
  ): Promise<{ from: NoteRef; to: NoteRef } | null>;
  /**
   * 書いた人の候補。isListedFor(ノート, readableBy) が真のノートの持ち主のうち、無効でなく、表示名かユーザー名を
   * foldName でそろえたものが text を含む人（exact なら一致する人）を、そのノートの数（count）を添えて返す。
   * text は authorSearchText でそろえたもの。並びは count の多い順、同じならユーザー名の文字コードの順で、limit 人まで
   */
  listAuthors(query: {
    text: string;
    readableBy: string;
    limit: number;
    exact?: boolean;
  }): Promise<AuthorCount[]>;
  /**
   * 本文の内部リンクのリンク先を決め、refs と同じ順にリンク先（targetId）を付けて返す。リンク先にするのは、公開中の版があって
   * isListedFor(ノート, readableBy) が真のノートだけで、まだ公開していないノートは readableBy のものでも選ばない。見つからなければ null。
   * 題のリンクは、公開中の版の題がそのまま一致する候補が 1 件ならその ID、複数なら targetId を null にして unresolved に ambiguous を付ける。
   * ID のリンクは、その ID のノートだけを選ぶ（選べなくても、同じ題のほかのノートに切り替えない）。ID の形が正しくなければ null。
   * readableBy が null なら、だれでも読めるノート（isPublic）だけから選ぶ。
   * writers を渡せば、その全員にも並べるノートだけから選ぶ（readableBy の人にだけ読めるノートは、ないものとして扱う）
   */
  resolveLinks(
    refs: NoteLinkRef[],
    readableBy: string | null,
    writers?: string[],
  ): Promise<NoteLink[]>;
  /**
   * 公開中の版で targetId のノートへリンクしているノート（targetId 自身は除く）のうち、isListedFor(ノート, readableBy) が真のものを、
   * 一覧と同じ形・同じ並び（更新日時の新しい順、同じなら ID の大きい順）ですべて返す。リンクしているノートの公開中の版の番号と、
   * 公開したときに保存したリンクのまわり（OutgoingLink.context）を添える。ID の形が正しくなければ空
   */
  listBacklinks(targetId: string, readableBy: string): Promise<Backlink[]>;
  /**
   * sourceId のノートの公開中の版からリンクしているノート（sourceId 自身は除く）のうち、公開中の版があって isListedFor(ノート, readableBy) が
   * 真のものを、listBacklinks と同じ形・同じ並びですべて返す。revision はリンク先の公開中の版の番号で、context はリンク元（sourceId）を公開したときに
   * 保存したリンクのまわり（OutgoingLink.context）。sourceId のノートを読めるかは確かめない（中核が決める）。ID の形が正しくなければ空
   */
  listOutgoingLinks(sourceId: string, readableBy: string): Promise<LinkedNote[]>;
  /**
   * noteId のノートの公開中の版が付けている関係（outgoing、付けた順）と、ほかのノートの公開中の版が noteId に付けている関係（incoming、
   * 付けたノートの並びは listBacklinks と同じで、その中では付けた順）を、outgoing を先にすべて返す。相手（outgoing なら関係の相手、incoming なら
   * 付けたノート）は、公開中の版があって isListedFor(ノート, readableBy) が真のものだけ。revision は相手の公開中の版の番号。
   * noteId の持ち主が外した関係（setRelationHidden）も、hidden を true にして返す。
   * noteId のノートを読めるかも、根拠がいまもあるかも確かめない（中核が決める）。ID の形が正しくなければ空
   */
  listRelations(noteId: string, readableBy: string): Promise<PublishedRelation[]>;
  /**
   * ownerId の、ゴミ箱にないノート id から、ほかのノートが付けた関係 relationId を外す（hidden が true）か戻す（false）。何度しても同じ結果になる。
   * 更新した日時・バージョン番号・版は変えない。その関係が付いているかは確かめない（中核が決める）。
   * 当てはまるノートがなければ（ID の形が正しくないときも）false
   */
  setRelationHidden(
    id: string,
    ownerId: string,
    relationId: string,
    hidden: boolean,
  ): Promise<boolean>;
  /**
   * noteId のノートの公開中の版の本文で呼んだ人と、呼んだ所の一文（公開したときに保存したもの）をすべて返す。順番は決めない。
   * その人がいまも有効か、ノートを読めるかは確かめない（中核が決める）。ID の形が正しくなければ空
   */
  listMentions(noteId: string): Promise<NoteMention[]>;
  /**
   * 公開中の版の題が titles のどれかとそのまま一致し、isListedFor(ノート, readableBy) が真のノートを、同じ題がいくつあってもすべて返す。
   * まだ公開していないノートは、readableBy のものでも含めない。順番は決めない。titles の数に上限はない
   */
  findPublishedByTitles(titles: string[], readableBy: string): Promise<PublishedNote[]>;
  /**
   * targetIds のノートごとに、listBacklinks(ノート, readableBy) が返すノートの数を返す。
   * リンクしているノートのないノートと、ID の形が正しくないものは含めない
   */
  countBacklinks(targetIds: string[], readableBy: string): Promise<Map<string, number>>;
  /**
   * ownerId のノートのうち、公開したことがあってゴミ箱にないもの（公開も非公開も）を、一覧と同じ形・同じ並び
   * （公開した日時の新しい順、同じなら ID の大きい順）ですべて返す。マイページのノートごとの数字に使う
   */
  listPublished(ownerId: string): Promise<(NoteSummary & { inherited: boolean })[]>;
  /**
   * authorId が人として作った版（AI の版は除く）の数を、作った日（timeZone の暦の日。dayAt と同じ）ごとに返す。
   * since 以降に作った版だけを数え、版のない日は含めない。順番は決めない。
   * 非公開やゴミ箱のノートの版も数える（マイページの草）
   */
  countHumanRevisionsByDay(authorId: string, since: Date, timeZone: string): Promise<DayCount[]>;
  /**
   * noteId のノートの版のうち scope の範囲のものを、番号の大きい順にすべて返す。scope が shared なら、ほかの人に見せた版だけを、
   * 1 つ前に見せた版と比べた追加・削除文字数で返す（RevisionScope）。読めるかは確かめない（中核が決める）。
   * 版は編集のひとまとまりごとにしか増えないので、ページ送りはしない。ノートがないか ID の形が正しくなければ空
   */
  listRevisions(noteId: string, scope: RevisionScope): Promise<RevisionSummary[]>;
  /**
   * noteId のノートの、番号が number の版の全文。範囲と追加・削除文字数は listRevisions と同じで、scope の範囲の外の版は null。
   * 読めるかは確かめない（中核が決める）。
   * ないか、ID の形が正しくないか、number が版の番号になりえない数（1 より小さい、整数でない、大きすぎる）なら null
   */
  findRevision(
    noteId: string,
    number: number,
    scope: RevisionScope,
    withHtml?: boolean,
  ): Promise<Revision | null>;
  /**
   * noteId のノートの、番号が number の版が scope の範囲にあり、公開したことがあるか。編集の区切りでできただけの版は false。
   * 読めるかは確かめない（中核が決める）。ないか、ID の形が正しくないか、版の番号になりえない数なら false
   */
  isPublishedRevision(noteId: string, number: number, scope: RevisionScope): Promise<boolean>;
  /** ノートごとに指定した版のうち、公開してほかの人にも見せた版を持つノートの ID。現在の閲覧範囲は呼ぶ側で確かめる。 */
  sharedPublishedRevisions(versions: ReadonlyMap<string, number>): Promise<Set<string>>;
  /**
   * userId の人が書けるノート（持ち主か共同編集者。isDraftShownTo）のうち、tokenId のトークンが since 以降（null ならいつでも）に版を書いたものを、
   * そのトークンが最後に書いた日時の新しい順（同じなら ID の大きい順）にすべて返す。ID の形が正しくなければ空
   */
  listTokenWrites(userId: string, tokenId: string, since: Date | null): Promise<TokenWrittenNote[]>;
  /**
   * ファイルをアップロードした人（attachment.uploaderId）が自分で書き入れた（writtenIn）ノートのどれかが、
   * readableBy の人に見せる本文（isBodyShownTo。並ぶノートの公開中の版と、自分が書けるノートの下書き）でそのファイルを使っているか
   * （本文に /files/{ID}/ があるか。attachmentIdsIn）。添付ファイルを読めるかの判定に使う。ほかの人が ID を書き入れただけの
   * ノートは数えない（ID を知っているだけの人が、ノートに書いて読んだり公開したりできないように）。
   * 公開したノートでも、下書きにだけ書いたファイルは公開し直すまで本人と共同編集者にだけ true。ID の形が正しくなければ false。
   * 使っているファイルは、本文を書くとき（create・update・publish）に同じトランザクションで使う本文ごとに記録し、完全に消すときに消す
   */
  isAttachmentListedFor(
    attachment: Pick<Attachment, 'id' | 'uploaderId'>,
    readableBy: string,
  ): Promise<boolean>;
  /**
   * ノートの本文にファイルを書き入れた人。順番は決めない。書き入れた人は、書く前の下書きになかったファイルを本文に入れた人で、
   * 前の版に戻して入ったファイルは記録しない（戻した人が、中のファイルを見せると決めたわけではない）。
   * 本文から外しても、完全に消すまで残す。だれの記録もないファイルの扱いは writtenIn に従う。ノートがないか、ID の形が正しくなければ空
   */
  listAttachmentWriters(noteId: string): Promise<AttachmentWriter[]>;
  /** noteId のノートの版を書いた人の ID（AI の版はトークンの持ち主）。もとのノートがあれば、作るときに渡した inheritedWriterIds も入る。重なりなしで、順は決めない。ないか、ID の形が正しくなければ空 */
  listWriters(noteId: string): Promise<string[]>;
  /**
   * ids のファイルのうち、どれかのノートの下書き・公開中の版・過去の版の本文が使うもの（attachmentIdsIn）を、重なりなしで返す。
   * 使われない添付を消してよいかの判定に使う。だれのノートでも、公開範囲によらず、ゴミ箱にあっても、完全に消すまで数える
   */
  usedAttachmentIds(ids: string[]): Promise<string[]>;
  /**
   * ノートの行をロックして読み直し、decide が決めたとおりに書いて、その決定と書いたあとの下書きを返す。
   * 読むところから書くところまでを 1 つのトランザクションで行う。
   * ノートがないか ID の形が正しくなければ、decide に null を渡す
   */
  update(
    id: string,
    decide: (current: NoteForUpdate | null) => NoteUpdateDecision,
  ): Promise<Decided<NoteUpdateDecision>>;
  /** 編集セッションが開いているノートをすべて返す。ロックしないので、返したあとに閉じられていることがある */
  listOpenSessions(): Promise<OpenSessionEntry[]>;
  /**
   * ノートの行をロックして読み直し、decide が返したとおりに版を作ってセッションを閉じ（next があれば開き直し）、その決定と書いたあとの下書きを返す。
   * decide が null を返したら何も書かない。読むところから書くところまでを 1 つのトランザクションで行う。
   * ノートがないか ID の形が正しくなければ、decide に null を渡す
   */
  closeSession(
    id: string,
    decide: (current: NoteForUpdate | null) => SessionClosing | null,
  ): Promise<Decided<SessionClosing | null>>;
  /**
   * ノートの行をロックして読み直し、decide が決めたとおりに公開して、その決定と書いたあとの下書きを返す。
   * 読むところから書くところまでを 1 つのトランザクションで行う。
   * ノートがないか ID の形が正しくなければ、decide に null を渡す
   */
  publish(
    id: string,
    decide: (
      current: NoteForUpdate | null,
      outdated: { successorId: string | null } | null,
    ) => NotePublishDecision,
  ): Promise<Decided<NotePublishDecision>>;
  /**
   * ノートの行をロックして読み直し、decide が決めたとおりに公開範囲とゴミ箱を書いて、その決定と書いたあとの下書きを返す。
   * 読むところから書くところまでを 1 つのトランザクションで行う。ノートがないか ID の形が正しくなければ、decide に null を渡す
   */
  changeAccess(
    id: string,
    decide: (current: NoteForUpdate | null) => NoteAccessDecision,
  ): Promise<Decided<NoteAccessDecision>>;
  /** 移管対象だけを返す。管理者が読めないノートの題は伏せ、下書きの題は使わない */
  transferPreview(
    fromId: string,
    viewerId: string,
  ): Promise<
    TransferPreview & {
      notes: { number: number; title: string | null; changed: boolean }[];
      publicBooks: { id: string; title: string }[];
    }
  >;
  /**
   * 無効の人 fromId のノートのうち、公開したことがあり、非公開でもゴミ箱のものでもないもの（ほかの人が読んでいるもの）の持ち主を toId の人に替え、数を返す。
   * toId の人は、読める人と共同編集者の一覧から外す（持ち主はどちらにも入らないため）。先頭に留めた印は前の持ち主のものなので外す。
   * 前の持ち主が外した、ほかのノートからの関係は、引き継いだとたんに読者にまた見えないよう、外したままにする。
   * 公開していない変更、ほかの人に見せていない版、それをもとにした修正提案とレビューは引き継がず、fromId の人の未公開のノートに移す（公開していない変更がなければ、もとにした下書きがもうないので、修正提案と、いまの本文と違う原稿で頼んだレビューは消す）。toId の人がもとから共同編集者なら移さず、開いている編集セッションもその人のまま残す。
   * 版を書いた人と、本文にファイルを書き入れた人は変えない。
   * 1 つのトランザクションで行い、1 件でも替えたら、ノートごとに変更履歴（visibility）と note.owner_changed を、全体で監査ログに detail の内容を書く。
   * confirmed があれば選択したノートと公開中の本だけを同時に移し、本の ID は別の監査ログに残す。件数の違いは transfer_changed、目次を渡せないときは book_access_denied とし、どちらも何も書かない。
   * 替えられるのは、audit の actorId がいまも有効な管理者で、fromId の人が無効で、toId の人が有効なときだけ。違えば何もせず、そのわけを返す
   */
  transferNotes(transfer: NoteTransfer): Promise<number | NoteTransferRefusal>;
  /**
   * ownerId のノートのうちゴミ箱にあるものを、移した日時の新しい順（同じなら ID の大きい順）にすべて返す。
   * 件数に上限はないが、返すのは題などの短い項目だけなので、ページ送りはしない（本文は draftBodyStarts で分けて読む）
   */
  listTrash(ownerId: string): Promise<TrashedNote[]>;
  /**
   * 下書きの本文の先頭 length 文字（ID ごと）。入るのは、userId の人のノート（ゴミ箱も含む）と、共同編集者として下書きを読めるノートだけ。
   * 一覧を読んだあとに共同編集者から外れた人には、そのあとの下書きを見せない
   */
  draftBodyStarts(
    userId: string,
    ids: readonly string[],
    length: number,
  ): Promise<Map<string, string>>;
  /**
   * 完全に消す予定の日時が now 以前のゴミ箱のノートを、版・タグ・そのノートから出ているリンクとともに消し、消した数を返す。
   * ほかのノートからそのノートへのリンクは残し、リンク先を空（未作成のノートへのリンクと同じ）にする。
   * 消すノートは行をロックしてから選ぶので、同時に戻されたノートは消さない。
   * 消したノートごとに eventsFor(ノートの ID) のイベントを、同じトランザクションでアウトボックスに記録する
   */
  purgeTrashed(now: Date, eventsFor: (noteId: string) => DomainEvent[]): Promise<number>;
  /**
   * ownerId のゴミ箱にあるノートを 1 件だけ、完全に消す予定の日時を待たずに消す。消し方・ロック・イベントは purgeTrashed と同じ。
   * 当てはまるノートがなければ（ほかの人のノート、ゴミ箱にない、もう消えた、ID の形が正しくないとき）何もせず false
   */
  purgeTrashedNote(
    id: string,
    ownerId: string,
    eventsFor: (noteId: string) => DomainEvent[],
    trashGeneration: number,
  ): Promise<boolean | 'conflict'>;
}

/**
 * 本文の内部リンク。[[タイトル]] は題（前後の空白を除いたもの）でノートを指し、
 * #番号 はノートの通し番号（NoteSummary.number）で指し、
 * 行き先がノートの URL（/notes/{ID}）のリンク（書く画面の補完が入れる [表示名](/notes/{ID}) など）は ID でノートを指す
 */
export type NoteLinkRef =
  | { kind: 'title'; title: string }
  | { kind: 'number'; number: number }
  | { kind: 'id'; id: string };

/** 内部リンクと、リンク先に決めたノートの ID（NoteRepository.resolveLinks）。見つからなければ（読めない・まだない）null */
export type NoteLink = NoteLinkRef &
  (
    | { targetId: string | null; unresolved?: never }
    | { kind: 'title'; targetId: null; unresolved: 'ambiguous' | 'unavailable' }
  );

export interface RenderedMarkdown {
  html: string;
  /** 本文の内部リンク（重複なし）と、resolve が決めたリンク先。コードの中に書いたものは含めない */
  links: NoteLink[];
  /** 原文に書いた見出し（出現順） */
  headings: NoteHeading[];
  /** 本文の書き出しの平文。見出し・コード・画像・カードを除き、空白をつめて 100 文字ほどまで */
  excerpt: string;
  /** HTML のノートへのリンクのリンク先 ID ごとに、本文で最初に出てくるリンクのまわり */
  linkContexts: ReadonlyMap<string, LinkContext>;
  /** 本文の @ユーザー名 のうち、resolve で見つかった人（重複なし、出現順）。links には入れない */
  mentions: NoteMention[];
}

/** 本文で呼んだ人（メンション） */
export interface NoteMention {
  userId: string;
  /** その人を最初に呼んだ所の一文。リンクのまわり（LinkContext の sentence）と同じ決まりで、その人を呼ぶだけの行と、見出しの中では空 */
  sentence: string;
}

/** 本文に書かれた参照の行き先を決める口。変換の前に、本文にあるものだけを 1 回ずつ尋ねる */
export interface RenderResolvers {
  /** 変換を頼んだ人の ID。1 人が重い本文をいくつも頼んでも、ほかの人の変換を待たせないために使う。サーバーが自分で使う変換なら null */
  requestedBy: string | null;
  previous?: () => Promise<Pick<Note, 'body' | 'renderedHtml'> | null>;
  /** 内部リンクのリンク先のノート */
  links(refs: NoteLinkRef[]): Promise<NoteLink[]>;
  /** @ユーザー名 で呼んだ人。handles は小文字にしたもので、コードの中やメールアドレスのものも混ざる。見つかった人だけを返す */
  mentions(handles: string[]): Promise<MentionTarget[]>;
  /** 本文に書いたファイルの種類と、画像と図の縦横。ids はコードの中のものも混ざる。書く人がアップロードしたものだけを返す */
  files(ids: string[]): Promise<BodyFile[]>;
}

/**
 * Markdown を HTML に変換・無害化し、リンクと見出しを取り出す。公開するとき、書く画面のプレビュー、コメントを書くときに呼ぶ。
 * resolve の links は本文に内部リンクがあるときだけ、変換の前に 1 回呼び、返ったリンク先を HTML と links の両方に使う。
 * [[タイトル]] はリンク先のノート ID へのリンク（/notes/{id}）にする。複数候補や引き継げないリンクは文字だけにし、未作成なら新規作成へのリンクにする。
 * #番号 はリンク先のノート ID へのリンクにし、なければリンクにせず書いたままにする。
 * ID のリンクは、リンク先が決まらなくても書いたままのリンクにする。
 * resolve の mentions も本文に @ユーザー名 があるときだけ 1 回呼び、見つかった人のページ（/users/{ユーザー名}）へのリンクにして mentions に返す。
 * 見つからなければリンクにせず書いたままにする。
 * resolve の files も本文にファイルの URL があるときだけ 1 回呼び、画像に縦横を書き（画像が届く前に場所を空けるため）、
 * 画像の書き方をした画像でないファイルを、画面が埋める埋め込みの印にする。返らなかったファイルは、縦横を書かず、画像かどうかを名前で決める。
 * 本文によっては変換に長くかかるので、時間の上限までに変換しきれないか、入れ子が深すぎるか、メモリーを使いすぎるか、HTML が大きくなりすぎて変換できなければ null を返す
 */
export interface MarkdownRenderer {
  render(
    markdown: string,
    resolve: RenderResolvers,
    options?: RenderOptions,
  ): Promise<RenderedMarkdown | null>;
  /**
   * 本文の段落と、文字のまま画面に出る所と、画面に出る文字を、render と同じ読み方で返す（原文の順）。
   * requestedBy は頼んだ人の ID で、render の RenderResolvers と同じく順番に使う。変換しきれなければ、render と同じく null
   */
  textBlocks(markdown: string, requestedBy: string): Promise<BodyText | null>;
}

export interface RenderOptions {
  /**
   * HTML の id（見出し・脚注・図）と、それを指すページの中のリンクと読み上げの結び付けの前に付ける文字。
   * ノートの本文と同じページに並べるコメントで、id を重ねないために使う。headings と linkContexts のアンカーには付けない
   */
  idPrefix?: string;
}

/* ---------- 修正提案 ---------- */

/** 修正提案を足すか閉じるときに、ロックした行で読んだノート */
export type NoteForSuggestion = Pick<
  NoteForUpdate,
  'ownerId' | 'visibility' | 'readers' | 'coEditors' | 'deletedAt' | 'version'
> & {
  /** 公開中の版の番号。まだ公開していなければ null */
  publishedRevision: number | null;
  acceptsComments: boolean;
};

/** 新しい修正提案。名前は、出した側（sender）から決まる */
export type NewSuggestion = Pick<
  Suggestion,
  'id' | 'reason' | 'category' | 'priority' | 'evidence' | 'createdAt'
> & {
  sender:
    | (Extract<SuggestionSender, { kind: 'token' }> & { baseVersion: number })
    | (Extract<SuggestionSender, { kind: 'reader' }> & { revision: number })
    | (Extract<SuggestionSender, { kind: 'review' }> & { baseVersion: number })
    /** tokenId は、本人がトークンでつないだ AI から送ったときのもの。画面から送ったなら null */
    | (Extract<SuggestionSender, { kind: 'peer' }> & {
        baseVersion: number;
        tokenId: string | null;
      });
};

/** 修正提案を足すかを決めるための、そのノートにもうある案 */
export interface ExistingSuggestions {
  /** 中身（種類・指す所・替える文）がすべて同じ案。出した側と状態は問わない。関係の案は、相手の版（revision）が違っても同じとみなす */
  same: Suggestion[];
  /** 開いている案のすべて。出した側は問わない */
  open: Suggestion[];
}

/**
 * 下書きへの修正提案の保存。ID の形が正しくなければ、ない案として扱う。
 * applied に閉じるのは、下書きと同じトランザクションで書くため、NoteRepository の update（NoteUpdate の applies）だけ
 */
export interface SuggestionRepository {
  /**
   * ノートの行をロックし、そのノート（なければ null）と、もうある案を渡して decide に決めさせる。
   * NewSuggestion なら content の案を足して返し、ほかなら何も書かずにそれを返す。同じノートの案と下書きの書き込みは 1 件ずつ進む
   */
  create<R extends { kind: string }>(
    noteId: string,
    content: SuggestionContent,
    decide: (note: NoteForSuggestion | null, existing: ExistingSuggestions) => NewSuggestion | R,
  ): Promise<Suggestion | R>;
  /**
   * ノートの行をロックし、そのノートと案（なければ null）を渡して decide に決めさせる。
   * 閉じ方を返したら案を閉じて返し、ほかなら何も書かずにそれを返す。閉じるのは開いている案だけにする（decide が確かめる）
   */
  close<R extends { kind: string }>(
    noteId: string,
    id: string,
    decide: (
      note: NoteForSuggestion | null,
      suggestion: Suggestion | null,
    ) => SuggestionClosing | R,
  ): Promise<Suggestion | R>;
  find(noteId: string, id: string): Promise<Suggestion | null>;
  /** ID の案の、いまの状態だけを、順を決めずに返す。ないものは除く */
  findStatuses(ids: string[]): Promise<Pick<Suggestion, 'id' | 'status'>[]>;
  /** ノートの開いている案を、足した順にすべて返す。sender を渡すと、その側が出したものだけ */
  listOpen(noteId: string, sender: SuggestionSender | null): Promise<Suggestion[]>;
  /** listOpen のうちの、本文の案（修正と指摘）の数 */
  countOpenTexts(noteId: string, sender: SuggestionSender | null): Promise<number>;
  /** ノートの開いている案のうち、原稿の確認を頼んだ人が返したものの数を、依頼の ID ごとに返す。1 件もない依頼は入れない */
  countOpenByPeerReview(noteId: string): Promise<Map<string, number>>;
  /** ノートの閉じた案を、閉じた日時の新しい順（同じなら ID の大きい順）に limit 件まで返す。sender は listOpen と同じ */
  listClosed(noteId: string, sender: SuggestionSender | null, limit: number): Promise<Suggestion[]>;
  /** noteId の案をすべて消す（ノートを完全に消したとき）。なければ何もしない */
  removeAll(noteId: string): Promise<void>;
}

/** 修正提案の、下書きに入れない閉じ方 */
export interface SuggestionClosing {
  outcome: Exclude<SuggestionOutcome, 'applied'>;
  /** 出した側への返事。declined のほかは null */
  reply: string | null;
  by: string;
  at: Date;
}

/* ---------- レビューの依頼 ---------- */

/** 新しい依頼。body は、頼んだときの下書きの本文の写し */
export type NewReview = Omit<Review, 'noteId' | 'state'> & { body: string };

/** 秘密の値で見つけた依頼 */
export interface GrantedReview {
  review: Review;
  /** 頼んだときの本文の写し。running でなければ null */
  body: string | null;
  /** 頼んだ人が無効になっている */
  requesterDisabled: boolean;
}

/** 依頼を終えるときに、ロックした行で読んだもの */
export interface LockedReview {
  note: NoteForSuggestion | null;
  review: Review | null;
  /** 預けようとしている案の順に、中身が同じ、もうある案 */
  same: Suggestion[][];
  /** 開いている案のすべて。出した側は問わない */
  open: Suggestion[];
}

/** 依頼の終え方と、一緒に預ける案 */
export interface ReviewFinish {
  state: Extract<ReviewState, { kind: 'done' | 'failed' }>;
  suggestions: (NewSuggestion & Pick<Suggestion, 'content'>)[];
}

/**
 * 編集画面から頼んだレビュー。ID の形が正しくなければ、ない依頼として扱う。本文の写しは running の間だけ持ち、ほかの状態にするのと同じ更新で消す。
 * 秘密の値は、そのハッシュだけを保存する
 */
export interface ReviewRepository {
  /**
   * ノートの行をロックし、そのノート（なければ null）を渡して decide に決めさせる。NewReview なら、同じ人がこのノートで頼んで running のままの依頼を
   * 取り消してから足し、依頼と秘密の値（一度だけ渡す）を返す。ほかなら何も書かずにそれを返す
   */
  start<R extends { kind: string }>(
    noteId: string,
    decide: (note: NoteForSuggestion | null) => NewReview | R,
  ): Promise<{ review: Review; secret: string } | R>;
  /** requesterId がこのノートで頼んだ、いちばん新しい依頼 */
  findLatest(noteId: string, requesterId: string): Promise<Review | null>;
  /** requesterId がこのノートで頼んだ依頼を、running で期限が切れていなければ取り消す。取り消せたかによらず、いまの依頼を返す。なければ null */
  cancel(noteId: string, requesterId: string, id: string, at: Date): Promise<Review | null>;
  /** 秘密の値（Bearer に付いてきた文字列）で探す。終わった依頼と、期限の切れた依頼も返す（使えるかは中核が決める） */
  findBySecret(secret: string): Promise<GrantedReview | null>;
  /**
   * ノートの行、依頼の行の順にロックし、読んだもの（same は contents の順）を渡して decide に決めさせる。
   * ReviewFinish なら、案を足して依頼を終え、その依頼を返す。ほかなら何も書かずにそれを返す。
   * 終えるのは running の依頼だけにする（decide が確かめる）
   */
  finish<R extends { kind: string }>(
    review: Pick<Review, 'id' | 'noteId'>,
    contents: readonly SuggestionContent[],
    decide: (locked: LockedReview) => ReviewFinish | R,
  ): Promise<Review | R>;
  /**
   * 期限が切れて REVIEW_KEEP_EXPIRED_MS たった、running のままの依頼を、本文の写しと秘密の値ごと消し、その数を返す。同じ人がそのノートで前に頼んだものも消す
   * （残すと、findLatest が前の依頼の結果を、いちばん新しいものとして返す）
   */
  deleteExpired(now: Date): Promise<number>;
  /** noteId の依頼をすべて消す（ノートを完全に消したとき）。なければ何もしない */
  removeAll(noteId: string): Promise<void>;
}

/* ---------- 原稿の確認の依頼 ---------- */

/** 依頼と、それを見せてよいか（canReadPeerReview）を決める、いまのノート */
export interface PeerReviewInNote<R extends PeerReviewAccess = PeerReview> {
  review: R;
  note: Pick<NoteForSuggestion, 'ownerId' | 'deletedAt'>;
}

/** 頼まれた人の一覧に出す依頼。title は原稿の題 */
export interface ReceivedPeerReview extends PeerReviewInNote {
  title: string;
}

/** 新しい依頼。1 回に頼んだ人の分をまとめて足す */
export interface NewPeerReviews {
  manuscript: Omit<ReviewManuscript, 'noteId'> & {
    /** 本文が使うファイルのうち、原稿を読む人に見せるもの */
    attachmentIds: string[];
  };
  ownerId: string;
  message: string | null;
  /** 頼んだ日時 */
  createdAt: Date;
  /** 頼む人ごとの、依頼の ID */
  reviewers: { id: string; userId: string }[];
}

/** 案を返すときに、ロックした行で読んだもの */
export interface LockedPeerReview extends ExistingSuggestions {
  note: NoteForSuggestion | null;
  review: PeerReview | null;
}

/**
 * 原稿の確認の依頼。ID の形が正しくなければ、ない依頼として扱う。原稿は足すだけで、書き換えない。
 * 書き込みはどれも、ノートの行、依頼の行の順にロックする（修正提案と同じ）ので、同じノートの書き込みは 1 件ずつ進む。
 * 依頼を見せてよいかは中核が決めるので、読む口は、listReceived のほかは、読めない依頼もそのまま返す
 */
export interface PeerReviewRepository {
  /**
   * ノートの行をロックし、そのノート（なければ null）と、取り消していない依頼を渡して decide に決めさせる。
   * NewPeerReviews なら、原稿と依頼を足し、足した依頼を、順を決めずに返す。
   * ほかなら何も書かずにそれを返す。足した依頼ごとに peer_review.requested を、同じトランザクションで記録する
   */
  create<R extends { kind: string }>(
    noteId: string,
    decide: (note: NoteForSuggestion | null, active: PeerReview[]) => NewPeerReviews | R,
  ): Promise<{ added: PeerReview[] } | R>;
  /**
   * ノートと依頼（なければ null）の行をロックして渡し、decide に決めさせる。state を返したら依頼をその状態にして返し、ほかなら何も書かずにそれを返す。
   * confirmed にしたら、peer_review.confirmed を同じトランザクションで記録する。いまと同じ状態にはしない（decide が確かめる）
   */
  settle<R extends { kind: string }>(
    noteId: string,
    id: string,
    decide: (
      note: NoteForSuggestion | null,
      review: PeerReview | null,
    ) => { state: PeerReviewState } | R,
  ): Promise<PeerReview | R>;
  /** ノートと依頼の行をロックし、もうある案と一緒に渡して decide に決めさせる。NewSuggestion なら content の案を足して返し、ほかなら何も書かずにそれを返す */
  suggest<R extends { kind: string }>(
    noteId: string,
    id: string,
    content: SuggestionContent,
    decide: (locked: LockedPeerReview) => NewSuggestion | R,
  ): Promise<Suggestion | R>;
  find(id: string): Promise<PeerReviewInNote | null>;
  findManuscript(id: string): Promise<ReviewManuscript | null>;
  /**
   * ownerId の人がこのノートで頼んだ依頼を、取り消していないものから、それぞれ頼んだ日時の新しい順（同じなら ID の大きい順）に limit 件まで。
   * changed は、原稿といまの下書きが違うか（sameManuscript の逆）
   */
  listForNote(
    noteId: string,
    ownerId: string,
    limit: number,
  ): Promise<{ review: PeerReview; changed: boolean }[]>;
  /**
   * reviewerId の人が頼まれて、いま読める（canReadPeerReview）依頼を、確認を待っているものをすべて、続けて確認済みのものを confirmedLimit 件まで。
   * それぞれ頼まれた日時の新しい順（同じなら ID の大きい順）。読めないものは、件数に入れると読めるものを押し出すので、ここでも除く
   */
  listReceived(reviewerId: string, confirmedLimit: number): Promise<ReceivedPeerReview[]>;
  /** reviewerId の人がこのノートで頼まれて、取り消されていない依頼のすべてを、頼まれた日時の新しい順（同じなら ID の大きい順）に */
  listReceivedInNote(reviewerId: string, noteId: string): Promise<ReceivedPeerReview[]>;
  /** reviewerId の人が頼まれて、取り消されていない依頼のうち、原稿を読む人にこのファイルを見せるもの */
  listSharing(
    attachmentId: string,
    reviewerId: string,
  ): Promise<PeerReviewInNote<PeerReviewAccess>[]>;
  /** attachmentIds のうち、どれかの原稿と一緒に見せるもの。取り消した依頼の原稿も、差分で書き手が読むので数える */
  usedAttachmentIds(attachmentIds: string[]): Promise<string[]>;
  /** noteId の依頼と原稿をすべて消す（ノートを完全に消したとき）。なければ何もしない */
  removeAll(noteId: string): Promise<void>;
}

/* ---------- 使い方 ---------- */

/** アプリの「使い方」（/help）のページ。正本は Git のファイルで、ここには変換した結果だけを持つ */
export interface ManualRepository {
  /** すべてのページを pages に入れ替える。並べる順も pages の順にする。同時に呼ばれたら、あとから呼ばれたほうのページだけが残る */
  replaceAll(pages: SearchableManualPage[]): Promise<void>;
  /** その言語のページを、並べる順に返す。search に語を渡すと、どの語も題か本文に含むページだけにし、どの語も題に含むものを先にする */
  list(locale: Locale, search?: TextSearch): Promise<ManualEntry[]>;
  find(locale: Locale, slug: string): Promise<ManualPage | null>;
}

/* ---------- 検索 ---------- */

/** 全文検索の索引に入れるノートの内容。検索のモジュールが、ノートのモジュールから読んだ公開中の版で作る */
export interface SearchDocument {
  noteId: string;
  ownerId: string;
  visibility: Visibility;
  /** 持ち主のほかに、restricted でも読める人（読める人として指定した人と共同編集者）の ID */
  readerIds: string[];
  title: string;
  /** Markdown の原文 */
  body: string;
  /** 本文の見出し（出現順）。検索の結果に、一致したところを含む節を添えるのに使う */
  headings: NoteHeading[];
  /** 絞り込みに使う、公開中の版のタグの鍵 */
  tagKeys: TagKey[];
  /** 索引に入れた公開中の版の番号 */
  revision: number;
  updatedAt: Date;
  /** 書いた人が「この情報は古い」としたか。relevance の並びで、同じ合い方のノートの後ろにする */
  outdated: boolean;
  /** 公開中の版に AI 生成の印が付いているか。絞り込みに使う */
  aiGenerated: boolean;
  /**
   * 公開中の版の本文が使う、中身を読む種類の添付ファイルのうち、アップロードした人が自分で書き入れたものの ID（本文に出てくる順）。
   * target が withAttachments の検索で、この添付ファイルの名前・文字でも探す。ほかの人がアップロードしたファイル（再利用）は入れない
   */
  attachmentIds: string[];
  /** 題か、本文の読む画面に出るところにあるエラーコードの鍵（errorCodeKeysIn）。つながりの、同じコードのあるノートを引くのに使う */
  errorCodes: string[];
}

/**
 * 検索の並び。relevance（一致順）はすべての語をタイトルに含むものが先、同じなら書いた人が古いとしていないものが先、それも同じなら更新日時の新しい順。
 * updated（更新順）はタイトルに含むかと古いかによらず更新日時の新しい順。どちらも同じなら ID の大きい順
 */
export type SearchSort = 'relevance' | 'updated';

/**
 * 検索の並び（SearchSort）の中の、1 つのノートの位置。タイトルに含むかは探す語で決まるので、同じ語・同じ並びの検索の続きにだけ使える
 */
export interface SearchCursor {
  /** relevance なら、すべての語をタイトルに含むか。updated では並びに使わず、いつも false */
  titleMatch: boolean;
  /** relevance なら、書いた人が古いとしたか。updated では並びに使わず、いつも false */
  outdated: boolean;
  updatedAt: Date;
  id: string;
}

/** 検索の絞り込み。全文検索の索引にある公開範囲・持ち主・タグ・更新日時・AI 生成の印で絞る。指定しなかった絞り込みでは絞らない */
export interface SearchFilter {
  /** 読む人のユーザー ID。索引の上で、公開か、readableBy が持ち主か指定された人のノートだけを返す */
  readableBy: string;
  /** 持ち主のユーザー名 */
  ownerHandle?: string;
  tag?: TagKey;
  /** 更新日時がこの時刻以降（この時刻を含む）のノートだけを返す */
  updatedSince?: Date;
  /** 渡せば、この ID のノートの中からだけ探す（空なら何も返さない）。ページを切る前に絞るので、続きも同じ中から返す */
  noteIds?: string[];
  /** true なら、AI 生成の印が付いたノートを除く。readableBy 本人のノートも除く */
  excludeAiGenerated?: boolean;
}

/** 全文検索の条件 */
export interface SearchQuery extends SearchFilter {
  /**
   * 探す語（1 つ以上）。どの語もタイトルか本文にそのまま含むノートを返す（語ごとにタイトルと本文のどちらでもよい）。
   * 英字の大文字と小文字は区別しない。索引に入れる文字と同じく、濁点などを 1 文字にまとめた形（NFC）で渡す
   */
  terms: string[];
  /** 語を探すところ。title なら、どの語もタイトルにあるノートだけを返す（本文では探さない） */
  target: SearchTarget;
  /**
   * true なら、語の頭と終わりの識別子（ERR_42・v1.2 など）を識別子全体で照合する（ERR_42 は ERR_420・ERR_42A に一致しない。
   * 中核の wholeTermPattern）。おすすめとすべての語の検索（match が hybrid・all）で使う。省けば部分一致
   */
  wholeIdentifiers?: boolean;
  sort: SearchSort;
  /** 前のページの next。並びの中でこの位置より後ろのノートを返す */
  after?: SearchCursor;
  /** 1 ページに返す最大の件数 */
  limit: number;
}

/** 検索に一致したノート。中身は索引に入れたときのもの */
export interface SearchHit {
  noteId: string;
  revision: number;
  /** Markdown の原文。抜粋を作るのに使う */
  body: string;
  /** 本文の見出し。一致したところを含む節を決めるのに使う */
  headings: NoteHeading[];
  /**
   * target が withAttachments なら、索引に入れた attachmentIds の添付ファイルのうち、探す語のどれかを名前か文字に含むもの（attachmentIds の順）。根拠を作るのに使う。
   * ほかの target では空
   */
  attachments: SearchAttachment[];
}

export interface SearchPage {
  hits: SearchHit[];
  /** 続きがあれば、このページの最後のノートの位置。なければ null */
  next: SearchCursor | null;
}

export interface ErrorCodeQuery {
  /** エラーコードの鍵（codeKey） */
  code: string;
  /** この人の一覧に並ぶノートだけを返す（isListedFor） */
  readableBy: string;
  /** 返さないノートの ID */
  excluding: string[];
  /** 渡せば、このタグのどれかが付いたノートだけを返す。省けばタグで絞らない */
  anyTagOf?: readonly TagKey[] | undefined;
  /** この位置より後ろから返す。省けば先頭から */
  after?: SearchCursor | undefined;
  limit: number;
}

export interface ErrorCodePage {
  /** revision は索引に入れた公開中の版の番号 */
  hits: { noteId: string; revision: number }[];
  /** 続きがあれば、このページの最後のノートの位置。なければ null */
  next: SearchCursor | null;
}

/** 全文検索の索引。消してもノートから作り直せる */
export interface SearchIndex {
  /** ノートの内容で索引を書き換える（なければ足す） */
  upsert(document: SearchDocument): Promise<void>;
  /** ノートを索引から外す。なければ何もしない */
  remove(noteId: string): Promise<void>;
  /**
   * 読み終えて文字のある添付ファイルの文字を索引に入れる（なければ足し、あれば書き換える）。どのノートが使うかは SearchDocument の attachmentIds が持つので、
   * ノートより先に入れても後に入れてもよい
   */
  upsertAttachment(attachment: SearchAttachment): Promise<void>;
  /** 添付ファイルの文字を索引から外す。なければ何もしない */
  removeAttachment(attachmentId: string): Promise<void>;
  /** 絞り込んだノートを、検索の並び（SearchSort）で limit 件まで返す */
  search(query: SearchQuery): Promise<SearchPage>;
  /** エラーコードを errorCodes に持つノートを、コードを題に含むものが先の relevance の並びで limit 件まで返す。本文は読まない */
  findByErrorCode(query: ErrorCodeQuery): Promise<ErrorCodePage>;
}

/* ---------- 意味検索 ---------- */

/**
 * 埋め込みを作る口。自分で動かす推論サーバーを呼ぶ。ノートの本文と検索語を、管理者が選んでいない外部へ送らない
 */
export interface Embedder {
  /** 使うモデル。意味検索の索引の世代（embeddingGeneration）を決める */
  readonly model: EmbeddingModel;
  /**
   * inputs をそのまま（プレフィックスを足さずに）埋め込み、L2 正規化した model.dimensions 次元のベクトルを inputs の順に返す。空なら空。
   * 推論できない・時間の上限を過ぎた・次元や数が合わない応答は例外にする。例外の文に inputs を入れない（ログに本文を残さない）
   */
  embed(inputs: string[]): Promise<number[][]>;
}

/**
 * 利用者が決めた送り先（管理画面の Webhook と意味検索の推論サーバー、ノートに書いたリンク先）につないでよいか。
 * 管理者のセッションを奪われても、サーバーから外へノートの文を送らせたり、ネットワークの中を探らせたりしないよう、サーバーの運用者が決める
 */
export interface OutboundPolicy {
  /** url は形を確かめ終えた http か https の URL */
  allows(url: string): boolean;
}

/** 推論サーバーにつなぐ口。接続先は管理画面で変わるので、使うたびに渡す */
export interface EmbeddingConnector {
  /** server で埋め込む口を返す。ここではつながない */
  connect(server: EmbeddingServer): Embedder;
  /** 実際に短い文を埋め込んで、設定が使えるかを確かめる。だめなら EmbeddingConnectionError を投げる */
  check(server: EmbeddingServer): Promise<void>;
  /**
   * 推論サーバーの名乗るモデルとリビジョンが、設定と同じかだけを確かめる。違えば model_mismatch の EmbeddingConnectionError を投げる。
   * 転送されたら、転送先には従わずに not_embedding の失敗にする。名乗らないか応答がなければ何もしない
   */
  checkModel(server: EmbeddingServer): Promise<void>;
}

/** 意味検索の索引に入れる節。埋め込んだ文字（EmbeddingChunk の text）の代わりに埋め込みを持つ */
export type SemanticChunk = Omit<EmbeddingChunk, 'text'> & { embedding: number[] };

/** 意味検索の索引に入れる、ノートの公開中の版の 1 つの世代の節 */
export interface SemanticDocument {
  noteId: string;
  /** 節を作った公開中の版の番号 */
  revision: number;
  /** 世代（EmbeddingGeneration の id） */
  generation: string;
  /** 本文の順。空なら、このノートのこの世代の節はない */
  chunks: SemanticChunk[];
}

/** 意味検索の索引に入れる、添付ファイルの節。節の文字（抜粋と識別子の照合に使う）と埋め込みを持つ */
export type AttachmentSemanticChunk = Omit<AttachmentChunk, 'text'> & { embedding: number[] };

/** まだ埋め込みを作っていない添付ファイル */
export interface PendingAttachment extends SearchAttachment {
  /** 続けて失敗した回数。まだ失敗していなければ 0 */
  attempts: number;
  /** 前に取りかかった（beginAttachment）まま、作り終えても失敗を記録してもいないか。プロセスが途中で止まった */
  interrupted: boolean;
}

/** 埋め込みを作る予約。ticket は予約し直すたびに大きくなるので、取り出したあとに予約し直したかが分かる */
export interface EmbeddingReservation {
  noteId: string;
  ticket: number;
  /** 続けて失敗した回数。まだ失敗していなければ 0 */
  attempts: number;
  /** 前に取りかかった（begin）まま、作り終えても失敗を記録してもいないか。プロセスが途中で止まった */
  interrupted: boolean;
}

/** 埋め込みに失敗し、まだ作り終えていないノート */
export interface FailedEmbedding {
  noteId: string;
  /** 続けて失敗した回数 */
  attempts: number;
  /** 最後の失敗の分類（failureReason） */
  reason: string;
  /** 次に試す時刻。上限まで失敗して隔離したら null */
  nextAttemptAt: Date | null;
}

/** 意味検索の索引のいまの状態 */
export interface SemanticIndexStatus {
  /** 世代の記録。builtAt は作り終えた日時（まだなら null）。まだ作り始めていなければ null */
  generation: { builtAt: Date | null } | null;
  /** 埋め込みを作る予約の数（再試行を待っているものを含み、隔離したものを含まない） */
  pending: number;
  /** 隔離したノートの数 */
  quarantined: number;
  /** pending のうち、最も古くから待っているノートを予約した時刻。なければ null */
  oldestPendingAt: Date | null;
  /** 隔離したノートと再試行を待っているノート。隔離したものを先に、それぞれ予約した順 */
  failed: FailedEmbedding[];
}

/** 意味検索の条件。絞り込み（SearchFilter）は全文検索の索引の列で、上限を切る前に絞る */
export interface SemanticQuery extends SearchFilter {
  /** 探す世代。ほかの世代の節は使わない */
  generation: string;
  /** 検索語の埋め込み（L2 正規化したもの） */
  vector: number[];
  /** コサイン類似度（1 − コサイン距離）がこれより小さい節は使わない */
  minSimilarity: number;
  /**
   * 渡せば、題か本文にどの識別子も識別子全体で含むノート（全文検索と同じく、見出しは本文の行で見る）の、埋め込んだ文字
   * （題・見出しの階層・節の本文）にどの識別子も識別子全体で含む節だけを使う（中核の chunkChecker）。
   * 同じノートのほかの節にあるだけの識別子では使わない。上限を切る前に絞る
   */
  identifiers?: string[];
  /**
   * 渡せば、どの日付・期間の条件にも合う節だけを使う（中核の meetsTimes）。節の埋め込んだ文字（題・見出しの階層・節の本文）に、
   * 同じ値があるか、同じ種類の値がなければ合う。添付ファイルの節なら、ノートの題・ファイル名・節の文字で確かめる。上限を切る前に絞る
   */
  times?: TimeCondition[];
  /**
   * 渡せば、求めている事実を書いた節だけを使う（中核の writesFact）。節の埋め込んだ文字（題・見出しの階層・節の本文）で確かめる。
   * 添付ファイルの節なら、ノートの題・ファイル名・節の文字で確かめる。上限を切る前に絞る
   */
  asked?: AskedFact | undefined;
  /**
   * true なら、ノートの添付ファイル（全文検索の索引の attachmentIds）の節も探し、ノートごとに本文と添付ファイルの中で一番近い節を選ぶ。
   * 添付ファイルの節の識別子は、ファイル名か節の文字に識別子全体で含むかで確かめる
   */
  withAttachments?: boolean;
  /** 返す最大のノートの数 */
  limit: number;
}

/** 意味検索に一致したノートと、その中で一番近い節。節は本文のものか、添付ファイルのもの（SemanticQuery の withAttachments のときだけ） */
export type SemanticHit = BodySemanticHit | AttachmentSemanticHit;

interface SemanticHitBase {
  noteId: string;
  /** 全文検索の索引に入れた公開中の版の番号。本文の節はこの版から作り、添付ファイルはこの版の本文に書いてある */
  revision: number;
  /** 節とのコサイン類似度 */
  similarity: number;
}

export interface AttachmentSemanticHit extends SemanticHitBase {
  /** 近い節のある添付ファイル。text は節の文字 */
  attachment: SearchAttachment;
}

export interface BodySemanticHit extends SemanticHitBase {
  /** その版の Markdown の原文と見出し（全文検索の索引に入れたもの）。節から根拠を作るのに使う */
  body: string;
  headings: NoteHeading[];
  chunk: Omit<SemanticChunk, 'embedding'>;
}

/**
 * 意味検索の索引。消しても、公開中の版から作り直せる。
 * 節はノート×世代ごとに丸ごと入れ替える。埋め込みを作るノートの予約と、世代を作り始め・作り終えた記録も持つ
 */
export interface SemanticIndex {
  /**
   * ノートを、埋め込みを作る予約に入れる。予約があれば予約し直し（ticket を新しくする）、失敗と隔離を消す（ノートが変わったので）。
   * 初期構築の対象かどうかと、初めに予約した時刻は変えない
   */
  reserve(noteId: string, at: Date): Promise<void>;
  /** now に作ってよい予約（隔離しておらず、次に試す時刻を過ぎたもの）を、ticket の小さい順に limit 件まで返す */
  pending(limit: number, now: Date): Promise<EmbeddingReservation[]>;
  /** 予約を消す。取り出したあとに予約し直していれば（ticket が違えば）消さない */
  release(reservation: EmbeddingReservation): Promise<void>;
  /**
   * 取りかかった印を付ける。release・postpone・fail・reserve・beginGeneration のどれかで消え、失敗の記録と状態（status）は変えない。
   * 取り出したあとに予約し直していれば何もしない
   */
  begin(reservation: EmbeddingReservation): Promise<void>;
  /** 失敗を数えずに、予約を後ろに回す（ticket を新しくする）。取り出したあとに予約し直していれば何もしない */
  postpone(reservation: EmbeddingReservation): Promise<void>;
  /** 失敗を記録する。nextAttemptAt が null なら隔離する。取り出したあとに予約し直していれば何もせず false を返す */
  fail(
    reservation: EmbeddingReservation,
    failure: Omit<FailedEmbedding, 'noteId'>,
    at: Date,
  ): Promise<boolean>;
  /** 隔離したノートの予約を、まだ失敗していないものに戻す。隔離していなければ（予約がなくても）何もしないので、何度呼んでも同じ */
  retry(noteId: string): Promise<void>;
  /** ノートのその世代の節を、document の節で丸ごと入れ替える。何度呼んでも同じ */
  replace(document: SemanticDocument): Promise<void>;
  /** ノートの節を、どの世代のものも消す。なければ何もしない */
  remove(noteId: string): Promise<void>;
  /**
   * now に埋め込みを作ってよい添付ファイルを 1 つ返す。なければ null。全文検索の索引にあるノートに付いていて、この世代の節を作り終えて
   * おらず、失敗していれば次に試す時刻を過ぎたもののうち、ID の大きい（新しくアップロードした）もの。予約は持たず、索引のいまの中身から
   * 決める（文字は読み取ったあとに変わらないので、世代ごとに 1 度だけ作ればよい）
   */
  pendingAttachment(generation: string, now: Date): Promise<PendingAttachment | null>;
  /**
   * 添付ファイルのその世代の節を丸ごと入れ替え、at に作り終えたと記録する（chunks が空でも）。何度呼んでも同じ。
   * 添付ファイルが全文検索の索引にないか、世代の記録がなければ何もしない
   */
  replaceAttachment(
    attachmentId: string,
    generation: string,
    chunks: AttachmentSemanticChunk[],
    at: Date,
  ): Promise<void>;
  /** 添付ファイルの埋め込みの失敗を記録する。添付ファイルが全文検索の索引にないか、世代の記録がなければ何もしない */
  failAttachment(
    attachmentId: string,
    generation: string,
    failure: { attempts: number; reason: string; nextAttemptAt: Date },
  ): Promise<void>;
  /**
   * 添付ファイルに取りかかった印を付ける。replaceAttachment・failAttachment・postponeAttachment のどれかで消え、失敗の記録は変えない。
   * 書かない場合は failAttachment と同じ
   */
  beginAttachment(attachmentId: string, generation: string): Promise<void>;
  /** 失敗を数えずに、取りかかった印を消す。書かない場合は failAttachment と同じ */
  postponeAttachment(attachmentId: string, generation: string): Promise<void>;
  /**
   * 世代を作り始める。記録がなければ記録し、全文検索の索引にあるノート（公開中でゴミ箱にないもの）をすべて、まだ失敗していない
   * 初期構築の対象として予約する（いままでの予約は、前のモデルでの失敗と隔離を消し、ticket は変えない）。
   * 作り終えた記録があっても、ほかの世代の記録があれば（作り終えたあとにほかの世代を作り始めていて、その間はこの世代の節を
   * 書き換えていないので）作り終えていないことにして、すべて予約する。作り終えていないほかの世代（作るのをやめた世代）は、
   * 記録と節を消す。どれでもなければ何もしない。作り終えた日時（まだなら null）を返す
   */
  beginGeneration(generation: EmbeddingGeneration, at: Date): Promise<{ builtAt: Date | null }>;
  /** 初期構築の進み具合。作り始めたあとに足した予約は数えない */
  initialBuild(): Promise<InitialBuild>;
  /** 世代を作り終えた日時を記録し（記録済みなら変えない）、ほかの世代の記録と節を消す */
  finishGeneration(generation: string, at: Date): Promise<void>;
  /** 世代を作り終えた日時。作っている途中か、記録がなければ null。読むだけで何も変えない */
  generationBuiltAt(generation: string): Promise<Date | null>;
  /** いまの状態。failed は limit 件まで返す */
  status(generation: string, limit: number): Promise<SemanticIndexStatus>;
  /**
   * 絞り込んだノートの節を、query.vector に近い順（コサイン距離の小さい順。同じなら noteId の順）に探し、
   * ノートごとに一番近い節 1 つ（同じ近さなら本文の節を先に、番号の小さい節）を limit 件まで返す。
   * 本文の節の版が全文検索の索引に入れた版と違うノート（索引が古い・節が古い）と、索引にないノートは返さない
   */
  search(query: SemanticQuery): Promise<SemanticHit[]>;
}

/* ---------- フィード ---------- */

/** フィードに足す公開。フィードのモジュールが、公開と、公開範囲の変更のイベントから作る */
export interface NewFeedItem {
  /** 公開した版。項目は版ごとに 1 件なので、これで決まる */
  revisionId: string;
  noteId: string;
  kind: FeedKind;
  /** 公開した版を書いたのが人か AI か */
  authorType: AuthorType;
  /** 書いた人が初めてほかの人に見せたノートの公開か */
  firstPost: boolean;
  /**
   * 公開ノートの項目として流したか。非公開か指定した人だけのノートの公開は false で、あとで公開ノートにしても、流し直さなければ
   * ほかの人には見せない（前の番号の項目が、あとから見えるようにはしない。前の版と比べた種類から、見せていない版があることも知らせない）
   */
  shared: boolean;
  /** 公開した時刻か、公開ノートに変えて流したときの時刻 */
  at: Date;
}

/** フィードに足した項目 */
export interface FeedItem extends NewFeedItem {
  /**
   * フィードに届いた順の番号（足したときに決まる）。あとから届いた項目ほど大きく、公開した時刻が同じ項目どうしも別の番号になる。
   * 公開の処理が重なったり配信が遅れたりすると、公開した時刻が前の項目があとから届くので、時刻の順とは限らない
   */
  seq: number;
}

/** フィードの並び（届いた新しい順。seq の大きい順）の中の、1 つの項目の位置 */
export interface FeedCursor {
  seq: number;
}

export interface FeedPage {
  items: FeedItem[];
  /** 続きがあれば、このページの最後の項目の位置。なければ null */
  next: FeedCursor | null;
}

/** フィードの項目の保存。見せてよいかはノートの公開範囲で決まるので、読むときにノートのモジュールで確かめる */
export interface FeedRepository {
  /**
   * 項目を足し、届いた順の番号を付ける。項目は版ごとに 1 件。同じ版の項目がもうあれば、item の at があとのとき
   * （公開ノートにする前に流した版を、公開ノートにしたときに流し直したとき）だけ、新しい番号の item に替える。そうでなければ何もしない（同じイベントを何度受け取っても変わらない）。
   * もう見えている項目より小さい番号の項目が、あとから見えるようにはしない（番号で覚えた境目や続きの位置が、あとから届いた項目を取りこぼさないように）
   */
  add(item: NewFeedItem): Promise<void>;
  /**
   * 項目を、フィードの並び（FeedCursor）で after より後ろから limit 件まで返す。newerThan を渡すと、その番号よりあとに届いた項目だけにする。
   * 公開範囲では絞らない
   */
  list(query: { after?: FeedCursor; newerThan?: FeedCursor; limit: number }): Promise<FeedPage>;
}

/* ---------- いいね ---------- */

/**
 * いいねの保存。ノートと人の組で 1 つ。
 * 付けてよいかはノートの公開範囲と持ち主で決まるので、付ける前にノートのモジュールで確かめる
 */
export interface LikeRepository {
  /**
   * userId が noteId にいいねを付け、同じトランザクションでいいねを付けたイベント（note.liked）を記録する。
   * もう付けていれば何もしない（付けた日時も最初のまま。イベントも記録しない）
   */
  add(like: { noteId: string; userId: string; at: Date }): Promise<void>;
  /** userId の noteId へのいいねを取り消す。付けていなければ何もしない */
  remove(noteId: string, userId: string): Promise<void>;
  /** noteId のいいねの数と、userId が付けているか */
  count(noteId: string, userId: string): Promise<LikeState>;
  /** noteIds のノートごとのいいねの数。いいねのないノートは含めない */
  countMany(noteIds: string[]): Promise<Map<string, number>>;
  /** noteIds のノートに from 以上 until 未満に付いた、いまもあるいいねの数。except の人（持ち主）が付けたものは数えない */
  countReceived(
    noteIds: string[],
    query: { from: Date; until: Date; except: string },
  ): Promise<number>;
  /** noteId のいいねをすべて消す（ノートを完全に消したとき）。なければ何もしない */
  removeAll(noteId: string): Promise<void>;
}

/* ---------- ブックマーク ---------- */

/** ブックマークの一覧の位置。付けた日時の新しい順（同じならノートの ID の大きい順）に並べる */
export interface BookmarkCursor {
  at: Date;
  noteId: string;
}

/** 保存した版は既存データでは不明。見直しても保存版は書き換えない。 */
export interface BookmarkEntry extends BookmarkCursor {
  bookId: string | null;
  savedRevision: number | null;
  reviewedRevision: number | null;
}

/**
 * ブックマークと、チェックリストの自分用のチェックの保存。どちらも人とノートの組で 1 つで、本人だけが見る。
 * 付けてよいか（読めるか）はノートのモジュールで確かめてから付ける
 */
export interface BookmarkRepository {
  /** userId が noteId をブックマークする。もうしていれば何もしない（付けた日時も最初のまま） */
  add(
    bookmark: BookmarkCursor & { userId: string; bookId?: string; savedRevision: number | null },
  ): Promise<void>;
  /** 表示したブックマークに限り、見直した版を進める。削除・付け直し・古い版なら false。 */
  review(userId: string, entry: BookmarkCursor, revision: number): Promise<boolean>;
  findMany(userId: string, noteIds: string[]): Promise<BookmarkEntry[]>;
  /** userId の noteId のブックマークを外す。していなければ何もしない */
  remove(userId: string, noteId: string): Promise<void>;
  /** userId が noteId をブックマークしているか */
  has(userId: string, noteId: string): Promise<boolean>;
  /** noteIds のうち、userId がブックマークしているもの（一覧のカードの状態をまとめて読む） */
  hasMany(userId: string, noteIds: string[]): Promise<Set<string>>;
  /** userId がブックマークしているノートの ID をすべて返す（順は決めない）。ブックマークの中を探すときに、索引をこの中に絞る */
  noteIdsOf(userId: string): Promise<string[]>;
  /** userId のブックマークを、付けた日時の新しい順（同じならノートの ID の大きい順）に after より後ろから limit 件まで返す */
  list(
    userId: string,
    query: { after?: BookmarkCursor; limit: number },
  ): Promise<{ items: BookmarkEntry[]; next: BookmarkCursor | null }>;
  /** userId が noteId のチェックリストに付けた自分用のチェックの印を、付けた順に返す */
  taskMarks(userId: string, noteId: string): Promise<string[]>;
  /**
   * 自分用のチェックから remove を外し、add を足して、確定した印を付けた順に返す。同じ印が両方にあれば付ける。add にある印は、もう付いていても最後に付けたことにする。
   * max を超えたら、先に付けたものから捨てる。同時に変えても、どちらの変更も残る
   */
  changeTaskMarks(
    userId: string,
    noteId: string,
    change: TaskMarkChange,
    max: number,
  ): Promise<string[]>;
  /** noteId のブックマークと自分用のチェックをすべて消す（ノートを完全に消したとき）。なければ何もしない */
  removeAll(noteId: string): Promise<void>;
}

/** 自分用のチェックの変更 */
export interface TaskMarkChange {
  add: string[];
  remove: string[];
}

/* ---------- 本 ---------- */

/** 本の公開範囲。public は全員、private は作った人だけが読める */
export type BookVisibility = 'public' | 'private';

/** 本の並びの 1 件。単元の区切りの見出しか、ノート */
export type BookEntry = { kind: 'heading'; title: string } | { kind: 'note'; id: string };

/** 作った人が決める、本の中身 */
export interface BookContent {
  title: string;
  /** 絵文字 1 文字。付けていなければ null */
  emoji: string | null;
  description: string;
  visibility: BookVisibility;
  /** 入れたノートと見出し。読む順。いま読めないノートと、下にノートのない見出しも含む */
  outline: BookEntry[];
}

/** 本。いまあるノートを読む順に並べたもの */
export interface Book extends BookContent {
  id: string;
  owner: NoteOwner;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

/** 本の一覧の位置。更新した日時の新しい順（同じなら ID の大きい順）に並べる */
export interface BookCursor {
  updatedAt: Date;
  id: string;
}

/** 本の一覧の読み方。言葉は題と紹介文から探す */
export interface BookListQuery extends TextSearch {
  /** この人が読める本（公開の本と、自分の本）だけを返す */
  readableBy: string;
  /** 作った人のユーザー名 */
  author?: string;
  /** このノートを入れた本だけ */
  note?: string;
  after?: BookCursor;
  limit: number;
}

export interface BookSelection {
  viewerId: string;
  revisions: ReadonlyMap<string, number>;
}

export interface NewBook extends BookContent {
  id: string;
  ownerId: string;
  at: Date;
  /** 要求に Idempotency-Key が付いていなければ null */
  idempotency: IdempotencyKey | null;
}

/** Idempotency-Key を付けて作ってあった本と、作った要求の指紋。book はいまの内容 */
export interface KeyedBook {
  fingerprint: string;
  book: Book;
}

/** 作成の結果。exists は、同じ人の本がすでにその Idempotency-Key を持っていたことで、何も書いていない */
export type BookCreationResult =
  | { kind: 'notes_unavailable'; noteIds: string[] }
  | { kind: 'created'; book: Book }
  | ({ kind: 'exists' } & KeyedBook);

/** 更新の結果。stale は、バージョン番号が違って何も書かなかったことで、book はいまの内容。gone は本がないこと */
export type BookUpdateResult =
  | { kind: 'notes_unavailable'; noteIds: string[] }
  | { kind: 'updated'; book: Book }
  | { kind: 'stale'; book: Book }
  | { kind: 'gone' };

/**
 * 本の保存。返す本は、どれも書き込みと同じトランザクションで読んだ内容。
 * だれが読み書きしてよいかと、ノートを入れてよいか（読めるか）は、中核が確かめてから呼ぶ
 */
export interface BookRepository {
  /** 保存したノートと本の組のうち、今も本に収録されていて本を読めるもの。ノート自体の閲覧可否は呼び出し側で確かめる */
  resumeChapters(
    viewerId: string,
    pairs: ReadonlyMap<string, string>,
  ): Promise<Map<string, { id: string; title: string }>>;
  /** 本を作る。idempotency の key を同じ人の本がすでに持っていれば何も書かない。同じ key の作成が同時に届いても、作るのは 1 冊だけ */
  create(book: NewBook, selection?: BookSelection): Promise<BookCreationResult>;
  /** ownerId が Idempotency-Key の key を付けて作った本を返す。なければ null */
  findByIdempotencyKey(ownerId: string, key: string): Promise<KeyedBook | null>;
  /** 本を返す。見つからないか、ID の形が正しくなければ null */
  findById(id: string): Promise<Book | null>;
  /** query に当たる本を、更新した日時の新しい順（同じなら ID の大きい順）に limit 件まで返す */
  list(query: BookListQuery): Promise<{ books: Book[]; next: BookCursor | null }>;
  /** バージョン番号が version のときだけ、中身を content に置き換え、バージョン番号を 1 上げる */
  update(
    id: string,
    version: number,
    content: BookContent,
    at: Date,
    selection?: BookSelection,
  ): Promise<BookUpdateResult>;
  /** 所有者と確認した版が一致して本を消せたときだけ true。入れたノートは消えない */
  delete(id: string, ownerId: string, version: number): Promise<boolean>;
}

/* ---------- フォロー ---------- */

/**
 * フォローする相手（tag・author）か、ミュートする相手（mutedTag・mutedAuthor・mutedNote）。タグは鍵で見分け、送られた表記（name）も覚える。人はユーザーの ID。
 * 1 つのタグも 1 人の相手も、フォローかミュートのどちらか 1 つだけ。ノートはミュートだけ
 */
export type FollowTarget =
  | { kind: 'tag' | 'mutedTag'; tag: Tag }
  | { kind: 'author' | 'mutedAuthor'; authorId: string }
  | { kind: 'mutedNote'; noteId: string };

/** フォロー・ミュートしている人。人はいまの名前と、無効になったか */
export interface FollowedAuthor {
  author: NoteOwner;
  /** フォロー・ミュートした日時 */
  at: Date;
}

/**
 * 1 人のフォローとミュート。どれもフォロー・ミュートした日時の新しい順（同じならタグの鍵・ユーザー名の文字コードの順、ノートの ID の大きい順）
 */
export interface Follows {
  /** name は、フォローしたときに送られた表記 */
  tags: (Tag & { at: Date })[];
  mutedTags: (Tag & { at: Date })[];
  authors: FollowedAuthor[];
  mutedAuthors: FollowedAuthor[];
  /** ノートをいま読めるかは確かめていない */
  mutedNotes: { noteId: string; at: Date }[];
}

/** ミュートの中身。ノートの一覧から除くのに使う */
export interface Muted {
  tags: TagKey[];
  /** 書いた人のユーザー ID */
  authorIds: string[];
  noteIds: string[];
}

/**
 * フォロー中の新着を、どこまで見たか・読んだか。フィードに届いた順の番号（FeedItem の seq）で持つ。まだなら 0。
 * 読んだところまでは見てもいるので、seen は read 以上
 */
export interface FollowNewsPosition {
  seen: number;
  read: number;
}

/**
 * フォローの保存（tag_follows・author_follows・note_mutes・follow_news_positions）。人と相手の組で 1 つで、本人だけが見る。
 * フォローは本人の一覧と新着とメールのためだけに使い、ランキングや著者への通知に使わない。だれにフォローされているかを読む口は、
 * メールの宛先を決める findAudience だけにし、読んだ結果を画面や API に出さない
 */
export interface FollowRepository {
  /**
   * userId が target をフォロー（mutedTag・mutedAuthor・mutedNote ならミュート）する。もうしていれば何もしない（日時もタグの表記も最初のまま）。
   * フォローしている相手のミュートと、ミュートしている相手のフォローは、入れ替える
   */
  add(userId: string, target: FollowTarget, at: Date): Promise<void>;
  /** userId の target のフォロー（mutedTag・mutedAuthor・mutedNote ならミュート）をやめる。していなければ何もしない */
  remove(userId: string, target: FollowTarget): Promise<void>;
  /** userId のフォローとミュートをすべて返す（Follows の並び）。人は読むときのユーザーの名前と状態で返す */
  list(userId: string): Promise<Follows>;
  /** userId が noteId のノートをミュートしているか。書いた人やタグのミュートは見ない */
  mutesNote(userId: string, noteId: string): Promise<boolean>;
  /** ownerId の人のノートで tags のタグが付いたものを知らせる相手を決めるため、書いた人かタグのどれかをフォローしている人と、ミュートしている人を返す。重複はない。順番は決めない */
  findAudience(note: {
    ownerId: string;
    tags: TagKey[];
  }): Promise<{ followerIds: string[]; muterIds: string[] }>;
  /** noteId のノートのミュートを、だれのものもすべて消す（ノートを完全に消したとき）。なければ何もしない */
  removeNote(noteId: string): Promise<void>;
  /** userId がフォロー中の新着をどこまで見たか・読んだか */
  newsPosition(userId: string): Promise<FollowNewsPosition>;
  /** seq までを見た（seen）か読んだ（read。見たことにもなる）ことにする。もう先まで進んでいれば戻さない */
  advanceNews(userId: string, to: 'seen' | 'read', seq: number): Promise<void>;
}

/* ---------- コメント ---------- */

/** 書くコメント */
export interface NewComment {
  id: string;
  noteId: string;
  /** 返信先のコメント。返信でなければ null。同じノートの返信でないコメントであることは、書く前に確かめる */
  parentId: string | null;
  authorId: string;
  authorType: AuthorType;
  /** Markdown の原文と、それを変換した HTML と、呼んだ人（重複なし） */
  body: string;
  html: string;
  mentionedUserIds: string[];
  /** 本文から選んだ文。選んでいなければ null */
  quote: CommentQuote | null;
  at: Date;
  /** 要求に Idempotency-Key が付いていなければ null */
  idempotency: IdempotencyKey | null;
}

/**
 * Idempotency-Key を付けて書いてあったコメントと、書いた要求の指紋。comment はいまの内容
 * （書いたあとに編集・削除していれば、そのあとのもの）
 */
export interface KeyedComment {
  fingerprint: string;
  comment: StoredComment;
}

/**
 * コメントを書いた結果。exists は、同じ人のコメントがすでにその Idempotency-Key を持っていたこと、parent_gone は、返信先のコメントの行が
 * もうないこと（確かめたあとにノートが完全に消えた）で、どちらも何も書いていない
 */
export type CommentAddResult =
  | { kind: 'added'; comment: StoredComment }
  | ({ kind: 'exists' } & KeyedComment)
  | { kind: 'parent_gone' };

/** コメントの書き直し。baseVersion は書き直しのもとにしたコメントの版。編集のたびに同じ時刻でも 1 つ進む */
export type CommentEdit = Pick<NewComment, 'body' | 'html' | 'mentionedUserIds' | 'at'> & {
  baseVersion: number;
};

/** コメントを書き直した結果。changed は、もとにしたあとにほかの画面が書き直していたことで、何も変えていない */
export type CommentEditResult =
  { kind: 'edited'; comment: StoredComment } | { kind: 'changed'; current: StoredComment };

/** 本文の先頭だけのコメント */
export type CommentHead = Omit<StoredComment, 'html'>;

/**
 * コメントと、コメントへのいいねの保存。書いた人は users から引く。
 * 書いてよいかはノートの公開範囲で決まるので、書く前にノートのモジュールで確かめる
 */
export interface CommentRepository {
  // add・edit で本文を書き込むときは、その本文の添付の未使用日時を同じトランザクションで消す（AttachmentRepository.deleteUnused）。
  /**
   * コメントを書き、同じトランザクションでコメントを書いたイベント（comment.posted）を記録して、書いたコメントを返す。
   * comment.idempotency の key を同じ人のコメントがすでに持っていれば、コメントもイベントも書かずに exists を返す。
   * 同じ key の投稿が同時に届いても、書くのは 1 つだけ
   */
  add(comment: NewComment): Promise<CommentAddResult>;
  /** authorId が Idempotency-Key の key を付けて書いたコメントを返す。削除したものも返す。なければ null */
  findByIdempotencyKey(authorId: string, key: string): Promise<KeyedComment | null>;
  /** コメントを返す。削除したものも返す。見つからないか、ID の形が正しくなければ null */
  findById(id: string): Promise<StoredComment | null>;
  /** ids のコメントを返す。削除したものも返す。見つからないものと、ID の形が正しくないものは含めない。順番は決めない */
  findMany(ids: string[]): Promise<StoredComment[]>;
  /**
   * ids のコメントを、本文を先頭の length 文字までにし、HTML を除いて返す。ほかは findMany と同じ。
   * 抜粋だけを見せる所で、長い本文を何件も読み込まないために使う
   */
  findHeads(ids: string[], length: number): Promise<CommentHead[]>;
  /**
   * noteId のコメントの場所を、返信も削除したものも含めてすべて、作成日時の古い順（同じなら ID の小さい順）に返す。
   * 本文は読み込まない。ID の形が正しくなければ空
   */
  listPlaces(noteId: string): Promise<CommentPlace[]>;
  /**
   * noteId の削除していないコメントの内容を表す値。書く・編集する・削除するのどれかがあれば変わり、いいねでは変わらない。
   * 公開範囲を変えるときに、確かめたコメントから変わっていないかの照合に使う（AccessChange の expectedCommentVersion）
   */
  versionOf(noteId: string): Promise<string>;
  /** noteId の削除していないコメントのうち、外のサイトのリンクのカードの印がある HTML を、作成日時の古い順に limit 件まで返す */
  listHtmlWithLinkCards(noteId: string, limit: number): Promise<string[]>;
  /**
   * 削除していないコメントの本文と HTML と呼んだ人を変え（本文から選んだ文は変えない）、編集日時を at にして、変えたコメントを返す。見つからないか、削除したものなら null。
   * 同じトランザクションでコメントを編集したイベント（comment.edited）を記録する。
   * いまの版が edit.baseVersion と違えば、変えずに changed を返す。同じもとからの書き直しが同時に届いても、書くのは 1 つだけ
   */
  edit(id: string, edit: CommentEdit): Promise<CommentEditResult | null>;
  /** 本文と HTML と呼んだ人と本文から選んだ文を空にし、削除日時を at にして、同じトランザクションでコメントを削除したイベント（comment.deleted）を記録する。もう削除していれば何もしない（削除日時も最初のまま）。見つからなければ何もしない。残っている版が違うときだけ changed を返す */
  softDelete(id: string, at: Date, baseVersion: number): Promise<'deleted' | 'changed'>;
  /**
   * authorId が人として書いた、削除していないコメント（AI のコメントは除く）の数を、書いた日（timeZone の暦の日。dayAt と同じ）ごとに返す。
   * since 以降に書いたものだけを数え、コメントのない日は含めない。順番は決めない（マイページの草）
   */
  countHumanByDay(authorId: string, since: Date, timeZone: string): Promise<DayCount[]>;
  /**
   * ファイルをアップロードした人（attachment.uploaderId）が書いた削除していないコメントのうち、本文でそのファイルを使う
   * （本文に /files/{ID}/ がある。attachmentIdsIn）もののノートの ID を、重なりなしで返す。添付ファイルを読めるかの判定に使う。
   * ほかの人のコメントは、本文に ID を書いていても数えない。ID の形が正しくなければ空
   */
  noteIdsUsingAttachment(attachment: Pick<Attachment, 'id' | 'uploaderId'>): Promise<string[]>;
  /**
   * ids のファイルのうち、だれかの削除していないコメントが本文で使うもの（attachmentIdsIn）を、重なりなしで返す。
   * 使われない添付を消してよいかの判定に使う
   */
  usedAttachmentIds(ids: string[]): Promise<string[]>;
  /**
   * authorId が人として書いた、削除していないコメント（AI のコメントは除く）のあるノートの ID を、最後に書いた日時の新しい順に
   * 重なりなしで limit 件まで返す
   */
  noteIdsCommentedBy(authorId: string, limit: number): Promise<string[]>;
  /**
   * userId が commentId のコメントにいいねを付け、同じトランザクションでいいねを付けたイベント（comment.liked）を記録して true を返す。
   * もう付けていれば何もせず true（付けた日時も最初のまま。イベントも記録しない）。コメントがないか、削除したものなら、付けずに false
   */
  like(like: { commentId: string; userId: string; at: Date }): Promise<boolean>;
  /** userId の commentId へのいいねを取り消す。付けていなければ何もしない */
  unlike(commentId: string, userId: string): Promise<void>;
  /** commentIds のコメントごとの、いいねの数と userId が付けているか。いいねのないコメントは含めない */
  likesOf(commentIds: string[], userId: string): Promise<Map<string, LikeState>>;
  /** noteIds のノートごとの、削除していないコメントの数（返信と AI のコメントも含む）。コメントのないノートは含めない */
  countMany(noteIds: string[]): Promise<Map<string, number>>;
  /** noteId のコメントを、返信もいいねも含めてすべて消す（ノートを完全に消したとき）。なければ何もしない */
  removeAll(noteId: string): Promise<void>;
}

/* ---------- 添付ファイル ---------- */

/** アップロードしたファイルの情報の保存。本体は ObjectStorage に置く */
export interface AttachmentRepository {
  /**
   * 登録する。同じトランザクションで、本体の予約（StorageCleanupRepository）を消す。
   * 予約がないか回収が始まっていれば、本体が消えているかもしれないので、登録せず false。
   * edit は、もとの画像（sourceId）が残っていて、同じ人がアップロードしたものなら一緒に記録し、もとの画像の未使用日時を消す。そうでなければ edit だけを捨てる
   */
  create(attachment: Attachment, edit?: ImageEditing | null): Promise<boolean>;
  /** create で渡した edit。ないか、ファイルがなければ null */
  findEdit(id: string): Promise<ImageEditing | null>;
  /** ids のうち、残っているファイルの編集のもとになっているもの。順番は決めない */
  editSourcesAmong(ids: string[]): Promise<string[]>;
  /** 保存先のキーが storageKey の実体を、本体か、画面に表示するための PDF かその表紙か、小さくした写真に使うファイルがあるか */
  usesStorageKey(storageKey: string): Promise<boolean>;
  /** 見つからなければ null。ID の形が正しくないときも null を返す */
  findById(id: string): Promise<Attachment | null>;
  /**
   * writers のファイルのうち、書き入れた人（writerId）が自分でアップロードしたものの種類と縦横。順番は決めない。
   * ほかの人のファイルは、読めない人に種類と縦横を知らせないよう返さない。ID の形が正しくないものは無視する
   */
  findUploaded(writers: AttachmentWriter[]): Promise<BodyFile[]>;
  /** 本人が since 以降（同時刻を含む）に送った読み取り対象を数える。文字が空のファイルも中身を探せないので unreadable に含める */
  contentCounts(
    uploaderId: string,
    since: Date,
  ): Promise<{ pending: number; unreadable: number; read: number }>;
  /**
   * 中身を読む種類（READABLE_CONTENT_TYPES）で、まだ読んでいないファイルを limit 件まで返す。
   * まだ試していないものをアップロードの古い順（同じなら ID の小さい順）に、そのあとに後ろへ回したもの（postponeContent）を回した古い順に並べる
   */
  listPendingContents(limit: number): Promise<Attachment[]>;
  /** 中身を読む仕組みが失敗したことを記録し、次から listPendingContents の後ろへ回す。ファイルがなければ何もしない */
  postponeContent(id: string, at: Date): Promise<void>;
  /** 中身を読むことが、そのファイルが原因かもしれない失敗をしたこと（途中で切れた、本体がない）を 1 回と数え、これまでの回数を返す。ファイルがなければ 0 */
  countContentFailure(id: string): Promise<number>;
  /**
   * 中身を読んだ結果を記録する。読めなければ unreadable。読んだ日時は at。何度呼んでも最後の結果になる
   * （ジョブが途中で止まって同じファイルを読み直しても同じになる）。読めたら、同じトランザクションで attachment.content_read を記録する
   */
  saveContent(id: string, result: AttachmentContentResult, at: Date): Promise<void>;
  /** 中身を読んだ結果。中身を読む種類でないか、ファイルがなければ null */
  findContent(id: string): Promise<AttachmentContent | null>;
  /**
   * 取り出した文字。range を渡せば、offset 文字目（0 から）から limit 文字まで（コードポイントで数える。終わりを過ぎていれば空）。
   * まだ読んでいないか、読めなかったか、中身を読む種類でないか、ファイルがなければ null
   */
  findText(id: string, range?: { offset: number; limit: number }): Promise<string | null>;
  /** まだ PDF に変換していない Word と PowerPoint（isPreviewable）を limit 件まで返す。並べ方は listPendingContents と同じ */
  listPendingPreviews(limit: number): Promise<Attachment[]>;
  /** 変換か、写真を小さくする仕組みが失敗したことを記録し、次から listPendingPreviews と listPendingSmallImages の後ろへ回す。ファイルがなければ何もしない */
  postponePreview(id: string, at: Date): Promise<void>;
  /** 変換か、写真を小さくすることが、そのファイルが原因かもしれない失敗をしたこと（途中で切れた、本体がない）を 1 回と数え、これまでの回数を返す。ファイルがなければ 0 */
  countPreviewFailure(id: string): Promise<number>;
  /**
   * PDF に変換した結果を記録し、true を返す。変換した日時は at。
   * ready なら、同じトランザクションで PDF と表紙の予約（StorageCleanupRepository）を消す。
   * ファイルが（変換しているあいだに）消されたか、もう記録があるか、予約がないか回収が始まっていれば、記録せず false。このとき予約が残るかは決めないので、呼ぶ側が書き直す
   */
  savePreview(
    id: string,
    result: Exclude<PreviewState, { status: 'pending' }>,
    at: Date,
  ): Promise<boolean>;
  /** 画面に表示するための PDF の状態。Word でも PowerPoint でもないか、ファイルがなければ null */
  findPreview(id: string): Promise<PreviewState | null>;
  /** まだ小さくしていない写真（smallImageWidth が幅を返すもの）を limit 件まで返す。並べ方は listPendingContents と同じ */
  listPendingSmallImages(limit: number): Promise<Attachment[]>;
  /**
   * 小さくした写真を記録し、true を返す。null は、本体のまま送ると決めたこと。試した日時は at。
   * 予約の扱いと、false になるときは savePreview と同じ
   */
  saveSmallImage(id: string, image: StoredImage | null, at: Date): Promise<boolean>;
  /** 小さくした写真。まだ作っていないか、本体のまま送るか、ファイルがなければ null */
  findSmallImage(id: string): Promise<StoredImage | null>;
  /** その人がアップロードして残っているファイルの、本体と添えた編集の大きさの合計（バイト） */
  uploadedBytes(uploaderId: string): Promise<number>;
  /** 残っているファイルの数と、本体と添えた編集の大きさの合計を、全体と、合計の大きい順（同じならユーザー名の順）に limit 人まで返す */
  usage(limit: number): Promise<AttachmentUsage>;
  /** ID が after より大きい（null なら最初から）ファイルの ID を、小さい順に limit 件まで返す */
  listIds(after: string | null, limit: number): Promise<string[]>;
  /**
   * 使われているかを調べた結果を記録する。unused のファイルは、まだ記録がなければ at から使われていないとし、
   * used のファイルはその記録を消す
   */
  recordUsage(usage: { used: string[]; unused: string[] }, at: Date): Promise<void>;
  /**
   * ids のうち、未使用日時が since 以前のファイルを消し、消した数を返す。
   * 本文の保存で未使用日時が消えた行は、候補に残っていても消さない。
   * 同じトランザクションで、本体と PDF の表紙、画面に表示するための PDF とその表紙、小さくした写真の実体を at を期限にして予約し（StorageCleanupRepository）、attachment.deleted を記録する。
   * 中身を読む種類のファイルは、読み終えるまで消さない（読んでいる途中に消すと、あとから置いた表紙がどこからも参照されずに残る）
   */
  deleteUnused(ids: string[], since: Date, at: Date): Promise<number>;
}

/** 添付ファイルの数と、本体と添えた編集の大きさの合計（バイト）。表紙と、画面に表示するための PDF と、小さくした写真は含まない */
export interface FileTotals {
  files: number;
  bytes: number;
}

/** 添付ファイルの使用量。全体と、アップロードした人ごと */
export interface AttachmentUsage extends FileTotals {
  uploaders: (FileTotals & { user: NoteOwner })[];
}

/** 本文に書いたファイルのうち、書く人がアップロードしたもの */
export interface BodyFile extends Pick<Attachment, 'imageSize'> {
  attachmentId: string;
  kind: AttachmentKind;
  /** 小さくした写真の幅（smallImageWidth）。小さくしない画像と、画像でないファイルは null */
  smallWidth: number | null;
}

/** 変換のサーバーか、添付ファイルを読むサーバーにつながらない。どのファイルを渡しても同じなので、続けて試さない */
export class FileServerUnreachableError extends Error {
  constructor(cause: unknown) {
    super('ファイルを開くサーバーにつながらない', { cause });
  }
}

/** 添付ファイルの中身を読む口 */
export interface ContentReader {
  /**
   * contentType（中身を読む種類）のファイルから文字を取り出す。壊れているか、暗号化されているか、時間の上限までに
   * 読みきれなければ null。読んでいる途中で読む側が落ちたら 'interrupted'（そのファイルのせいかは分からない）。
   * 読む仕組みの失敗（ファイルのせいではないもの）は reject する。読む側につながらなければ FileServerUnreachableError
   */
  read(bytes: Uint8Array, contentType: string): Promise<ContentReading | 'interrupted' | null>;
}

/** 写真を小さくする口 */
export interface ImageShrinker {
  /**
   * 写真を幅 width の WebP に描き直す（縦横の比と向きは変えない）。壊れているか、時間の上限までに描ききれなければ null。
   * 途中で描く側が落ちたときと、仕組みの失敗は ContentReader.read と同じ
   */
  shrink(
    bytes: Uint8Array,
    contentType: ShrinkableContentType,
    width: number,
  ): Promise<DrawnImage | 'interrupted' | null>;
}

/** 描いた WebP と、その縦横 */
export interface DrawnImage extends ImageSize {
  bytes: Uint8Array;
}

/** Word か PowerPoint のファイルを PDF に変換した結果 */
export type OfficeConversion =
  | { kind: 'converted'; pdf: Uint8Array }
  /** 壊れているか、パスワードが掛かっているなど、変換できないファイル */
  | { kind: 'unconvertible' }
  /** 時間の上限までに返らなかったか、途中で変換のサーバーとの接続が切れた。そのファイルが重いのか、サーバーが前のファイルで詰まっているのかは分からない */
  | { kind: 'interrupted' };

/** Word か PowerPoint のファイルを PDF に変換する。変換のサーバーが混んでいれば reject し、つながらなければ FileServerUnreachableError */
export interface OfficeConverter {
  toPdf(bytes: Uint8Array, contentType: PreviewableContentType): Promise<OfficeConversion>;
}

/** ContentReader が読んだもの */
export interface ContentReading {
  /** 取り出した文字。PDF はすべてのページの文字で、ページの間は空行で区切る */
  text: string;
  /** PDF だけが持つもの。表紙は 1 ページ目を描いた WebP。ほかの種類は null */
  pdf: {
    pageCount: number;
    cover: DrawnImage;
  } | null;
}

/* ---------- 閲覧の記録 ---------- */

/**
 * 閲覧の記録と、その日ごとの集計と、人ごとの既読の保存（note_views・note_daily_stats・note_reads）。計測のモジュールのもの。
 * 記録はノート・閲覧者・日・経路の組で 1 つで、画面で読んだ回数を持つ。数えるかはノートの公開範囲と持ち主で決まるので、記録する前に確かめる。
 * 集計はノートと日の組で 1 つ。記録は設定（UsageRecordSettings）の保存期間を過ぎたら消すが、集計は残す。
 * 既読は人とノートの組で 1 つ。本人の未読の絞り込みと、本の目次で読んだノートを見せるのにだけ使い、数には入れない
 */
/** 日（YYYY-MM-DD）の範囲。両端を含む */
export interface DayPeriod {
  from: string;
  to: string;
}

/** ある期間に読まれたノートと、読んだ人の数 */
export interface ReadNote {
  noteId: string;
  ownerId: string;
  readers: number;
}

export interface NoteViewRepository {
  /** 閲覧を記録する。同じノート・閲覧者・日・経路の記録がもうあれば増やさず、画面（web）で読んだときだけ、その記録の回数を 1 増やす */
  record(view: NoteView): Promise<void>;
  /** userId が noteId を画面で読んだことを残す。まとめて既読にしてあれば、そのまとまりから外す（戻しても既読のまま残る） */
  markRead(userId: string, noteId: string): Promise<void>;
  /** userId の noteIds を batchId のまとまりで既読にし、いま batchId のまとまりにある数を返す。もう既読のノートは変えない */
  markAllRead(userId: string, noteIds: string[], batchId: string): Promise<number>;
  /** userId が batchId のまとまりで既読にしたノートを、既読でなくする。なければ何もしない */
  undoReadAll(userId: string, batchId: string): Promise<void>;
  /** userId が既読にしたノートの ID をすべて返す。順番は決めない */
  readNoteIds(userId: string): Promise<string[]>;
  /** noteIds のうち、userId が画面で読んだノートの ID を返す。まとめて既読にしただけのものは含めない。順番は決めない */
  openedNoteIds(userId: string, noteIds: string[]): Promise<string[]>;
  /** day より前の閲覧の記録をすべて消し、消した数を返す。だれが読んだか分からない日ごとの集計と、既読は残す */
  deleteBefore(day: string): Promise<number>;
  /** noteId の閲覧の記録と集計と既読をすべて消す（ノートを完全に消したとき）。なければ何もしない */
  removeAll(noteId: string): Promise<void>;
  /**
   * noteId の閲覧の記録を、すべて ownerId のノートのものにする（ノートを引き継いだとき）。前の持ち主の数からは外れる。
   * ownerId が前に読んだ記録は残すが、持ち主に見せる読者（ownerDailyTotals・periodTotals・listReadNotes）には数えない。
   * これまでに読まれた累計（noteTotals の人数と回数）には、前に読んだ人の分として残る
   */
  changeOwner(noteId: string, ownerId: string): Promise<void>;
  /**
   * days の日の集計を、その日の記録から作り直す。ノートと日の組ごとに、readers は画面（web）で読んだ人の数、views は画面で読んだ回数、
   * aiReferences はトークン（api・mcp）での取得の記録の数。その日に初めて画面で読んだ人（前の日までに web の記録がない人）の数も作り、noteTotals に使う。何度呼んでも、記録が同じなら同じ集計になる。
   * days にない日の集計と、その日の記録がないノートの集計は変えない。成功したときだけ開始時刻を残す
   */
  rollup(days: string[], startedAt: Date): Promise<void>;
  /**
   * ownerId のノートが since 以降に読まれた数を、日ごとに返す。readers はその日に画面で読んだ人の数で、同じ人がいくつのノートを読んでも 1 人。
   * 同じ人を重ねて数えないように、集計ではなく記録から数える。記録のない日は含めない。順番は決めない
   */
  ownerDailyTotals(ownerId: string, since: string): Promise<DailyViewTotals[]>;
  /**
   * noteIds のノートごとに、集計を全期間で合わせた数。readers は初めて読んだ人の数を合わせたもので、readersToday は today の日の分。views は画面で読んだ回数。
   * 集計のないノートは含めない。最後に成功した集計の開始時刻を一緒に返す（まだ記録がなければ null）
   */
  noteTotals(noteIds: string[], today: string): Promise<NoteRollup>;
  /**
   * noteIds のノートが、period の日（両端を含む）に読まれた数。ノートをまたいで同じ人を 1 人と数えるために、集計ではなく記録から数える。
   * だれが読んだかは返さない
   */
  periodTotals(noteIds: string[], period: DayPeriod): Promise<PeriodViewTotals>;
  /** period の日に画面（web）で読んだ人がいるノートを、持ち主と読んだ人の数とともにすべて返す。同じ人は何日読んでも 1 人。順番は決めない */
  listReadNotes(period: DayPeriod): Promise<ReadNote[]>;
}

/** 利用の記録。行動を 1 件 1 行で残す。いつまで残すかは設定（UsageRecordSettings）で決める */
export interface UsageEventRepository {
  /**
   * 行動を記録する。同じ id の記録がもうあれば増やさない。画面が見ていた時間を送り直したとき（同じ人の、同じ id の note_open）だけ、
   * 秒数を大きいほうにする。届く順が入れ替わっても、何度届いても同じ記録になる
   */
  record(event: UsageEvent): Promise<void>;
  /** day より前の記録をすべて消し、消した数を返す */
  deleteBefore(day: string): Promise<number>;
  /** 残っている検索した言葉をすべて消し（検索したことは残す）、言葉を消した記録の数を返す */
  eraseSearchWords(): Promise<number>;
}

/** 登録した人。承認待ちの人は含めない */
export interface Registration {
  userId: string;
  /** 登録した日 */
  day: string;
  disabled: boolean;
}

/** 探しものの終わり方と、言葉。表記だけが違う言葉（sameWord）は 1 つに合わせ、いちばん多い表記で返す */
export interface SearchSummary {
  /** 終わり方ごとの、探しものの数 */
  quests: Record<QuestOutcome, number>;
  /** 見つからずに終わった数の多い順（同じなら探しものの多い順、言葉の順）。言葉を残さなかった記録は含めない。total は全部の数 */
  words: { total: number; items: SearchWord[] };
  /** 言葉を変えて見つかった組。人の多い順（同じなら数の多い順、言葉の順） */
  retried: { total: number; items: RetriedWord[] };
}

/** 1 人が 1 日にしたこと。その人がその日に使っていなければ行がない */
export interface ActiveDay {
  userId: string;
  day: string;
  /** 画面で読んだ、ほかの人のノートの数。同じノートはその日に何度読んでも 1 */
  reads: number;
  /** 初めてほかの人に見せたノートの数。非公開で公開したノートは、あとで全員に公開した日に数える */
  published: number;
  /** 画面での探しものの数（QUEST_GAP_MINUTES）。日をまたいだら別に数える */
  quests: number;
  /** 探しもののうち、見つかった数 */
  found: number;
}

/** 探した言葉 1 つ。探しものの最後の言葉（見つかったなら、開いた結果を出した言葉）で数える */
export interface SearchWord {
  q: string;
  /** 終わり方ごとの、探しものの数 */
  quests: Record<QuestOutcome, number>;
  /** この言葉で探した人 */
  people: number;
  /** この言葉で見つからずに終わった人 */
  unfoundPeople: number;
}

/** はじめの言葉では見つからず、言葉を変えて見つかった組 */
export interface RetriedWord {
  first: string;
  found: string;
  count: number;
  people: number;
}

/** 期間に使った人の数。3 つを足すと、その期間に使った人の数になる */
export interface ActiveUserCounts {
  /** 1 つ前の期間にも使った人 */
  continuing: number;
  /** 前に使ったことはあるが、1 つ前の期間には使っていない人 */
  returning: number;
  /** その期間に初めて使った人 */
  first: number;
}

/** ある日までの RECENT_DAYS 日の、使った人の重なりの数 */
export interface UsageOverlap {
  /** 使った人 */
  users: number;
  /** 7 日ずつの 4 つに分けて、それぞれに使った人を足したもの */
  userWeeks: number;
  /** 平日（月曜から金曜）に使った人 */
  weekdayUsers: number;
  /** 平日の日ごとに、使った人を足したもの */
  weekdayUserDays: number;
}

export interface TallyCount {
  count: number;
  of: number;
}

/** 読まれた数。人と記事の組で、記事ごとに同じ人は初めて読んだ期間にだけ 1 と数える（note_daily_stats の first_readers の合計） */
export interface ReadCounts {
  reads: number;
  /** 読まれた記事の数 */
  notes: number;
  /** 公開中のタグごと。読まれなかったタグは含めない。1 つの記事はそのすべてのタグに数えるので、足しても reads にはならない */
  tags: { key: TagKey; reads: number }[];
}

/** 記事の読まれ方。記事は、公開中の公開ノート。どれも書いた人が自分でしたことは数えない */
export interface ContentSummary {
  /** 記事の数 */
  published: number;
  /** 期間に 1 人でも新しく読んだ記事の数 */
  readNotes: number;
  reads: number;
  likes: number;
  /** 開いた 1 回あたりの、見ていた秒数。開いた人がいなければ null */
  averageSeconds: number | null;
  /** 公開中のタグ。読まれた数の多い順。読まれなかったタグも含める */
  tags: {
    total: number;
    items: {
      key: TagKey;
      reads: number;
      notes: number;
      /** 書いた人の数 */
      writers: number;
      averageSeconds: number | null;
    }[];
  };
  /** 読まれた記事。読まれた数の多い順 */
  notes: {
    total: number;
    items: {
      id: string;
      title: string;
      reads: number;
      likes: number;
      averageSeconds: number | null;
      /** 公開中の版の本文（Markdown）の文字数 */
      characters: number;
    }[];
  };
}

/** 新しく公開したノートが、どう受け取られたか */
export interface NoteReception {
  /** 公開した日から NOTE_FOLLOW_DAYS 日のうちに、画面で読んだほかの人の数 */
  readers: number;
  /** 公開してから、ほかの人が初めていいねかコメントを付けるまでに過ぎた日数（24 時間で 1 日）。まだなければ null */
  reactedAfterDays: number | null;
}

/**
 * 利用の統計。人ごとに使った日（user_active_days）を作り、そこから数える。もとになる公開・反応などはほかのモジュールのもので、
 * ここからは読むだけ。だれのものかを返す口もあるが、中核の外には数だけを出す
 */
export interface UsageStatsRepository {
  /**
   * range の日の「使った日」を、もとの記録から作り直す。使った人は、このサービスを開く・記事を読む・探す・書く・公開する・
   * 反応する（いいね・ブックマーク・コメント）・トークンで取得するか探す、のどれかをした人。何度呼んでも、もとの記録が同じなら同じ結果になる。ほかの日は変えない
   */
  rollup(range: DayRange): Promise<void>;
  /** day より前の「使った日」をすべて消し、消した数を返す */
  deleteActiveDaysBefore(day: string): Promise<number>;
  /** 「使った日」のうち、いちばん古い日といちばん新しい日。1 つもなければ null */
  activeRange(): Promise<DayRange | null>;
  /** 利用の記録（usage_events）のいちばん古い日。1 つもなければ null */
  firstEventDay(): Promise<string | null>;
  /** ノートを初めてほかの人に見せた、いちばん古い日。1 つもなければ null。deleteActiveDaysBefore では変わらない */
  firstSharedDay(): Promise<string | null>;
  /**
   * range に使った人の数を、unit の期間ごとに数える。range は期間の始まりから終わりまで（期間の途中で切らない）。
   * 使った人のいない期間は含めない。鍵は期間の最初の日。deleteActiveDaysBefore で消した日より前からいる人を、初めての人に数えない
   */
  activeUsers(unit: UsageUnit, range: DayRange): Promise<Map<string, ActiveUserCounts>>;
  /** range にノートを新しく公開した人の数を、activeUsers と同じ分け方で数える。前に公開した期間と比べる */
  publishers(unit: UsageUnit, range: DayRange): Promise<Map<string, ActiveUserCounts>>;
  /** days の日ごとに、その日までの RECENT_DAYS 日の重なりを数える。使った人のいない日は含めない */
  overlaps(days: string[]): Promise<Map<string, UsageOverlap>>;
  /** range の探しものの数を、unit の期間ごとに合わせる。range は期間の途中で切らない。使った人のいない期間は含めない */
  questCounts(
    unit: UsageUnit,
    range: DayRange,
  ): Promise<Map<string, { quests: number; found: number }>>;
  /** range に使った人ごとの、使った日数と、読んだ数・公開した数・探しものの数の合計 */
  totals(range: DayRange): Promise<(Omit<ActiveDay, 'day'> & { days: number })[]>;
  /**
   * to までに PERSON_ACTS の行いをした人。during は range の中でもしたか。取り消したもの（いいねなど）と削除したコメントは含めない。
   * 公開したことは、「使った日」の記録を始める前の分もノートから分かる。
   * 読んだことは「使った日」だけに残るので、deleteActiveDaysBefore で消した日の分は分からない
   */
  actors(range: DayRange): Promise<{ userId: string; act: PersonAct; during: boolean }[]>;
  /** range にこのサービスを開いた人と、きっかけごとの回数（VISIT_GAP_MINUTES）。一度も開いていない人は含めない */
  visitors(range: DayRange): Promise<({ userId: string } & Record<VisitSource, number>)[]>;
  /** range にこのサービスを開いた回数を、unit の期間ごとに数える。range は期間の途中で切らない。記録のない期間は含めない */
  visitCounts(unit: UsageUnit, range: DayRange): Promise<Map<string, Record<VisitSource, number>>>;
  /** 開いたきっかけが残っている、いちばん古い日。1 つもなければ null */
  firstVisitDay(): Promise<string | null>;
  /** range の画面での探しものと、探した言葉。言葉と組は、それぞれ limit 個まで返す */
  searches(range: DayRange, limit: number): Promise<SearchSummary>;
  /** range にほかの人の記事を開いた回数を、見ていた秒数ごとに数える */
  viewingSeconds(range: DayRange): Promise<{ seconds: number; count: number }[]>;
  /** range のつまずきを、人と起きたことごとに数える。ログインの前のものは userId が null */
  stumbles(
    range: DayRange,
  ): Promise<{ userId: string | null; operation: string | null; code: string; count: number }[]>;
  /** range に人が features の機能を使った日数。取り消したものは残らないので含めない */
  featureDays(
    range: DayRange,
    features: readonly UsageFeature[],
  ): Promise<{ userId: string; feature: UsageFeature; days: number }[]>;
  /** range に公開の確認を開いた、まだ公開していなかったノートの数を、確認を開いてからの進み方ごとに数える */
  publishChecks(range: DayRange): Promise<Record<PublishCheckOutcome, number>>;
  /** range に初めてほかの人に見せたノートのうち、いまも公開ノートのもの。完全に消したノートは残らないので含めない */
  publishedNotes(range: DayRange): Promise<NoteReception[]>;
  /** range にほかの人の記事を開いた回数を、人と入口ごとに数える */
  entrances(range: DayRange): Promise<{ userId: string; from: UsageEntrance; count: number }[]>;
  registrations(): Promise<Registration[]>;
  /** userIds の人の、since 以降の使った日 */
  activeDays(userIds: string[], since: string): Promise<ActiveDay[]>;
  /** userIds の人が使った月（月の最初の日）。since 以降で、重なりはない */
  activeMonths(userIds: string[], since: string): Promise<{ userId: string; month: string }[]>;
  /** range の記事の読まれ方。タグと記事は、それぞれ limit 個まで返す */
  content(range: DayRange, limit: number): Promise<ContentSummary>;
  /** range に記事が読まれた数を、unit の期間ごとに数える。range は期間の途中で切らない。読まれなかった期間は含めない */
  readCounts(unit: UsageUnit, range: DayRange): Promise<Map<string, ReadCounts>>;
  /**
   * 指標の値のもとになる数を、unit の期間ごとに合わせる。range は期間の途中で切らない。記録のない期間は含めない。
   * count と of は、readers は人数、published_notes と likes は件数（of は 0）。割合か平均の指標では、
   * viewing_time は見ていた秒数の合計と開いた回数、publish_checks は公開した数と確認を開いた数、
   * well_read_notes は WELL_READ_BY 人以上に読まれた数と新しく公開した数
   */
  tally(metric: TallyMetric, unit: UsageUnit, range: DayRange): Promise<Map<string, TallyCount>>;
  /** range につまずいた人を、unit の期間と起きたことごとに返す。重なりはない。ログインの前のものは含めない */
  stumbled(
    unit: UsageUnit,
    range: DayRange,
  ): Promise<{ period: string; userId: string; operation: string | null; code: string }[]>;
  /** ノートを新しく公開した月（月の最初の日）。人と月の組で、重なりはない。deleteActiveDaysBefore で消した月も、ノートが残っていれば含む */
  publishedMonths(): Promise<{ userId: string; month: string }[]>;
  /** userIds の人が自分のノートに、ほかの人から初めていいねかコメントをもらった日。もらっていない人は含めない */
  firstReactions(userIds: string[]): Promise<Map<string, string>>;
}

/* ---------- 秘密情報の検知 ---------- */

/** 渡した文字の中で見つかった、秘密情報らしき文字列 */
export interface SecretFinding {
  /** 見つけたルールの ID（例: aws-access-token） */
  ruleId: string;
  /** ルールの説明 */
  description: string;
  /** 見つかった行（1 から数える） */
  line: number;
  /** 見つかった行。秘密情報らしき部分は先頭の 4 文字だけを残して伏せる */
  excerpt: string;
}

/** 秘密情報の検査の結果。complete が false なら、時間の上限までに調べきれず、findings は空 */
export interface SecretScan {
  findings: SecretFinding[];
  complete: boolean;
}

/**
 * 秘密情報らしき文字列を探す。
 * 長い本文では時間がかかるので、時間の上限を超えたら調べきれなかったと返す。
 * requestedBy は検査を頼んだ人の ID（ログインしていなければ null）。1 人が重い本文をいくつも頼んでも、ほかの人の検査を待たせないために使う
 */
export interface SecretScanner {
  scan(text: string, requestedBy: string | null): Promise<SecretScan>;
}

/* ---------- ID ---------- */

export interface IdGenerator {
  /** UUID v7（時刻順に並ぶ） */
  newId(): string;
}

/* ---------- ファイル保存 ---------- */

export interface StoredObject {
  key: string;
  size: number;
  contentType: string;
}

export interface ObjectStorage {
  put(key: string, body: Uint8Array, contentType: string): Promise<StoredObject>;
  /** span を渡せば、その部分だけを読む。span は中身の中に収まっていること */
  get(key: string, span?: ByteSpan): Promise<{ body: Uint8Array; contentType: string } | null>;
  head(key: string): Promise<StoredObject | null>;
  /** ないキーを消しても失敗しない */
  delete(key: string): Promise<void>;
}

/**
 * ストレージの、消してよいかもしれない実体の予約。添付とアイコンとリンクのカードの画像が共通で使う。
 * 書くのは、実体を置く前（登録と同じトランザクションで消す）と、参照をやめるとき（同じトランザクションで書く）。
 * そのため、参照中の実体の予約は残らない
 */
export interface StorageCleanupRepository {
  /** storageKey の実体を、dueAt を過ぎたら回収するよう予約する。もうあれば書き直す（回収が始まっていても、また回収する） */
  reserve(storageKey: string, dueAt: Date): Promise<void>;
  /**
   * 期限が now までの予約を、期限の古い順に 1 件選んで回収を始め、そのキーを返す。なければ null。
   * 始めたことを確定してから返すので、返したキーの実体はもう登録できない。同じ予約を同時に 2 つの呼び出しには返さない。
   * 途中で止まるか失敗しても、release しなければ retryAt を過ぎてからまた返す
   */
  claimDue(now: Date, retryAt: Date): Promise<string | null>;
  /** 回収を終えた予約を消す。始めたあとに予約し直されていれば残す */
  release(storageKey: string): Promise<void>;
}

/* ---------- 通知 ---------- */

/** まだ送っていない通知。画面だけで知らせる種類は、初めから入らない */
export interface PendingNotification extends NotificationTarget {
  kind: MailedKind;
  id: string;
  createdAt: Date;
  /** 画面で既読にしたか */
  read: boolean;
}

/** 画面の通知の一覧の 1 行。同じ日（timeZone の暦の日）に同じノートに付いたいいねは 1 行にまとめ、ほかは通知 1 つで 1 行 */
export interface NotificationEntry extends Omit<NotificationTarget, 'recipientId' | 'kind'> {
  kind: InboxKind;
  /** まとめた通知のうち、いちばん新しいものの ID */
  id: string;
  /** まとめた通知のうち、いちばん新しいものの作成日時 */
  createdAt: Date;
  /** まとめた通知の数。いいねのほかは 1 */
  count: number;
  /** まとめた通知がすべて既読か */
  read: boolean;
}

/** 通知の一覧の位置。並びは作成日時の新しい順（同じなら ID の大きい順） */
export interface NotificationCursor {
  at: Date;
  id: string;
}

/**
 * どこまでを既読にするか。notificationId は list に同じ timeZone を渡したときの、指定した行（いいねは指定した通知までの分）、noteId はそのノートの通知（リンクの通知ならリンク元のノート）、
 * commentIds はそのコメントの通知（コメントに付いたいいねは除く）、throughId はその ID の通知と、一覧でそれより後ろに並ぶ通知
 */
export type NotificationReadTarget =
  | { notificationId: string; timeZone: string }
  | { noteId: string }
  | { commentIds: string[] }
  | { throughId: string };

/**
 * メールの結果。sent は送り終えた、dropped は知らせる意味がなくなった、expired は送れないまま時間切れになった、
 * mail_off は受け取る人がその種類のメールを止めているかそのノートをミュートしているか、画面だけで知らせる種類、read は送る前に画面で既読になった
 */
export type NotificationOutcome = 'sent' | 'dropped' | 'expired' | 'mail_off' | 'read';

/** 通知の記録。通知のモジュールが持つ */
export interface NotificationRepository {
  /** 通知をまとめて作る。同じ鍵（notificationKey）の通知がもうあるものは作らない。画面だけで知らせる種類（isInAppKind）は、送る順番を待たせないよう、初めから mail_off にする */
  add(notifications: (NotificationTarget & { id: string; key: string; at: Date })[]): Promise<void>;
  /** noteId のノートからのリンクの通知（link）に入れたリンク先を、送り終えたものも時間切れのものも含めてすべて返す。知らせる意味がなくなった（dropped）通知のものは含めない。順番は決めない */
  listNotifiedLinks(noteId: string): Promise<string[]>;
  /**
   * recipientIds のうち、noteId のノートのこと（kinds のどれか。mention は本文で呼んだこと、shared は読める人に指定したこと、invited は共同編集者に選んだこと、link はリンクしたこと）を
   * 知らせた通知の、種類・受け取った人・した人を返す。コメントで呼んだこと（commentId のある mention）は含めない。listNotifiedLinks と同じく、
   * 送り終えたものも時間切れのものも含め、dropped のものは含めない。順番は決めない
   */
  listNotified(
    noteId: string,
    kinds: MailedKind[],
    recipientIds: string[],
  ): Promise<({ kind: MailedKind } & Pick<NotificationTarget, 'recipientId' | 'actorId'>)[]>;
  /**
   * まだ送っておらず、あきらめてもいない通知を limit 件まで返す。送れなかったことのない通知を作った順（同じなら ID の小さい順）に先に
   * （大勢に送る published は、ほかの通知を待たせないよう、そのあと）、
   * 送れなかった通知をそのあとに最後に送れなかった順に並べる。送れない通知がたまっても、ほかの通知を止めないため。
   * likesUntil を付けると、それよりあとに付いたいいねを除く（続けて付いたいいねを、まとめて送るために待つ）
   */
  listPending(limit: number, likesUntil?: Date): Promise<PendingNotification[]>;
  /** まだ送っておらず、あきらめてもいない通知を 1 つ、いまの状態で返す。なければ null */
  findPending(id: string): Promise<PendingNotification | null>;
  /** target と同じノートかコメントに付いた、同じ人へのいいねの通知のうち、まだ送っておらず、あきらめても読まれてもいないものの ID をすべて返す。順番は決めない */
  listPendingLikes(
    target: Pick<NotificationTarget, 'recipientId' | 'noteId' | 'commentId'>,
  ): Promise<string[]>;
  /** ids の通知を送れなかったことを記録し、次から listPending の後ろへ回す */
  postpone(ids: string[], at: Date): Promise<void>;
  /** before より前に作った、まだ送っていない通知をすべて時間切れ（expired）にし、その数を返す */
  expirePending(before: Date, at: Date): Promise<number>;
  /** before までにメールの結果を記録した、初めて公開した知らせ（published）を消し、消した数を返す。ほかの種類と、まだ送っていないものは消さない */
  deletePublished(before: Date): Promise<number>;
  /** ids の通知に、同じメールの結果をまとめて記録する。もう記録してあるものは変えない */
  finish(ids: string[], outcome: NotificationOutcome, at: Date): Promise<void>;
  /**
   * recipientId への通知を、一覧の行にまとめて新しい順に limit 件まで返す。メールを送ったかによらず返し、dropped のものと、メールだけで知らせるもの（InboxKind でないもの）を除く。
   * unseen が true なら、まだ見ていない通知だけをまとめる。mutedNoteIds のノートの通知（リンクの通知ならリンク元のノート）は、limit 件に数える前に除く。
   * ノートやコメントがいまも読めるかは確かめない（中核が決める）
   */
  list(
    recipientId: string,
    query: {
      /** 同じ日のいいねを 1 行にまとめる、日の時間帯 */
      timeZone: string;
      after?: NotificationCursor;
      limit: number;
      unseen?: boolean;
      unread?: boolean;
      comments?: boolean;
      mutedNoteIds?: string[];
    },
  ): Promise<{ items: NotificationEntry[]; next: NotificationCursor | null }>;
  /**
   * recipientId への通知のうち、throughId の通知と、一覧でそれより後ろに並ぶまだ見ていない通知を、見たことにする。既読にはしない。
   * throughId が recipientId への通知でなければ（ID の形が正しくないときも）何もしない
   */
  markSeen(recipientId: string, throughId: string, at: Date): Promise<void>;
  /** recipientId への通知のうち target のものを既読にする（見たことにもなる）。もう既読なら日時を変えない。ID の形が正しくなければ何もしない */
  markRead(recipientId: string, target: NotificationReadTarget, at: Date): Promise<void>;
  /** 鍵（notificationKey）が key の通知を、だれへのものでも既読にする（見たことにもなる）。なければ何もしない */
  markKeyRead(key: string, at: Date): Promise<void>;
}

/** 週次のお知らせの結果。sent は送った、skipped は送らないことにした、failed は送れなかった（次の回に送り直す） */
export type WeeklyMailOutcome = 'sent' | 'skipped' | 'failed';

/** 週次のお知らせの記録。通知のモジュールが持つ。1 人につき最後の週の分だけを残す */
export interface WeeklyMailRepository {
  /** week（最初の日、YYYY-MM-DD）の週の記録をすべて返す。順番は決めない */
  list(week: string): Promise<{ recipientId: string; outcome: WeeklyMailOutcome; at: Date }[]>;
  /** recipientId の記録を week の結果に書き換える。前の週の記録は残さない */
  record(week: string, recipientId: string, outcome: WeeklyMailOutcome, at: Date): Promise<void>;
}

/* ---------- メール ---------- */

/** 送るメール。本文は平文だけにし、HTML のメールは送らない。差出人は送る口の設定で決める */
export interface Mail {
  to: string;
  subject: string;
  text: string;
}

/** メールを送る口。相手のサーバーが受け取らなければ投げる */
export interface Mailer {
  send(mail: Mail): Promise<void>;
}

/** 決めた接続先へメールを渡す口。渡せなければ MailDeliveryError を投げる */
export interface MailSender {
  send(connection: MailConnection, mail: Mail): Promise<void>;
}

/* ---------- イベント ---------- */

/** イベントを受け取って動く処理。同じイベントを何度受け取っても、同じ結果になるようにする */
export type EventHandler = (event: DomainEvent) => Promise<void>;

/** 受け取る側が失敗し、まだ配り終えていないイベント */
export interface FailedDelivery {
  id: string;
  event: DomainEvent;
  /** 続けて失敗した回数 */
  attempts: number;
  /** 最後の失敗の分類（failureReason）。失敗の文は、ノートの本文を含みうるので持たない */
  reason: string;
  /** 次に試す時刻。上限まで失敗して隔離したら null */
  nextAttemptAt: Date | null;
}

/** 配信の結果 */
export interface DeliveryResult {
  /** 渡し終えて配信済みにした数 */
  delivered: number;
  /** 受け取る側が失敗したイベント */
  failed: FailedDelivery[];
}

/** アウトボックスのいまの状態 */
export interface OutboxStatus {
  /** まだ配っていないイベントの数（再試行を待っているものを含み、隔離したものを含まない） */
  pending: number;
  /** pending のうち、失敗して再試行を待っているイベントの数 */
  retrying: number;
  /** 隔離したイベントの数 */
  quarantined: number;
  /** pending のうち、最も古いイベントを記録した時刻。なければ null */
  oldestPendingAt: Date | null;
  /** 隔離したイベントと再試行を待っているイベント。隔離したものを先に、それぞれ記録した順 */
  failed: FailedDelivery[];
}

/**
 * アウトボックスに記録したイベントを、受け取る側へ配る口。記録するのは、ノート・コメント・いいね・添付ファイルの保存の口が更新と同じトランザクションで行う
 */
export interface EventOutbox {
  /**
   * まだ配っていないイベントを記録した順（同じトランザクションで記録したものどうしの順は決めない）に limit 件まで取り出し、
   * 1 件ずつ handle に渡して、渡し終えたものを配信済みにする。
   * - handle が失敗したイベントは、失敗を数えて次に試す時刻（nextDeliveryAt）を決め、上限なら隔離する。投げずに結果で返す
   * - 同じ順序の鍵（orderKeyOf）のイベントは追い越さない。再試行を待っているイベントと同じ鍵のイベントは待ち時間が過ぎるまで取り出さず、
   *   取り出したあとに失敗した鍵の残りは、この呼び出しでは渡さない。隔離したイベントは、同じ鍵のイベントを待たせない
   * - 配信済みにする前に止まったら（DB の障害を含む）、失敗を数えず、次の呼び出しで同じイベントをもう一度渡す。DB の障害は投げる
   * - 配るのは同時に 1 つだけ。ほかの呼び出しが配っている途中なら、何も渡さない
   */
  deliver(limit: number, now: Date, handle: EventHandler): Promise<DeliveryResult>;
  /** いまの状態。failed は limit 件まで返す */
  status(limit: number): Promise<OutboxStatus>;
  /**
   * now に deliver が渡すはずのイベントのうち、最も古い記録の時刻。なければ null。
   * 再試行を待っているイベント（同じ鍵の続きも）と隔離したイベントは数えないので、1 件が失敗し続けても古くならない
   */
  oldestDueAt(now: Date): Promise<Date | null>;
  /**
   * 隔離したイベントを、まだ失敗していないものとして次の配信に乗せる。隔離していなければ何もしないので、何度呼んでも同じ。
   * イベントがなければ false
   */
  retry(id: string): Promise<boolean>;
  /** before までに配り終えたイベントを消し、消した数を返す。まだ配っていないイベントは、隔離したものも、いつ記録したかによらず残す */
  deleteDelivered(before: Date): Promise<number>;
}

/* ---------- Webhook ---------- */

/** 署名に使う秘密の値。新しいものから並ぶ。署名のない知らせを送らないよう、空にできない型にする */
export type WebhookSecrets = [string, ...string[]];

/** 送っている途中の送り先と、それを取った送信の期限。期限が切れてほかの送信が取ると、claimedUntil で見分ける */
export interface WebhookClaim {
  id: string;
  claimedUntil: Date;
}

/** 知らせを送る時刻が来て、送っている途中にした送り先 */
export interface DueWebhook extends WebhookClaim {
  url: string;
  /** 署名に使う秘密の値。新しい順で、交換してからしばらくは前の値も入る。いまの値を読めなければ null */
  secrets: WebhookSecrets | null;
  /** 続けて失敗した回数 */
  attempts: number;
}

/**
 * Webhook の送り先と、変更履歴（NoteRepository.listChanges）のどこまで知らせたか。
 * ないか、形の正しくない ID の送り先に書く操作は、何もしない（送っている間に消されることがあるので、失敗にしない）
 */
export interface WebhookRepository {
  /** 作った日時の新しい順（同じなら ID の大きい順）にすべて返す */
  list(): Promise<Webhook[]>;
  /**
   * 送り先を足し、足したものと、署名に使う秘密の値（登録した人に一度だけ見せる）を返す。監査ログも同じトランザクションで書く。
   * 署名には元の値が要るので、ハッシュではなく暗号化して保存する
   */
  create(
    webhook: { id: string; url: string; createdBy: string; createdAt: Date },
    audit: AuditEntry,
  ): Promise<{ webhook: Webhook; secret: string }>;
  /**
   * 署名に使う秘密の値を新しくし、送り先と新しい値を返す。前の値は previousUntil まで claimDue で一緒に渡す。
   * 続けて交換しても、期限の前の値は捨てない（応答が届かずにやり直しても、受け取る側に入っている値で確かめられる）。
   * 返す previousUntil は、残っている前の値の期限のうちいちばん早いもの。どの前の値も、そこまでは使える。
   * いまの値を読めなければ、previousUntil は null で、再送を待っていてもすぐ送るようにする。
   * 監査ログも同じトランザクションで書く。送り先がなければ何も書かずに null
   */
  rotateSecret(
    id: string,
    times: { now: Date; previousUntil: Date },
    audit: (url: string) => AuditEntry,
  ): Promise<{ webhook: Webhook; secret: string; previousUntil: Date | null } | null>;
  /** 送り先を消し、消した送り先の URL から作る監査ログを同じトランザクションで書く。もうなければ何も書かない */
  delete(id: string, audit: (url: string) => AuditEntry): Promise<void>;
  /** 失敗して再送を待っている送り先を now に送るようにする。待っていなければ何もしない。送り先がなければ false */
  retry(id: string, now: Date): Promise<boolean>;
  /**
   * latestSeq までの変更をまだ知らせていない（まだ一度も届いていないものを含む）送り先のうち、再送を now より後まで待っていないものを、
   * until まで送っている途中にして返す。now に送っている途中の送り先は返さない。同時に呼んでも、1 つの送り先を受け取るのは 1 つだけ。
   * 送っている途中は、受け取ったもので recordDelivered か recordFailed を呼ぶと終わる
   */
  claimDue(latestSeq: number, now: Date, until: Date): Promise<DueWebhook[]>;
  /**
   * seq までの変更を at に知らせ終えたことにし、失敗の記録を消す。もっと先まで知らせてあれば、知らせた位置は戻さない。
   * 期限が切れてほかの送信が取っていても、届いたことは記録するが、その送信は途中のままにする
   */
  recordDelivered(claim: WebhookClaim, seq: number, at: Date): Promise<void>;
  /**
   * seq までの変更を知らせられなかったことを記録する。期限が切れてほかの送信が取っていれば、何もしない。
   * その間にほかの送信が seq まで知らせ終えていれば、失敗は残さず、送っている途中だけを終える
   */
  recordFailed(
    claim: WebhookClaim,
    seq: number,
    failure: { attempts: number; reason: WebhookFailure; nextAttemptAt: Date },
  ): Promise<void>;
}

/** 送った結果。code は CONNECTION_FAILED の原因を調べるためのコード（ECONNREFUSED など）で、分からなければ null */
export type WebhookSendResult =
  { kind: 'delivered' } | { kind: 'failed'; reason: WebhookFailure; code: string | null };

/** 送り先へ知らせを送る口。受け取った側が確かめられるよう、secrets のそれぞれで署名する。届かなくても投げず、結果で返す */
export interface WebhookSender {
  send(
    target: { url: string; secrets: WebhookSecrets },
    message: WebhookMessage,
  ): Promise<WebhookSendResult>;
}

/* ---------- 外のサイトのリンクのカード ---------- */

/** カードの画像。ストレージの link-cards/{ID} に置く */
export interface LinkCardImage extends ImageSize {
  id: string;
  contentType: ImageContentType;
}

/** リンク先のページから読んだ、カードに出すもの */
export interface LinkCardContent {
  title: string;
  description: string | null;
  image: LinkCardImage | null;
}

/** ノートの本文に出すカード。url は本文のリンク先から # の先を除いたもの */
export interface LinkCard extends LinkCardContent {
  url: string;
}

/** 読めなかったときに残すもの。nextAttemptAt が null なら、もう読まない */
export interface LinkCardRetry {
  /** 続けて失敗した回数 */
  attempts: number;
  nextAttemptAt: Date | null;
}

/** 読む時刻の来たページ */
export interface DueLinkCard {
  url: string;
  /** 続けて失敗した回数 */
  attempts: number;
}

/**
 * 外のサイトのリンクのカードの保存（link_cards・note_link_cards）。カードは URL ごとに 1 つで、同じ URL を書いたノートが共有する。
 * ノートが使うカードには、そのノートのコメントのリンクも含む。どのノートも使わなくなったカードは、使うのをやめる変更と一緒に消し、画像の回収を予約する
 */
export interface LinkCardRepository {
  /**
   * noteId のノートが使うカードを urls に置き換える。このノートが使い始めた URL と、使い始めてからまだ読めていない URL と、
   * staleBefore より前に読んだ URL は、now に読むよう予約する。staleBefore が null なら、予約するのは使い始めた URL だけ。前から使っている URL に予約があれば、その予約は変えない
   */
  replaceNote(
    noteId: string,
    urls: string[],
    at: { now: Date; staleBefore: Date | null },
  ): Promise<void>;
  /**
   * noteId のノートが使うカードのうち、このノートが使い始めてからページを読めたもの。順は決めない。
   * ほかのノートのために前に読んだものは返さない。すぐに返すと、ほかの人の非公開ノートにその URL があると分かる
   */
  listForNote(noteId: string): Promise<LinkCard[]>;
  /** 読む時刻が now までのページを、古い順に limit 件まで返す */
  listDue(now: Date, limit: number): Promise<DueLinkCard[]>;
  /**
   * 読んだものを保存する。listedAt は、この URL を取り出した listDue に渡した時刻で、カードを読んだ日時になる。画像があれば、その置く前の予約を同じトランザクションで消し、前の画像の回収を予約する。
   * image が 'keep' なら、前の画像を残す。retry があれば（画像だけを読めなかった）、その時刻に読み直し、なければ読む予約を消す。
   * 取り出したあとにほかのノートが使い始めて入った予約（listedAt より後のもの）は、どちらの場合も残す。使い始める前に読んだ内容を見せず、読み直す回数も 0 から数えるため。
   * 読んでいる間にどのノートも使わなくなっていれば、何も保存せずに conflict。画像の回収がもう始まっていれば、何も保存せずに false
   */
  recordRead(
    url: string,
    content: Omit<LinkCardContent, 'image'> & { image: LinkCardImage | 'keep' | null },
    at: { listedAt: Date; retry: LinkCardRetry | null },
  ): Promise<boolean | 'conflict'>;
  /** 読めなかったことを記録する。前に読めたものは残す。取り出したあと（listedAt より後）に入った予約があれば、何も変えない */
  recordFailed(url: string, retry: LinkCardRetry, listedAt: Date): Promise<void>;
  /** storageKey の実体を、いまのカードが使っているか */
  usesStorageKey(storageKey: string): Promise<boolean>;
}

/** ページを読んだ結果。文字は相手の書いたままで、image は画像とは限らないバイト列か、画像を読めなかったわけ（なければ null） */
export type LinkPageResult =
  | {
      kind: 'page';
      title: string | null;
      description: string | null;
      image: Uint8Array | LinkPageFailure | null;
    }
  | { kind: 'failed'; reason: LinkPageFailure };

/** 外のサイトのページを読む口。ノートを書ける人ならだれでも URL を選べるので、公開されたサイトのほかにはつながない */
export interface LinkPageReader {
  /** allows は、管理者が除いていない URL か。転送先と画像も、つなぐ前に確かめる */
  read(url: string, allows: (url: string) => boolean): Promise<LinkPageResult>;
}

/* ---------- ジョブ処理 ---------- */

/** ジョブ処理が動いているかを、外から確かめる口 */
export interface JobMonitor {
  /** どれかのジョブが最後に成功した日時。1 度もなければ null */
  lastCompletedAt(): Promise<Date | null>;
}

/* ---------- バックアップ ---------- */

/** バックアップが取れているかを確かめる口。取るのは配布物のスクリプト（deploy/backup.sh） */
export interface BackupMonitor {
  /** 最後に取れた日時。1 度もなければ null */
  lastCompletedAt(): Promise<Date | null>;
}

/* ---------- 時計 ---------- */

export interface Clock {
  now(): Date;
}
