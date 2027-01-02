import { sql } from 'drizzle-orm';
import {
  type AnyPgColumn,
  bigint,
  bigserial,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  smallint,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from 'drizzle-orm/pg-core';

/**
 * DB のスキーマ。表と列の意味、制約、持つ理由の正本。
 * テーブルはモジュールごとに持ち主を決め、書き込むのは持ち主のモジュールだけ。
 * テーブルは使う機能を入れるときに、その機能と同じプルリクエストで足す。
 * ID は UUID v7（アプリ側で生成）。
 */

const id = () => uuid('id').primaryKey();
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const visibilityEnum = pgEnum('visibility', ['public', 'restricted', 'private']);
/** 本の公開範囲。ノートと違い「指定した人だけ」はない */
export const bookVisibilityEnum = pgEnum('book_visibility', ['public', 'private']);
export const authorTypeEnum = pgEnum('author_type', ['human', 'agent']);
export const noteStatusEnum = pgEnum('note_status', ['normal', 'outdated']);
/** ノートの本文の種類。下書きか公開中の版 */
export const noteBodyEnum = pgEnum('note_body', ['draft', 'published']);
export const userRoleEnum = pgEnum('user_role', ['member', 'admin']);
/** ユーザーの状態。pending は管理者の承認待ち（設定 LOGIN_REQUIRE_APPROVAL のとき、初めてログインした人） */
export const userStatusEnum = pgEnum('user_status', ['active', 'pending', 'disabled']);
export const editorModeEnum = pgEnum('editor_mode', ['source', 'live']);
export const feedKindEnum = pgEnum('feed_kind', ['new', 'update']);
export const notificationKindEnum = pgEnum('notification_kind', [
  'comment',
  'reply',
  'mention',
  'shared',
  'invited',
  'like',
  'link',
  'published',
  'suggested',
  'suggestion_decided',
]);
export const publishedMailsEnum = pgEnum('published_mails', ['all', 'following', 'off']);
export const notificationOutcomeEnum = pgEnum('notification_outcome', [
  'sent',
  'dropped',
  'expired',
  'mail_off',
  'read',
]);
/** 閲覧の経路。画面（web）、REST の API（api）、MCP（mcp） */
export const viewChannelEnum = pgEnum('view_channel', ['web', 'api', 'mcp']);
/** 表示する言語 */
export const localeEnum = pgEnum('locale', ['ja', 'en']);
export const auditActionEnum = pgEnum('audit_action', [
  'user.role_changed',
  'user.approved',
  'user.disabled',
  'user.enabled',
  'user.access_revoked',
  'user.notes_transferred',
  'note.read_by_admin',
  'settings.changed',
  'settings.login_changed',
  'settings.mail_changed',
  'settings.mail_template_changed',
  'settings.sso_changed',
  'settings.semantic_search_changed',
  'settings.announcement_changed',
  'settings.site_guide_changed',
  'settings.usage_records_changed',
  'webhook.created',
  'webhook.deleted',
  'webhook.secret_rotated',
  'user.sso_linked',
  'user.login_blocked',
  'user.login_link_used',
  'token.issued',
  'token.revoked',
  'notes.exported',
]);
export const revisionTriggerEnum = pgEnum('revision_trigger', [
  'idle',
  'leave',
  'max_duration',
  'publish',
  'agent',
  'restore',
  'interrupted',
]);

/* ---------- 認証・ユーザー ---------- */

export const users = pgTable('users', {
  id: id(),
  /** ログインに使うメールアドレス（小文字などにまとめたもの） */
  email: text('email').notNull().unique(),
  handle: text('handle').notNull().unique(),
  displayName: text('display_name').notNull(),
  status: userStatusEnum('status').notNull().default('active'),
  role: userRoleEnum('role').notNull().default('member'),
  editorMode: editorModeEnum('editor_mode'),
  /** 本人が選んだ表示する言語。選んでいなければ null */
  locale: localeEnum('locale'),
  /** アイコンの画像の ID（ストレージの avatars/{ID}）。上げていなければ null */
  avatarId: uuid('avatar_id'),
  /** 通知の種類（notification_kind）ごとに、メールで受け取るか */
  mailOnComment: boolean('mail_on_comment').notNull().default(true),
  mailOnReply: boolean('mail_on_reply').notNull().default(true),
  mailOnMention: boolean('mail_on_mention').notNull().default(true),
  mailOnShared: boolean('mail_on_shared').notNull().default(true),
  mailOnInvited: boolean('mail_on_invited').notNull().default(true),
  mailOnLike: boolean('mail_on_like').notNull().default(true),
  mailOnLink: boolean('mail_on_link').notNull().default(true),
  /** 新しいノート（ほかの人が初めて公開したノート）のメールの受け取り方。すべて（all）か、フォローしている人かタグのノートだけ（following）か、受け取らない（off） */
  mailOnPublished: publishedMailsEnum('mail_on_published').notNull().default('all'),
  /** 週次のお知らせを受け取るか */
  mailOnWeekly: boolean('mail_on_weekly').notNull().default(true),
  /** 本人が表示名を決めた日時。null ならまだで、ログインのあとに初回の画面で決めてもらう */
  profileConfirmedAt: timestamp('profile_confirmed_at', { withTimezone: true }),
  /** 「このサイトについて」を開いたか、トップの案内のカードを閉じたか */
  siteGuideSeen: boolean('site_guide_seen').notNull().default(false),
  /** 人のページに出す自己紹介（所属や役割・ひとこと・最近の興味）。書いていなければ空 */
  affiliation: text('affiliation').notNull().default(''),
  bio: text('bio').notNull().default(''),
  interests: text('interests').array().notNull().default([]),
  /** 最近の興味を最後に変えた日時。興味が空なら null */
  interestsUpdatedAt: timestamp('interests_updated_at', { withTimezone: true }),
  /** 人のページの「まず読んでほしいノート」に選んだノートの ID（選んだ順）。ノートはほかのモジュールのものなので外部キーにせず、読むときに確かめる */
  pickedNoteIds: uuid('picked_note_ids').array().notNull().default([]),
  disabledAt: timestamp('disabled_at', { withTimezone: true }),
  /** 管理者がアクセスを一括で失効させた回数。途中のログインが、失効のあとに終わらないようにする */
  accessGeneration: integer('access_generation').notNull().default(0),
  createdAt: createdAt(),
});

export const userIdentities = pgTable(
  'user_identities',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    provider: text('provider').notNull(), // メールのコードなら 'email'、SSO なら ID プロバイダーの発行者（URL）
    subject: text('subject').notNull(),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
  },
  (t) => [uniqueIndex('user_identities_provider_subject').on(t.provider, t.subject)],
);

export const apiTokens = pgTable('api_tokens', {
  id: id(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  name: text('name').notNull(),
  tokenHash: text('token_hash').notNull().unique(),
  scopes: text('scopes').array().notNull(), // 'notes:read' | 'notes:suggest' | 'notes:draft' | 'notes:write' | 'usage:read'
  lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: createdAt(),
});

/**
 * 一時 URL の秘密の値。発行に使ったトークンの持ち主として、ファイルを上げるか、downloadPath のファイルを読むことだけができる。
 * 表の名前は、アップロードだけだったときのもの
 */
export const uploadSecrets = pgTable('upload_secrets', {
  /** 秘密の値のハッシュ値（SHA-256） */
  secretHash: text('secret_hash').primaryKey(),
  tokenId: uuid('token_id')
    .notNull()
    .references(() => apiTokens.id),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  /** ダウンロード用なら、読めるただ 1 つのファイルのパス。アップロード用なら null */
  downloadPath: text('download_path'),
});

/**
 * トークンからの依頼。本人が画面で確かめて実行し、結果をトークンの側が受け取る。
 * 結果には本人か管理者しか読めない内容が入るので、短い時間で消す（OPERATION_REQUEST_KEPT_MS）
 */
export const operationRequests = pgTable(
  'operation_requests',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id),
    tokenId: uuid('token_id')
      .notNull()
      .references(() => apiTokens.id),
    /** 操作の名前（契約の道を . でつないだもの） */
    operation: text('operation').notNull(),
    input: jsonb('input').notNull(),
    state: text('state', { enum: ['pending', 'running', 'succeeded', 'failed', 'cancelled'] })
      .notNull()
      .default('pending'),
    /** 実行した結果（succeeded なら result、failed なら error） */
    outcome: jsonb('outcome'),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    index('operation_requests_token_id_idx').on(t.tokenId),
    index('operation_requests_created_at_idx').on(t.createdAt),
  ],
);

/** 画面のログインのセッション。秘密の値は Cookie にだけ置き、ここにはその SHA-256 を保存する */
export const sessions = pgTable('sessions', {
  id: id(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  /** 本人だと確かめた時刻。ID プロバイダーが知らせないときと、この列を足す前のセッションは null */
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  createdAt: createdAt(),
});

/** 種類のある関係の中身（中核の NoteRelation と同じ形） */
interface NoteRelationColumn {
  kind: 'exception_to' | 'supplements' | 'depends_on' | 'resolves';
  condition: string | null;
  source: { heading: string | null; evidence: string };
  target: { noteId: string; revision: number; heading: string | null; evidence: string };
}

/**
 * ログインの試行の回数（回数制限）。ユーザー名の欄にパスワードを打つ人もいるので、
 * 数える単位（まとめたユーザー名）はそのまま置かず SHA-256 を保存する
 */
/** ログインのコード。アドレスごとに最新の 1 つだけを持つ */
export const loginCodes = pgTable('login_codes', {
  email: text('email').primaryKey(),
  /** コードを頼んだブラウザーの Cookie に入れた秘密の値のハッシュ値（SHA-256） */
  challengeHash: text('challenge_hash').notNull().unique(),
  /** コードのハッシュ値（SHA-256） */
  codeHash: text('code_hash').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  /** コードが合ったら、このアドレスの人につなぐ SSO の ID（発行者と subject）。ログインのコードならどちらも空 */
  ssoIssuer: text('sso_issuer'),
  ssoSubject: text('sso_subject'),
});
/** ノートの種類のある関係の並び（中核の NoteRelation と同じ形）。相手は外部キーにせず、読むときに読めるかを必ず確かめる */
const noteRelationList = (name: string) =>
  jsonb(name).$type<(NoteRelationColumn & { id: string })[]>().notNull().default([]);

/** サーバーで発行した、1 回限りのログインのリンク。アドレスごとに最新の 1 つだけを持つ */
export const loginLinks = pgTable('login_links', {
  email: text('email').primaryKey(),
  /** リンクに入れた秘密の値のハッシュ値（SHA-256） */
  tokenHash: text('token_hash').notNull().unique(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});
export const loginAttempts = pgTable('login_attempts', {
  keyHash: text('key_hash').primaryKey(),
  count: integer('count').notNull(),
  /** 窓の終わり。この時刻から数え直す */
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
});

/* ---------- ノート ---------- */

export const notes = pgTable(
  'notes',
  {
    id: id(),
    /** 通し番号（作った順に振り、変わらない）。本文の #番号 はこれでノートを指す */
    number: bigserial('number', { mode: 'number' }).notNull(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    /** 「今日のメモ」を開いた日（全体設定の時間帯）。従来のノートは題だけでは通常の投稿と区別できないので空のままにする */
    dailyDate: date('daily_date', { mode: 'string' }),
    // ゴミ箱ではその日を空け、復元時に選べるよう元の日付だけ保持する。
    trashedDailyDate: date('trashed_daily_date', { mode: 'string' }),
    /** ゴミ箱や引き継ぎで日付との対応を外しても、作った人の利用日を統計に残す */
    createdAsDailyNote: boolean('created_as_daily_note').notNull().default(false),
    /** ほかの人に引き継いだノートの、最初の持ち主。引き継いでいなければ null。書いたことや公開したことの統計は、この人のものとして数える */
    originalOwnerId: uuid('original_owner_id').references(() => users.id),
    /** 複製したノートの、もとの下書きに書いた人。版の著者は複製した人になるので別に持つ。内部リンクを解決するとき、版の著者と合わせて使う */
    inheritedWriterIds: uuid('inherited_writer_ids').array().notNull().default([]),
    createdByType: authorTypeEnum('created_by_type').notNull(),
    lastEditedByType: authorTypeEnum('last_edited_by_type').notNull(),
    /** 下書き（本人だけが見る）のタイトルと本文。ほかの人には公開中の版（published_revision_id）を見せる */
    title: text('title').notNull().default(''),
    /** 下書きのタグ（付けた人の表記、付けた順）。公開すると公開する版に写り、note_tags に入る */
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    /** tags のタグを比べる鍵（tags.key と同じもの、tags と同じ順）。自分のノートを下書きのタグで絞り込むのに使う。tags と必ず一緒に書く */
    tagKeys: text('tag_keys').array().notNull().default(sql`'{}'::text[]`),
    /** 下書きの絵文字（絵文字 1 文字）。付けていなければ null。公開すると公開する版に写る */
    emoji: text('emoji'),
    /** 下書きの「AI 生成の印」（書いた人の申告。本文の半分以上を AI が書いたときの目安）。公開すると公開する版に写る */
    aiGenerated: boolean('ai_generated').notNull().default(false),
    body: text('body').notNull().default(''),
    /** 下書きの、ほかのノートとの種類のある関係（付けた順）。公開すると公開する版に写り、note_relations に相手が入る */
    relations: noteRelationList('relations'),
    /**
     * ほかのノートがこのノートに付けた関係のうち、持ち主がこのノートから外したもの（関係の ID）。
     * 付けたノートの版は変えられないので、外したことはこちらに持つ。もうない関係の ID が残っても、どこにも出ない
     */
    hiddenRelationIds: text('hidden_relation_ids').array().notNull().default([]),
    visibility: visibilityEnum('visibility').notNull().default('public'),
    status: noteStatusEnum('status').notNull().default('normal'),
    /**
     * 「この情報は古い」としたノートの、代わりに読む新しいノート。選んでいなければ null。
     * 外部キーにしない。完全に消したノートの ID が残っても、読むときに読む人が読めるかを必ず確かめるので、案内が出ないだけで済む。
     * 古いとしていなければ null にする（changedStatus）。この列を知らない前の版に戻しても書けるよう、制約にはしない
     */
    successorId: uuid('successor_id'),
    /** 最新の版 */
    currentRevisionId: uuid('current_revision_id'),
    /** 公開中の版。まだ公開していなければ null */
    publishedRevisionId: uuid('published_revision_id'),
    /** 公開中の版を公開した日時。公開し直すと変わる。まだ公開していなければ null */
    publishedAt: timestamp('published_at', { withTimezone: true }),
    /** 初めて公開した日時（公開範囲は問わない）。公開し直しても変えない。まだ公開していなければ null。読む画面の「投稿」に使う */
    firstPublishedAt: timestamp('first_published_at', { withTimezone: true }),
    /**
     * 初めてほかの人に見せた（公開ノートとして公開したか、公開したあとに公開ノートにした）日時。見せていなければ null。
     * そのあと非公開にしても公開し直しても変えない。書く人の統計の「公開した人」に使う
     */
    firstSharedAt: timestamp('first_shared_at', { withTimezone: true }),
    /** 持ち主が自分のノートの一覧（GET /me/notes）の先頭に留めているか。ほかの人には見せない */
    pinned: boolean('pinned').notNull().default(false),
    /** コメントを受け付けるか。持ち主が選ぶ。受け付けなくしても、すでにあるコメントは残る */
    acceptsComments: boolean('accepts_comments').notNull().default(true),
    version: integer('version').notNull().default(0),
    /** 引き継ぎの照合用。作成時は 0。その後は編集を新しく始めるたびに増やし、同じ編集の保存では変えない */
    sessionGeneration: integer('session_generation').notNull().default(0),
    /**
     * 編集中のセッションの人・開始・最終編集。セッションが開いていなければ 3 つとも null。最終編集だけが null なら、引き継いでから
     * まだ書いていない。この列を知らない前の版が開いたセッションでは、人だけが null か、前に編集していた人のまま残る
     * （postgres.ts の openSession）。前の版に戻しても書けるよう、そろっていることを制約にしない
     */
    sessionEditorId: uuid('session_editor_id').references(() => users.id),
    sessionStartedAt: timestamp('session_started_at', { withTimezone: true }),
    lastEditedAt: timestamp('last_edited_at', { withTimezone: true }),
    lastFeedAt: timestamp('last_feed_at', { withTimezone: true }),
    /** 公開し直さずに、読める人を最後に増やした日時（中核の widensAudience）。一度も増やしていなければ空 */
    audienceWidenedAt: timestamp('audience_widened_at', { withTimezone: true }),
    trashGeneration: integer('trash_generation').notNull().default(0),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
    purgeAfter: timestamp('purge_after', { withTimezone: true }),
    /** 作成の要求の Idempotency-Key と、その要求の中身の指紋。付いていなければ null。期限はなく、ノートとともに残る */
    idempotencyKey: text('idempotency_key'),
    idempotencyFingerprint: text('idempotency_fingerprint'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('notes_owner').on(t.ownerId),
    uniqueIndex('notes_number').on(t.number),
    uniqueIndex('notes_daily_date')
      .on(t.ownerId, t.dailyDate)
      .where(sql`${t.dailyDate} is not null`),
    // 同じ人の同じ key の作成を 1 つにする。条件のない一意の索引にすると、owner_id を書き換える引き継ぎが行を FOR UPDATE でロックし、
    // このノートへのリンクを書く公開（FOR KEY SHARE）と待ち合う
    uniqueIndex('notes_idempotency_key')
      .on(t.ownerId, t.idempotencyKey)
      .where(sql`${t.idempotencyKey} is not null`),
    // 一覧の並び。公開したノートは公開した日時、まだ公開していないノートは下書きを更新した日時で並べる
    index('notes_listed').on(sql`coalesce(${t.publishedAt}, ${t.updatedAt})`, t.id),
    index('notes_open_session').on(t.lastEditedAt).where(sql`${t.sessionStartedAt} is not null`),
  ],
);

export const noteRevisions = pgTable(
  'note_revisions',
  {
    id: id(),
    noteId: uuid('note_id')
      .notNull()
      .references(() => notes.id),
    number: integer('number').notNull(),
    title: text('title').notNull(),
    /** 版を作った時点の下書きのタグ（付けた人の表記） */
    tags: text('tags').array().notNull().default(sql`'{}'::text[]`),
    /** 版を作った時点の下書きの絵文字。付けていなければ null */
    emoji: text('emoji'),
    /** 版を作った時点の下書きの「AI 生成の印」。版を書いたのが人か AI かは author_type */
    aiGenerated: boolean('ai_generated').notNull().default(false),
    body: text('body').notNull(),
    /** 版を作った時点の下書きの関係 */
    relations: noteRelationList('relations'),
    /** 公開するときに本文を変換・無害化した HTML。閲覧時はこれを返すだけ。公開したことのない版は null */
    renderedHtml: text('rendered_html'),
    /** 公開するときに本文から取り出した見出し（出現順）。見出しの節を原文から切り出すのに使う。公開したことのない版は null */
    headings:
      jsonb('headings').$type<{ depth: number; text: string; anchor: string; offset: number }[]>(),
    /**
     * 公開するときに本文から作った書き出しの平文（見出し・コード・画像・カードを除く）。内部リンクの下見に出す。
     * 公開したことのない版と、この列を足す前に公開した版は null（公開し直すと入る）
     */
    excerpt: text('excerpt'),
    authorId: uuid('author_id')
      .notNull()
      .references(() => users.id),
    authorType: authorTypeEnum('author_type').notNull(),
    tokenId: uuid('token_id').references(() => apiTokens.id),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
    endedAt: timestamp('ended_at', { withTimezone: true }).notNull(),
    charsAdded: integer('chars_added').notNull(),
    charsRemoved: integer('chars_removed').notNull(),
    trigger: revisionTriggerEnum('trigger').notNull(),
    /** 版の内容に残っている、いちばん新しい AI の書き込みの版の番号（中核の NewRevision と同じ）。なければ null */
    agentRevision: integer('agent_revision'),
    /** 公開するときにフィードに流したか */
    feedWorthy: boolean('feed_worthy').notNull().default(false),
    /**
     * ほかの人に見せた版（公開ノートで公開した版と、公開ノートにしたときの公開中の版）なら、1 つ前に見せた版（なければ空の本文）から
     * 足した・消した文字数。見せたときに数える。見せていない版は null
     */
    sharedCharsAdded: integer('shared_chars_added'),
    sharedCharsRemoved: integer('shared_chars_removed'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('note_revisions_note_number').on(t.noteId, t.number),
    index('note_revisions_token').on(t.tokenId),
    index('note_revisions_author_day').on(t.authorId, t.createdAt),
    check(
      'note_revisions_shared_chars',
      sql`(${t.sharedCharsAdded} is null) = (${t.sharedCharsRemoved} is null)`,
    ),
  ],
);

/** ノートに付いたことのあるタグ。同じタグかは key（中核の tagKey）で比べ、見せる表記はノートごとに note_tags.name に持つ */
export const tags = pgTable('tags', {
  id: id(),
  key: text('key').notNull().unique(),
});

export const noteTags = pgTable(
  'note_tags',
  {
    noteId: uuid('note_id')
      .notNull()
      .references(() => notes.id),
    tagId: uuid('tag_id')
      .notNull()
      .references(() => tags.id),
    /** 付けた人の表記 */
    name: text('name').notNull(),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.tagId] }), index('note_tags_tag').on(t.tagId)],
);

/**
 * ノート間のリンク。公開するたびに、公開中の版の本文の内部リンクから作り直す。バックリンクに使う。
 * リンク先は公開したときに解決した ID なので、リンク先を改題しても切れない。同じノートへのリンクは何度書いても 1 行
 */
export const noteLinks = pgTable(
  'note_links',
  {
    sourceNoteId: uuid('source_note_id')
      .notNull()
      .references(() => notes.id),
    /** リンク先。公開したときに内部リンク（[[タイトル]] か /notes/{ID} へのリンク）で決まったノート。見つからなかったリンクは行にしない */
    targetNoteId: uuid('target_note_id')
      .notNull()
      .references(() => notes.id),
    /**
     * リンク元の本文で、このリンク先への最初のリンクのまわり（節の見出しと、リンクを含む一文）。バックリンクに添える。
     * 行と同じく公開するときに作り直すので、いつもリンク元の公開中の版のもの。この列を足す前に公開したままのリンクは null（公開し直すと入る）
     */
    context: jsonb('context').$type<{
      heading: { text: string; anchor: string } | null;
      sentence: string;
    }>(),
  },
  (t) => [
    primaryKey({ columns: [t.sourceNoteId, t.targetNoteId] }),
    index('note_links_target').on(t.targetNoteId),
  ],
);

/**
 * ノートの公開中の版に、種類のある関係が付いている相手。相手の側から探すための索引で、関係の中身は公開中の版（note_revisions.relations）が正本。
 * note_links と同じく、公開するときに同じトランザクションで作り直し、どちらかのノートを完全に消すときに消す
 */
export const noteRelations = pgTable(
  'note_relations',
  {
    sourceNoteId: uuid('source_note_id')
      .notNull()
      .references(() => notes.id),
    targetNoteId: uuid('target_note_id')
      .notNull()
      .references(() => notes.id),
  },
  (t) => [
    primaryKey({ columns: [t.sourceNoteId, t.targetNoteId] }),
    index('note_relations_target').on(t.targetNoteId),
  ],
);

/**
 * ノートの公開中の版の本文で呼んだ人（@ユーザー名。メンション）。note_links と同じく、公開するときに同じトランザクションで作り直し、
 * ノートを完全に消すときに消す。人はほかのモジュールのものなので外部キーにしない
 */
export const noteMentions = pgTable(
  'note_mentions',
  {
    noteId: uuid('note_id')
      .notNull()
      .references(() => notes.id),
    userId: uuid('user_id').notNull(),
    /** その人を最初に呼んだ所の一文。通知に引く。人を呼ぶだけの行などでは空 */
    sentence: text('sentence').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.noteId, t.userId] }),
    // 自分を呼んでいるノートを、未完了タスクの一覧で引く
    index('note_mentions_user').on(t.userId),
  ],
);

/**
 * 公開範囲が restricted のノートを読める人として、持ち主が指定した人。restricted でなくすときと、ノートを完全に消すときに消す。
 * 人はほかのモジュールのものなので外部キーにしない
 */
export const noteReaders = pgTable(
  'note_readers',
  {
    noteId: uuid('note_id')
      .notNull()
      .references(() => notes.id),
    userId: uuid('user_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.userId] })],
);

/** 共同編集者。持ち主が選び、下書きを読めて内容を書き換えられる。非公開ノートにはない */
export const noteCoEditors = pgTable(
  'note_co_editors',
  {
    noteId: uuid('note_id')
      .notNull()
      .references(() => notes.id),
    userId: uuid('user_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.noteId, t.userId] }),
    // 自分が共同編集者になっているノートを、自分のノートの一覧で引く
    index('note_co_editors_user').on(t.userId),
  ],
);

/** 外部連携向けの変更履歴。GET /changes はこの連番で返す */
export const noteChanges = pgTable(
  'note_changes',
  {
    seq: bigserial('seq', { mode: 'number' }).primaryKey(),
    noteId: uuid('note_id').notNull(),
    kind: text('kind').notNull(), // 'publish' | 'visibility' | 'delete' | 'status'
    at: timestamp('at', { withTimezone: true }).notNull().defaultNow(),
  },
  // ノートごとの最後の変更を引く
  (t) => [index('note_changes_note').on(t.noteId, t.seq)],
);

/**
 * ノートの下書きと公開中の版の本文が使っているファイル（本文の /files/{ID}/）と、使う本文（used_in）。ノートのモジュールが、
 * 本文を書くたび（作成・下書きの更新・公開）に同じトランザクションで作り直す。添付ファイルを読めるかの判定に使い、
 * ほかの人には公開中の版で使うものだけを見せる（下書きは持ち主と共同編集者だけが見る）。
 * ファイルは添付ファイルのモジュールのもので、本文には存在しない ID も書けるので、どちらも外部キーにしない
 */
export const noteAttachments = pgTable(
  'note_attachments',
  {
    noteId: uuid('note_id').notNull(),
    attachmentId: uuid('attachment_id').notNull(),
    usedIn: noteBodyEnum('used_in').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.noteId, t.attachmentId, t.usedIn] }),
    index('note_attachments_attachment').on(t.attachmentId),
  ],
);

/**
 * ノートの本文にファイルを書き入れた人。ノートのモジュールが、本文に新しく入ったファイルを、書くのと同じトランザクションで足す。
 * 本文から外しても残し、ノートを完全に消すときに消す（前の版に戻したときに、書き入れた人が分からなくならないように）。
 * ファイルをほかの人に見せるのは、アップロードした人が自分で書き入れたノートだけ。note_attachments と同じく、ファイルは外部キーにしない
 */
export const noteAttachmentWriters = pgTable(
  'note_attachment_writers',
  {
    noteId: uuid('note_id').notNull(),
    attachmentId: uuid('attachment_id').notNull(),
    writerId: uuid('writer_id').notNull(),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.attachmentId, t.writerId] })],
);

/**
 * 版の本文が使っているファイル。過去の版だけが使うファイルを、使われないファイルとして消さないために持つ。
 * ノートのモジュールが、版を作るのと同じトランザクションで書く。note_attachments と同じく、ファイルは外部キーにしない
 */
export const revisionAttachments = pgTable(
  'revision_attachments',
  {
    revisionId: uuid('revision_id')
      .notNull()
      .references(() => noteRevisions.id, { onDelete: 'cascade' }),
    attachmentId: uuid('attachment_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.revisionId, t.attachmentId] }),
    index('revision_attachments_attachment').on(t.attachmentId),
  ],
);

/* ---------- 添付ファイル ---------- */

/** アップロードしたファイルの情報。本体はストレージの storage_key に置く */
export const attachments = pgTable(
  'attachments',
  {
    id: id(),
    uploaderId: uuid('uploader_id')
      .notNull()
      .references(() => users.id),
    storageKey: text('storage_key').notNull(),
    /** アップロードしたときの元のファイル名 */
    filename: text('filename').notNull(),
    /** 中身から見分けた種類（MIME タイプ） */
    contentType: text('content_type').notNull(),
    /** バイト数 */
    size: integer('size').notNull(),
    /** 中身の SHA-256（16 進数の小文字） */
    sha256: text('sha256').notNull(),
    /** 画像・図・動画の、画面に出すときの縦横（ピクセル）。ほかの種類か、読めなければどちらも null */
    width: integer('width'),
    height: integer('height'),
    createdAt: createdAt(),
    /** 中身を読んだ日時。中身を読む種類（中核の READABLE_CONTENT_TYPES）でなければいつも null。読めなかったときも入れ、文字は null のまま */
    contentReadAt: timestamp('content_read_at', { withTimezone: true }),
    /** 中身を読む仕組みと、PDF への変換の仕組みが、最後に失敗した日時。まだ試していないファイルのあとに試し直す。失敗していなければ null */
    contentPostponedAt: timestamp('content_postponed_at', { withTimezone: true }),
    previewPostponedAt: timestamp('preview_postponed_at', { withTimezone: true }),
    /**
     * 中身を読むことと、PDF への変換に、そのファイルが原因かもしれない失敗をした回数。決まった回数で、読めない・変換できないファイルにする
     */
    contentFailures: integer('content_failures').notNull().default(0),
    previewFailures: integer('preview_failures').notNull().default(0),
    /** PDF のページ数。読めた PDF だけ */
    pageCount: integer('page_count'),
    /** 取り出した文字。読めたものだけ */
    extractedText: text('extracted_text'),
    /** ノートにもコメントにも使われていないと、ジョブが最初に気づいた日時。使われていれば null */
    unusedSince: timestamp('unused_since', { withTimezone: true }),
    /**
     * 書く画面の「画像を編集」で作った画像なら、もとの画像の ID と、そこに加えた編集。あとから編集し直すのに使い、アップロードした本人のほかには返さない。
     * もとの画像は、この行が残る間は消さない（ジョブが使われているものとして数える）
     */
    editSourceId: uuid('edit_source_id'),
    edit: jsonb('edit').$type<unknown>(),
  },
  (t) => [
    index('attachments_edit_source').on(t.editSourceId).where(sql`${t.editSourceId} is not null`),
    check('attachments_edit', sql`(${t.editSourceId} is null) = (${t.edit} is null)`),
    // 中身を読む種類の、まだ読んでいないファイルを選ぶ。種類の一覧は中核だけが持つので、条件に書かず列に置く
    index('attachments_pending_contents')
      .on(t.contentType, t.createdAt, t.id)
      .where(sql`${t.contentReadAt} is null`),
    // 1 人の合計を、行を読まずに索引だけで数える
    index('attachments_uploader_size').on(t.uploaderId, t.size),
    check('attachments_image_size', sql`(${t.width} is null) = (${t.height} is null)`),
    check(
      'attachments_content_read',
      sql`${t.extractedText} is null and ${t.pageCount} is null or ${t.contentReadAt} is not null and ${t.extractedText} is not null and (${t.pageCount} is not null) = (${t.contentType} = 'application/pdf')`,
    ),
  ],
);

export const attachmentVariantKind = pgEnum('attachment_variant_kind', ['pdf_cover']);

/** 添付ファイルから作ったもの（いまは PDF の表紙だけ）。本体と同じストレージに置く */
export const attachmentVariants = pgTable(
  'attachment_variants',
  {
    attachmentId: uuid('attachment_id')
      .notNull()
      .references(() => attachments.id),
    kind: attachmentVariantKind('kind').notNull(),
    storageKey: text('storage_key').notNull(),
    contentType: text('content_type').notNull(),
    width: integer('width').notNull(),
    height: integer('height').notNull(),
  },
  (t) => [primaryKey({ columns: [t.attachmentId, t.kind] })],
);

/**
 * 画面に表示するために、本体から作ったもの。本体と同じストレージに置く。
 * Word と PowerPoint は、変換した PDF とその表紙。幅の広い写真は、小さくした写真を cover の列だけに持つ。
 * 行がなければまだ作っていない。作れなかったか、写真を本体のまま送ると決めたら、作った日時だけを入れる
 */
export const attachmentPreviews = pgTable(
  'attachment_previews',
  {
    attachmentId: uuid('attachment_id')
      .primaryKey()
      .references(() => attachments.id),
    convertedAt: timestamp('converted_at', { withTimezone: true }).notNull(),
    pdfStorageKey: text('pdf_storage_key'),
    pageCount: integer('page_count'),
    coverStorageKey: text('cover_storage_key'),
    coverWidth: integer('cover_width'),
    coverHeight: integer('cover_height'),
  },
  (t) => [
    check(
      'attachment_previews_converted',
      sql`num_nulls(${t.coverStorageKey}, ${t.coverWidth}, ${t.coverHeight}) in (0, 3) and num_nulls(${t.pdfStorageKey}, ${t.pageCount}) in (0, 2) and (${t.pdfStorageKey} is null or ${t.coverStorageKey} is not null)`,
    ),
  ],
);

/* ---------- 検索（派生データ。消してもノートから作り直せる） ---------- */

/**
 * 全文検索の対象。検索のモジュールが、ノートのイベントを受けてノートの最新の状態から作る。
 * ゴミ箱に移したノートと消えたノートの行は消す。添付ファイルの文字は search_attachments に持ち、attachment_ids から引く
 */
export const searchDocuments = pgTable(
  'search_documents',
  {
    noteId: uuid('note_id').primaryKey(),
    ownerId: uuid('owner_id').notNull(),
    visibility: visibilityEnum('visibility').notNull(),
    /** 読める人として指定した人（note_readers の写し）。visibility が restricted でなければ空 */
    readerIds: uuid('reader_ids').array().notNull().default([]),
    title: text('title').notNull(),
    /** Markdown の原文 */
    body: text('body').notNull(),
    /** 公開中の版の見出し（note_revisions.headings の写し）。検索の結果に、一致したところを含む節を添えるのに使う */
    headings: jsonb('headings')
      .$type<{ depth: number; text: string; anchor: string; offset: number }[]>()
      .notNull(),
    /** 公開中の版のタグを比べる鍵（中核の tagKey）。絞り込みだけに使い、見せる表記はノートから読む */
    tagKeys: text('tag_keys').array().notNull(),
    /** 索引に入れた公開中の版の番号 */
    revision: integer('revision').notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
    /** 書いた人が「この情報は古い」としたか（notes.status の写し）。一致順で後ろにする */
    outdated: boolean('outdated').notNull().default(false),
    /** 公開中の版の「AI 生成の印」（note_revisions.ai_generated の写し）。絞り込みだけに使う */
    aiGenerated: boolean('ai_generated').notNull().default(false),
    /**
     * 公開中の版の本文が使う、中身を読む種類の添付ファイルのうち、アップロードした人が自分で書き入れたものの ID（本文に出てくる順）。
     * 添付ファイルはほかのモジュールのもので、まだ読んでいないものも入るので、外部キーにしない
     */
    attachmentIds: uuid('attachment_ids').array().notNull(),
    /** 題か、本文の読む画面に出るところにあるエラーコード（中核の errorCodeKeysIn）。つながりの、同じコードのあるノートを引くのに使う */
    errorCodes: text('error_codes').array().notNull(),
  },
  (t) => [
    // pg_bigm による日本語の部分一致検索。英字の大文字と小文字を区別しないよう、lower() に索引を張る
    index('search_documents_title_bigm').using('gin', sql`lower(${t.title}) gin_bigm_ops`),
    index('search_documents_body_bigm').using('gin', sql`lower(${t.body}) gin_bigm_ops`),
    // 語を文字に含む添付ファイルの ID の配列と重なる（&&）ノートを、索引で引く
    index('search_documents_attachment_ids').using('gin', t.attachmentIds),
    index('search_documents_error_codes').using('gin', t.errorCodes),
  ],
);

/**
 * 全文検索の対象の、添付ファイルの文字。検索のモジュールが、中身を読めたイベントを受けて添付のモジュールの口で読み直して書く。
 * 読み終えて文字のあるファイルだけを入れる。中身は読み直さない。使われない添付を消したイベントを受けて、行を消す
 */
export const searchAttachments = pgTable(
  'search_attachments',
  {
    attachmentId: uuid('attachment_id').primaryKey(),
    /** アップロードしたときの元のファイル名（検索の結果の根拠に添える） */
    filename: text('filename').notNull(),
    /** 取り出した文字（attachments.extracted_text の写し） */
    text: text('text').notNull(),
  },
  (t) => [
    index('search_attachments_text_bigm').using('gin', sql`lower(${t.text}) gin_bigm_ops`),
    index('search_attachments_filename_bigm').using(
      'gin',
      sql`lower(normalize(${t.filename}, NFC)) gin_bigm_ops`,
    ),
  ],
);

/**
 * 意味検索の埋め込みの次元（初期のモデル ruri-v3-130m の出力の次元）。次元の違うモデルに変えるときは、列と一緒にマイグレーションで変える。
 * ジョブ処理は、埋め込みを作る接続口にこの次元を渡し、違う次元の応答を失敗にする
 */
export const EMBEDDING_DIMENSIONS = 512;

/**
 * 意味検索の索引の世代。世代はモデル（名前・リビジョン・次元）と、埋め込む文字の書式・節の分け方の版で決まり（中核の embeddingGeneration）、
 * 同じ世代の埋め込みだけを比べる。ジョブ処理が作り始めるときに行を足し、初期構築の対象を作り終えたら built_at を入れて、ほかの世代の行を消す
 */
export const searchEmbeddingGenerations = pgTable('search_embedding_generations', {
  generation: text('generation').primaryKey(),
  model: text('model').notNull(),
  modelRevision: text('model_revision').notNull(),
  dimensions: integer('dimensions').notNull(),
  /** 埋め込む文字の書式の版 */
  inputFormat: integer('input_format').notNull(),
  /** 節の分け方の版 */
  chunking: integer('chunking').notNull(),
  /** 作り終えた日時。作っている途中なら空 */
  builtAt: timestamp('built_at', { withTimezone: true }),
});

/**
 * 意味検索の対象の、公開中の版の節と埋め込み。ノート×世代ごとに丸ごと入れ替える。版はノートごとに 1 つしか持たない。
 * 探すときは search_documents と note_id かつ revision が等しい行だけをつなぐので、索引の版と違う古い節は使わない。
 * ノートはほかのモジュールのもので、消えたあとも予約を受けたジョブが消すまで残るので、外部キーにしない
 */
export const searchEmbeddingChunks = pgTable(
  'search_embedding_chunks',
  {
    noteId: uuid('note_id').notNull(),
    /** 世代の行を消すと、その世代の節も消える */
    generation: text('generation').notNull(),
    /** 節の番号。本文の順に 0 から */
    idx: integer('idx').notNull(),
    /** 節を作った公開中の版の番号 */
    revision: integer('revision').notNull(),
    /** 節の見出しのアンカー。最初の見出しより前の書き出しなら空 */
    anchor: text('anchor'),
    /** 埋め込んだ本文の範囲（Markdown の原文の UTF-16 の添字。end は含まない） */
    start: integer('start').notNull(),
    end: integer('end').notNull(),
    /** L2 正規化した埋め込み。コサイン距離（<=>）で比べる */
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.noteId, t.generation, t.idx] }),
    // 既定の名前は PostgreSQL の名前の長さ（63 バイト）を超えるので、短い名前を付ける
    foreignKey({
      name: 'search_embedding_chunks_generation_fk',
      columns: [t.generation],
      foreignColumns: [searchEmbeddingGenerations.generation],
    }).onDelete('cascade'),
  ],
);

/**
 * 添付ファイルの、世代ごとの埋め込みの記録。作り終えたら embedded_at を入れる。行がなければ、まだ試していない。
 * 作る対象（ノートに付いた search_attachments の行で、作り終えた記録のないもの）はいまの中身から決めるので、予約は持たない。
 * 添付ファイルの行か世代の行を消すと、記録と節も消える
 */
export const searchAttachmentEmbeddings = pgTable(
  'search_attachment_embeddings',
  {
    attachmentId: uuid('attachment_id').notNull(),
    generation: text('generation').notNull(),
    embeddedAt: timestamp('embedded_at', { withTimezone: true }),
    /** 続けて失敗した回数 */
    attempts: integer('attempts').notNull().default(0),
    /** 次に試す時刻。失敗して再試行を待っているときだけ入る */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    /** 最後の失敗の分類（エラーの名前とコード） */
    lastError: text('last_error'),
    /** 作っている途中か。true のまま残っていれば、前に取りかかったプロセスが途中で止まった */
    inProgress: boolean('in_progress').notNull().default(false),
  },
  (t) => [
    primaryKey({ columns: [t.attachmentId, t.generation] }),
    foreignKey({
      name: 'search_attachment_embeddings_attachment_fk',
      columns: [t.attachmentId],
      foreignColumns: [searchAttachments.attachmentId],
    }).onDelete('cascade'),
    foreignKey({
      name: 'search_attachment_embeddings_generation_fk',
      columns: [t.generation],
      foreignColumns: [searchEmbeddingGenerations.generation],
    }).onDelete('cascade'),
  ],
);

/**
 * 意味検索の対象の、添付ファイルの文字の節と埋め込み。ノートではなくファイルごとに持つので、ノートを公開し直しても作り直さず、
 * 同じファイルを付けたノートどうしで使い回す。探すときは search_documents の attachment_ids でノートとつなぐ
 */
export const searchAttachmentChunks = pgTable(
  'search_attachment_chunks',
  {
    attachmentId: uuid('attachment_id').notNull(),
    generation: text('generation').notNull(),
    /** 節の番号。文字の順に 0 から */
    idx: integer('idx').notNull(),
    /** 節の文字（検索の結果の抜粋と、識別子の照合に使う） */
    text: text('text').notNull(),
    /** L2 正規化した埋め込み。コサイン距離（<=>）で比べる */
    embedding: vector('embedding', { dimensions: EMBEDDING_DIMENSIONS }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.attachmentId, t.generation, t.idx] }),
    foreignKey({
      name: 'search_attachment_chunks_embedding_fk',
      columns: [t.attachmentId, t.generation],
      foreignColumns: [
        searchAttachmentEmbeddings.attachmentId,
        searchAttachmentEmbeddings.generation,
      ],
    }).onDelete('cascade'),
  ],
);

/**
 * 埋め込みを作る予約。アウトボックスの配信がノートのイベントを受けて足し、ジョブ処理が取り出して作り終えたら消す。
 * 取り出したあとに予約し直したら ticket を新しくするので、作り終えた分の予約だけを消せる（予約し直した分は残る）。
 * 失敗したら間をあけて試し直し、続けて失敗したら隔離する
 */
export const searchEmbeddingPending = pgTable('search_embedding_pending', {
  noteId: uuid('note_id').primaryKey(),
  ticket: bigserial('ticket', { mode: 'number' }).notNull(),
  /** 世代の初期構築の対象か。世代を作り始めたときに全文検索の索引にあったノートの予約だけ true */
  initial: boolean('initial').notNull().default(false),
  /** 初めに予約した時刻。予約し直しても変えない */
  reservedAt: timestamp('reserved_at', { withTimezone: true }).notNull().defaultNow(),
  /** 続けて失敗した回数 */
  attempts: integer('attempts').notNull().default(0),
  /** 次に試す時刻。失敗して再試行を待っているときだけ入る */
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
  /** 最後の失敗の分類（エラーの名前とコード） */
  lastError: text('last_error'),
  quarantinedAt: timestamp('quarantined_at', { withTimezone: true }),
  /** 作っている途中か。true のまま残っていれば、前に取りかかったプロセスが途中で止まった */
  inProgress: boolean('in_progress').notNull().default(false),
});

/* ---------- フィード ---------- */

/**
 * フィードに流した公開。フィードのモジュールが、ノートの「公開された」と「公開範囲が変わった」のイベントを受けて書く。
 * 版で一意にし、同じイベントを何度受け取っても 1 行にする。公開ノートにする前に流した版を、公開ノートにしたときに流し直すときは、その行を書き換える。
 * ノートと版はほかのモジュールのものなので外部キーにしない。見せるかは、読むときにノートの公開範囲で確かめる
 */
export const feedItems = pgTable(
  'feed_items',
  {
    revisionId: uuid('revision_id').primaryKey(),
    /**
     * フィードに届いた順の番号。フィードはこの大きい順に並ぶ（公開した時刻の順ではない。あとから届いた項目を先頭に出し、
     * 番号で覚えた境目や続きの位置が取りこぼさないように）
     */
    seq: bigserial('seq', { mode: 'number' }).notNull(),
    noteId: uuid('note_id').notNull(),
    kind: feedKindEnum('kind').notNull(),
    /** 公開した版を書いたのが人か AI か */
    authorType: authorTypeEnum('author_type').notNull(),
    /** 書いた人が初めてほかの人に見せたノートの公開か。流したときに決める */
    firstPost: boolean('first_post').notNull().default(false),
    /** 公開ノートの項目として流したか。false の項目は、あとで公開ノートにしても、流し直すまで持ち主のほかの人には見せない */
    shared: boolean('shared').notNull().default(false),
    /** 公開した時刻か、公開ノートに変えて流したときの時刻 */
    at: timestamp('at', { withTimezone: true }).notNull(),
  },
  (t) => [uniqueIndex('feed_items_seq').on(t.seq)],
);

/**
 * タグのフォローとミュート。人とタグの組で 1 つ（同じタグはどちらか一方だけ）で、本人だけが見る。タグは比べる鍵で持ち、ノートのモジュールの tags は外部キーにしない
 * （まだノートのないタグもフォローでき、ノートからタグが外れても行は残る）。人もほかのモジュールのものなので外部キーにしない。
 * タグから人を引く索引は張らない（理由は authorFollows と同じ）
 */
export const tagFollows = pgTable(
  'tag_follows',
  {
    userId: uuid('user_id').notNull(),
    /** 比べる鍵（中核の tagKey） */
    tag: text('tag').notNull(),
    /** フォローかミュートをしたときの表記。読める公開済みのノートにタグがないときに見せる */
    name: text('name').notNull(),
    /** ミュートか。偽ならフォロー */
    muted: boolean('muted').notNull().default(false),
    /** フォローかミュートをした日時。入れ替えたら、入れ替えた日時 */
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.tag] })],
);

/**
 * 人のフォローとミュート。する人と書いた人の組で 1 つ（同じ人はどちらか一方だけ）で、本人だけが見る。書いた人はユーザー名ではなく ID で持つ（表示名を変えても続く）。
 * 人はほかのモジュールのものなので外部キーにしない。されている数を数えたり、書いた人に知らせたりしない。書いた人から引くのは、
 * ノートを初めて公開したときにメールの宛先を決める 1 回だけなので、そのための索引は張らない
 */
export const authorFollows = pgTable(
  'author_follows',
  {
    userId: uuid('user_id').notNull(),
    authorId: uuid('author_id').notNull(),
    /** ミュートか。偽ならフォロー */
    muted: boolean('muted').notNull().default(false),
    /** フォローかミュートをした日時。入れ替えたら、入れ替えた日時 */
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.authorId] })],
);

/**
 * ノートのミュート。人とノートの組で 1 つで、本人だけが見る。人とノートはほかのモジュールのものなので外部キーにしない。
 * 読むのは本人の行だけで、ノートの列の索引は、完全に消したノートの行を消すのにだけ使う（ミュートされている数を数えたり、書いた人に知らせたりしない）
 */
export const noteMutes = pgTable(
  'note_mutes',
  {
    userId: uuid('user_id').notNull(),
    noteId: uuid('note_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.noteId] }), index('note_mutes_note').on(t.noteId)],
);

/**
 * フォロー中の新着を、どこまで見たか・読んだか。1 人 1 行で、フィードに届いた順の番号（feed_items.seq）で持つ。
 * 新着そのものは覚えず、読むたびに feed_items とフォローから作る
 */
export const followNewsPositions = pgTable(
  'follow_news_positions',
  {
    userId: uuid('user_id').primaryKey(),
    /** ここまでを見た（ベルの青い点を消した） */
    seenSeq: bigint('seen_seq', { mode: 'number' }).notNull(),
    /** ここまでを読んだ（フォロー中の一覧を開いた） */
    readSeq: bigint('read_seq', { mode: 'number' }).notNull(),
  },
  (t) => [check('follow_news_positions_read_is_seen', sql`${t.readSeq} <= ${t.seenSeq}`)],
);

/* ---------- 反応 ---------- */

/**
 * いいね。ノートと人の組で 1 つ。反応のモジュールのテーブルで、ノートと人はほかのモジュールのものなので外部キーにしない。
 * 主キーの先頭がノートなので、ノートごとの数はこの索引で数える
 */
export const likes = pgTable(
  'likes',
  {
    noteId: uuid('note_id').notNull(),
    userId: uuid('user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.noteId, t.userId] })],
);

/**
 * ブックマーク。人とノートの組で 1 つで、本人だけが見る。反応のモジュールのテーブルで、ノートと人はほかのモジュールのものなので外部キーにしない。
 * 一覧は人と付けた日時の新しい順に読み、完全に消したノートの行はノートの列で消す
 */
export const bookmarks = pgTable(
  'bookmarks',
  {
    userId: uuid('user_id').notNull(),
    noteId: uuid('note_id').notNull(),
    bookId: uuid('book_id'),
    savedRevision: integer('saved_revision'),
    reviewedRevision: integer('reviewed_revision'),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.noteId] }),
    index('bookmarks_user_newest').on(t.userId, t.createdAt, t.noteId),
    index('bookmarks_note').on(t.noteId),
  ],
);

/**
 * 読む人がほかの人のノートのチェックリストに付けた、自分だけのチェック。人とノートの組で 1 行。もとのノートは変えず、本人だけが見る。
 * keys は項目を見分ける印（文とその場所の指紋。画面が作る）を付けた順に並べたもの。文そのものは残さないので、
 * あとで読めなくなったノートの中身が残らない。反応のモジュールのテーブルで、外部キーにしないのはブックマークと同じ
 */
export const taskMarks = pgTable(
  'task_marks',
  {
    userId: uuid('user_id').notNull(),
    noteId: uuid('note_id').notNull(),
    keys: text('keys').array().notNull(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.noteId] }), index('task_marks_note').on(t.noteId)],
);

/**
 * コメント。反応のモジュールのテーブルで、ノートと人はほかのモジュールのものなので外部キーにしない。
 * 返信先は同じテーブルのコメントなので外部キーにする。削除は行を残して削除日時を入れ、本文と HTML と呼んだ人と本文から選んだ文を空にする（返信の場所を示すため）。
 * 一覧はノートと作成日時の索引で、草は書いた人と作成日時の索引で読む
 */
export const comments = pgTable(
  'comments',
  {
    id: id(),
    noteId: uuid('note_id').notNull(),
    /** 返信先のコメント。返信でなければ null。返信は 1 段だけで、返信先は同じノートの返信でないコメント */
    parentId: uuid('parent_id').references((): AnyPgColumn => comments.id),
    authorId: uuid('author_id').notNull(),
    authorType: authorTypeEnum('author_type').notNull(),
    /** Markdown の原文 */
    body: text('body').notNull(),
    /** body を書いたとき（投稿と編集）に変換・無害化した HTML。読むときには変換しない */
    html: text('html').notNull().default(''),
    /** body で呼んだ人（@ユーザー名。メンション）。html と同じく、body を書いたときに決める。人は外部キーにしない */
    mentionedUserIds: uuid('mentioned_user_ids').array().notNull().default([]),
    /**
     * ノートの本文から選んだ文（中核の CommentQuote）。選んだ文字と前後の文字、選んだときに読んでいた公開中の版の番号。
     * 選ばずに書いたコメントと、返信と、削除したコメントは、どれも null
     */
    quoteExact: text('quote_exact'),
    quotePrefix: text('quote_prefix'),
    quoteSuffix: text('quote_suffix'),
    quoteRevision: integer('quote_revision'),
    /** 同文があるときの開始位置。位置を記録しなかった引用も null */
    quoteStart: integer('quote_start'),
    /** 選んだ文の中の取消線の範囲。空配列は取消線なし、記録しなかった引用は null */
    quoteStrikes: jsonb('quote_strikes').$type<[number, number][]>(),
    /** 投稿の要求の Idempotency-Key と、その要求の中身の指紋。付いていなければ null。期限はなく、コメントの行とともに残る */
    idempotencyKey: text('idempotency_key'),
    idempotencyFingerprint: text('idempotency_fingerprint'),
    createdAt: createdAt(),
    version: integer('version').notNull().default(0),
    editedAt: timestamp('edited_at', { withTimezone: true }),
    deletedAt: timestamp('deleted_at', { withTimezone: true }),
  },
  (t) => [
    index('comments_note_created').on(t.noteId, t.createdAt),
    index('comments_author_created').on(t.authorId, t.createdAt),
    uniqueIndex('comments_idempotency_key').on(t.authorId, t.idempotencyKey),
    check(
      'comments_deleted_body_empty',
      sql`${t.deletedAt} is null or (${t.body} = '' and ${t.html} = '')`,
    ),
    check(
      'comments_quote_whole',
      sql`num_nulls(${t.quoteExact}, ${t.quotePrefix}, ${t.quoteSuffix}, ${t.quoteRevision}) in (0, 4)`,
    ),
    check(
      'comments_quote_details',
      sql`${t.quoteExact} is not null or (${t.quoteStart} is null and ${t.quoteStrikes} is null)`,
    ),
    check(
      'comments_quote_on_live_thread',
      sql`${t.quoteExact} is null or (${t.parentId} is null and ${t.deletedAt} is null)`,
    ),
  ],
);

/**
 * コメントへのいいね。コメントと人の組で 1 つ。人はほかのモジュールのものなので外部キーにしないが、コメントは同じモジュールなので外部キーにし、
 * コメントの行（ノートを完全に消したとき）と一緒に消す。主キーの先頭がコメントなので、コメントごとの数はこの索引で数える
 */
export const commentLikes = pgTable(
  'comment_likes',
  {
    commentId: uuid('comment_id')
      .notNull()
      .references(() => comments.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.commentId, t.userId] })],
);

/** 書き手の PC で動く AI の CLI（中核の ReviewAgent と同じ） */
const REVIEW_AGENTS = ['claude_code', 'codex', 'copilot'] as const;

/**
 * 下書きへの修正提案。出したのは、トークンの持ち主の外部の AI（名前と持ち主はトークンから引く）か、公開中の版を読んだ人（reader_id）か、
 * 書き手が編集画面から頼んだレビュー（頼んだ人の reviewer_id と、頼んだ AI の review_agent）か、原稿の確認を頼まれた人
 * （peer_review_id の依頼の reviewer_id。本人が AI から送ったときだけ、そのトークンも持つ）。
 * ノートはほかのモジュールのものなので外部キーにせず、完全に消したときのイベントで消す。閉じた案も、送り直しと再レビューで重ねないために残す
 */
export const noteSuggestions = pgTable(
  'note_suggestions',
  {
    id: id(),
    noteId: uuid('note_id').notNull(),
    tokenId: uuid('token_id').references(() => apiTokens.id),
    readerId: uuid('reader_id').references(() => users.id),
    reviewerId: uuid('reviewer_id').references(() => users.id),
    reviewAgent: text('review_agent', { enum: REVIEW_AGENTS }),
    /** 依頼はほかのモジュールのものなので、外部キーにしない */
    peerReviewId: uuid('peer_review_id'),
    /** 種類（kind）ごとの中身（中核の SuggestionContent と同じ形） */
    content: jsonb('content')
      .$type<
        | {
            kind: 'text';
            target: { heading: string | null; paragraph: string; start: number };
            original: string;
            replacement: string;
          }
        | { kind: 'relation'; relation: NoteRelationColumn }
        | { kind: 'remark'; original: string | null; replacement: string | null }
      >()
      .notNull(),
    reason: text('reason'),
    category: text('category', {
      enum: ['typo', 'readability', 'beginner', 'accuracy', 'consistency', 'link', 'other'],
    }),
    priority: text('priority', { enum: ['high', 'medium', 'low'] }),
    evidence: text('evidence'),
    /** トークンの側が読んだか、レビューか原稿の確認を頼んだときの、下書きのバージョン番号 */
    baseVersion: integer('base_version'),
    /** 読者が読んだ、公開中の版の番号 */
    revision: integer('revision'),
    createdAt: createdAt(),
    status: text('status', { enum: ['open', 'applied', 'declined', 'handled', 'withdrawn'] })
      .notNull()
      .default('open'),
    closedBy: uuid('closed_by'),
    closedAt: timestamp('closed_at', { withTimezone: true }),
    /** 見送ったときの、出した側への返事 */
    reply: text('reply'),
    /** 下書きに入れたときの、書いたあとのバージョン番号 */
    appliedVersion: integer('applied_version'),
  },
  (t) => [
    index('note_suggestions_note_status').on(t.noteId, t.status),
    check(
      'note_suggestions_sender',
      sql`case
        when ${t.peerReviewId} is not null then num_nonnulls(${t.readerId}, ${t.reviewerId}, ${t.reviewAgent}, ${t.revision}) = 0 and ${t.baseVersion} is not null and (${t.reason} is not null or ${t.content} ->> 'replacement' is not null)
        when ${t.readerId} is not null then num_nonnulls(${t.tokenId}, ${t.reviewerId}, ${t.reviewAgent}, ${t.baseVersion}) = 0 and ${t.revision} is not null
        when ${t.reviewerId} is not null then num_nonnulls(${t.tokenId}, ${t.revision}) = 0 and num_nulls(${t.reviewAgent}, ${t.baseVersion}, ${t.reason}) = 0
        else num_nonnulls(${t.reviewAgent}, ${t.revision}) = 0 and num_nulls(${t.tokenId}, ${t.baseVersion}, ${t.reason}) = 0
      end`,
    ),
    check(
      'note_suggestions_closed',
      sql`num_nulls(${t.closedBy}, ${t.closedAt}) = case when ${t.status} = 'open' then 2 else 0 end`,
    ),
    check('note_suggestions_reply', sql`${t.reply} is null or ${t.status} = 'declined'`),
    check(
      'note_suggestions_applied_version',
      sql`(${t.status} = 'applied') = (${t.appliedVersion} is not null)`,
    ),
  ],
);

/**
 * 書き手が編集画面から、自分の PC の AI に頼んだレビュー。PC の側に渡す秘密の値は、その SHA-256 だけを保存する。
 * 本文の写しは、結果を待つ間（running）だけ持つ。結果の届かないまま期限の切れた行は、ジョブが消す。
 * ノートはほかのモジュールのものなので外部キーにせず、完全に消したときのイベントで消す
 */
export const noteReviews = pgTable(
  'note_reviews',
  {
    id: id(),
    noteId: uuid('note_id').notNull(),
    requesterId: uuid('requester_id')
      .notNull()
      .references(() => users.id),
    secretHash: text('secret_hash').notNull().unique(),
    agent: text('agent', { enum: REVIEW_AGENTS }).notNull(),
    focus: text('focus', { enum: ['typo', 'readability', 'beginner', 'accuracy'] })
      .array()
      .notNull(),
    instruction: text('instruction'),
    /** 頼んだときの下書きのバージョン番号 */
    baseVersion: integer('base_version').notNull(),
    /** 頼んだ範囲（改行を LF にそろえて数えた、UTF-16 の位置）。全文ならどちらも null */
    scopeStart: integer('scope_start'),
    scopeEnd: integer('scope_end'),
    /** 頼んだときの下書きの本文 */
    body: text('body'),
    createdAt: createdAt(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    state: text('state', { enum: ['running', 'done', 'failed', 'canceled'] })
      .notNull()
      .default('running'),
    endedAt: timestamp('ended_at', { withTimezone: true }),
    /** 案として一覧に出した指摘の数と、出さなかった指摘の数 */
    suggested: integer('suggested'),
    refused: integer('refused'),
    failure: text('failure', {
      enum: ['cli_not_found', 'signed_out', 'usage_limit', 'timed_out', 'invalid_output', 'failed'],
    }),
  },
  (t) => [
    index('note_reviews_latest').on(t.noteId, t.requesterId, t.createdAt, t.id),
    // 1 人が 1 つのノートで動かせるのは 1 つだけ。二重に頼んでも、AI の使用量を 2 回分使わせない
    uniqueIndex('note_reviews_running').on(t.noteId, t.requesterId).where(sql`state = 'running'`),
    check('note_reviews_scope', sql`(${t.scopeStart} is null) = (${t.scopeEnd} is null)`),
    // 終わった依頼に、下書きの本文を残さない
    check('note_reviews_body', sql`(${t.state} = 'running') = (${t.body} is not null)`),
    check('note_reviews_ended', sql`(${t.state} = 'running') = (${t.endedAt} is null)`),
    check(
      'note_reviews_outcome',
      sql`num_nonnulls(${t.suggested}, ${t.refused}) = case when ${t.state} = 'done' then 2 else 0 end and (${t.state} = 'failed') = (${t.failure} is not null)`,
    ),
  ],
);

/**
 * 書き手が人に確認を頼んだ原稿。頼んだときの下書きの写しで、作ったら書き換えない。同じ版を何人に頼んでも 1 つ。
 * ノートはほかのモジュールのものなので外部キーにせず、完全に消したときのイベントで消す
 */
export const peerReviewManuscripts = pgTable(
  'peer_review_manuscripts',
  {
    id: id(),
    noteId: uuid('note_id').notNull(),
    /** 写した下書きのバージョン番号 */
    version: integer('version').notNull(),
    title: text('title').notNull(),
    /** Markdown の原文 */
    body: text('body').notNull(),
    /** 頼んだときに変換した HTML */
    html: text('html').notNull(),
  },
  (t) => [uniqueIndex('peer_review_manuscripts_version').on(t.noteId, t.version)],
);

/**
 * 原稿を読む人に見せてよいファイル。頼んだときに、書き手に見せる権利のあるものだけを選ぶ。
 * 添付の行はほかのモジュールのものなので外部キーにせず、使われなくなった添付を消すときに、ここにあるものを残す
 */
export const peerReviewAttachments = pgTable(
  'peer_review_attachments',
  {
    manuscriptId: uuid('manuscript_id')
      .notNull()
      .references(() => peerReviewManuscripts.id, { onDelete: 'cascade' }),
    attachmentId: uuid('attachment_id').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.manuscriptId, t.attachmentId] }),
    index('peer_review_attachments_attachment').on(t.attachmentId),
  ],
);

/**
 * 原稿の確認の依頼。頼んだ人と頼まれた人の組で 1 つ。原稿を読めるのは、取り消さず、ノートがゴミ箱になく、頼んだ人がいまも持ち主の間だけ（中核の canReadPeerReview）
 */
export const peerReviews = pgTable(
  'peer_reviews',
  {
    id: id(),
    manuscriptId: uuid('manuscript_id')
      .notNull()
      .references(() => peerReviewManuscripts.id, { onDelete: 'cascade' }),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    reviewerId: uuid('reviewer_id')
      .notNull()
      .references(() => users.id),
    message: text('message'),
    createdAt: createdAt(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    canceledAt: timestamp('canceled_at', { withTimezone: true }),
  },
  (t) => [
    // 同時に 2 回頼んでも、同じ人への同じ版の依頼を 2 つ残さない。引き継ぐ前の持ち主の依頼は、見えなくても残っているので分ける
    uniqueIndex('peer_reviews_active')
      .on(t.manuscriptId, t.reviewerId, t.ownerId)
      .where(sql`canceled_at is null`),
    // 取り消したものも引く、書き手の一覧と、原稿を消すとき
    index('peer_reviews_manuscript').on(t.manuscriptId),
    index('peer_reviews_received').on(t.reviewerId, t.createdAt).where(sql`canceled_at is null`),
    check('peer_reviews_other', sql`${t.reviewerId} <> ${t.ownerId}`),
  ],
);

/* ---------- 本 ---------- */

/**
 * 本。いまあるノートを読む順に並べたもので、章の文章は持たない。
 * 一覧は、公開の本と本人の本を、更新した日時の新しい順に読む
 */
export const books = pgTable(
  'books',
  {
    id: id(),
    ownerId: uuid('owner_id')
      .notNull()
      .references(() => users.id),
    title: text('title').notNull(),
    /** 絵文字 1 文字。付けていなければ null */
    emoji: text('emoji'),
    /** 紹介文。Markdown ではなく、そのままの文字 */
    description: text('description').notNull(),
    visibility: bookVisibilityEnum('visibility').notNull(),
    /** 更新するたびに 1 上げる。更新の If-Match と比べる */
    version: integer('version').notNull().default(1),
    /** 作成の要求の Idempotency-Key と、その要求の中身の指紋。付いていなければ null。期限はなく、本とともに残る */
    idempotencyKey: text('idempotency_key'),
    idempotencyFingerprint: text('idempotency_fingerprint'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('books_updated').on(t.updatedAt, t.id),
    uniqueIndex('books_idempotency_key').on(t.ownerId, t.idempotencyKey),
  ],
);

/**
 * 本に入れたノートと、その順番。1 冊に同じノートは 1 回だけで、同じノートは何冊にも入れられる。
 * ノートはほかのモジュールのものなので外部キーにしない。読めるかは、見せるときにノートのモジュールの口で確かめる。
 * 完全に消したノートの行も残し、作った人が外すまで、読めないノートと同じに扱う。ジョブで外すと、本の中身が裏で変わり、開いている画面からの
 * 並びの保存や、作成の送り直しが食い違うため
 */
export const bookNotes = pgTable(
  'book_notes',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    noteId: uuid('note_id').notNull(),
    /** 見出し（book_headings）と合わせた通し番号 */
    position: smallint('position').notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.bookId, t.noteId] }),
    // ノートを入れた本を引く
    index('book_notes_note').on(t.noteId),
  ],
);

/**
 * 本の並びの途中に入れた、単元の区切りの見出し。position は book_notes と同じ通し番号で、次の見出しの手前のノートまでに掛かる。
 * 下のノートの ID を持たせると、ノートを外したときに見出しの場所が決まらず、下にノートのない見出しも残せないので、位置で持つ
 */
export const bookHeadings = pgTable(
  'book_headings',
  {
    bookId: uuid('book_id')
      .notNull()
      .references(() => books.id, { onDelete: 'cascade' }),
    position: smallint('position').notNull(),
    title: text('title').notNull(),
  },
  (t) => [primaryKey({ columns: [t.bookId, t.position] })],
);

/* ---------- 通知 ---------- */

/**
 * 通知。画面の一覧に出し、メールでも送る。この表は送ったかどうかと、見たか・読んだかの記録を兼ねる。通知のモジュールのテーブルで、
 * 人・ノート・コメントはほかのモジュールのものなので外部キーにしない。同じ通知を 2 度作らないよう鍵を一意にする。
 * 送るジョブは、終えていない通知を、送れなかったことのないものを作った順に（新しいノートの知らせはそのあとに）先に、送れなかったものをあとに読む
 */
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    /** 同じ通知を 1 回だけにするための鍵（中核の notificationKey） */
    key: text('key').notNull().unique(),
    recipientId: uuid('recipient_id').notNull(),
    kind: notificationKindEnum('kind').notNull(),
    noteId: uuid('note_id').notNull(),
    actorId: uuid('actor_id').notNull(),
    /** comment と reply と、コメントで呼んだ mention と、コメントに付いた like のときのコメント。ほかは null */
    commentId: uuid('comment_id'),
    /** link のときの、note_id のノートから初めてリンクした、受け取る人のノート。ほかは null */
    linkedNoteIds: uuid('linked_note_ids').array(),
    /** suggested と suggestion_decided のときの修正提案。ほかは null。修正提案のモジュールのものなので外部キーにしない */
    suggestionId: uuid('suggestion_id'),
    createdAt: createdAt(),
    /** 最後に送れなかった日時。送れなかったことがなければ null。送るジョブは、送れなかった通知を後ろへ回す */
    postponedAt: timestamp('postponed_at', { withTimezone: true }),
    /** メールを送り終えた（sent）か、知らせる意味がなくなった（dropped）か、送れないまま時間切れになった（expired）か、受け取る人が止めているかそのノートをミュートしているか、画面だけで知らせる種類（mail_off）か、送る前に既読になった（read）か。まだなら null */
    outcome: notificationOutcomeEnum('outcome'),
    finishedAt: timestamp('finished_at', { withTimezone: true }),
    /** 画面の一覧で見た日時。ヘッダーのベルの数は、これがないものを数える。一覧に出さない種類は、作ったときに入れる */
    seenAt: timestamp('seen_at', { withTimezone: true }),
    /** 既読にした日時。既読なら見てもいる */
    readAt: timestamp('read_at', { withTimezone: true }),
  },
  (t) => [
    index('notifications_pending')
      .on(t.postponedAt.asc().nullsFirst(), t.createdAt, t.id)
      .where(sql`${t.outcome} is null`),
    // 画面の一覧。受け取る人の通知を新しい順に読む
    index('notifications_recipient').on(t.recipientId, t.createdAt, t.id),
    // 公開するたびに、ノートに名前を挙げた人と新しいノートのメールを受け取る人のうち、もう知らせた人を引く。宛先が全員になるので、受け取る人からは引かない
    index('notifications_note').on(t.noteId, t.recipientId),
    // ヘッダーのベルの数。開いている画面が 1 分ごとに読むので、まだ見ていないものだけの索引を引く
    index('notifications_unseen').on(t.recipientId).where(sql`${t.seenAt} is null`),
    // 公開するたびに、もう知らせたリンク先を引く
    index('notifications_links').on(t.noteId).where(sql`${t.linkedNoteIds} is not null`),
    check('notifications_finished', sql`(${t.outcome} is null) = (${t.finishedAt} is null)`),
    check('notifications_read_is_seen', sql`${t.readAt} is null or ${t.seenAt} is not null`),
  ],
);

export const weeklyMailOutcomeEnum = pgEnum('weekly_mail_outcome', ['sent', 'skipped', 'failed']);

/**
 * 週次のお知らせのメールを送った記録。同じ週に 2 通送らないために持つ。通知のモジュールのテーブルで、人はほかのモジュールのものなので
 * 外部キーにしない。1 人 1 行で、次の週の結果で書き換える
 */
export const weeklyMails = pgTable('weekly_mails', {
  recipientId: uuid('recipient_id').primaryKey(),
  /** 対象の週の最初の日（月曜。全体設定の時間帯の暦の日） */
  week: date('week', { mode: 'string' }).notNull(),
  /** 送った（sent）か、送らないことにした（skipped）か、送れなかった（failed。同じ日のうちに送り直す）か */
  outcome: weeklyMailOutcomeEnum('outcome').notNull(),
  /** 結果を記録した日時 */
  recordedAt: timestamp('recorded_at', { withTimezone: true }).notNull(),
});

/* ---------- 計測 ---------- */

/**
 * 個人単位の閲覧の記録。計測のモジュールのテーブルで、ノートと人とトークンはほかのモジュールのものなので外部キーにしない。
 * ノート・閲覧者・日（全体設定の時間帯）・経路の組で 1 行にし、同じ日に画面で読み返した分は行を増やさず回数に足す。主キーの先頭がノートなので、ノートごとに消すときはこの索引を使う。
 * 日ごとの集計は日で選ぶので、日にも索引を張る。ノートを完全に消したときと、管理者が決めた保存期間（UsageRecordSettings）を過ぎたときに消す
 */
export const noteViews = pgTable(
  'note_views',
  {
    noteId: uuid('note_id').notNull(),
    /** ノートの持ち主。人ごとの集計で、ノートのテーブルを読まずに数えるために持つ。引き継いだら、ジョブ処理がいまの持ち主に直す */
    ownerId: uuid('owner_id').notNull(),
    viewerId: uuid('viewer_id').notNull(),
    /** 読んだ日（全体設定の時間帯の暦の日） */
    day: date('day', { mode: 'string' }).notNull(),
    channel: viewChannelEnum('channel').notNull(),
    /** API・MCP の取得に使ったトークン。画面の閲覧はログインのセッションなので null */
    tokenId: uuid('token_id'),
    createdAt: createdAt(),
    /** その日に画面で読んだ回数。API・MCP の取得は 1 日 1 回と数えるので、いつも 1 */
    times: integer('times').notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.noteId, t.viewerId, t.day, t.channel] }),
    index('note_views_day').on(t.day),
    // マイページの月ごとの数は、持ち主のノートの記録を期間で読む
    index('note_views_owner_day').on(t.ownerId, t.day),
    // トークンを持つのは API と MCP の取得だけ（中核の ViewChannel と同じ）
    check('note_views_token_by_channel', sql`(${t.channel} = 'web') = (${t.tokenId} is null)`),
  ],
);

/**
 * その人が画面で一度でも読んだか、まとめて既読にしたノート。計測のモジュールのテーブルで、ノートと人はほかのモジュールのものなので外部キーにしない。
 * 本人の未読の絞り込みと、本の目次で読んだノートを見せるのにだけ使い、統計には使わず、誰にも見せない。note_views から決めないのは、指定した人だけのノートの閲覧をそこに残さない
 * （誰が読んだかが持ち主に分かるため）ので、読んでも未読のままになるため
 */
export const noteReads = pgTable(
  'note_reads',
  {
    userId: uuid('user_id').notNull(),
    noteId: uuid('note_id').notNull(),
    /** 「すべて既読にする」でまとめて付けたときの、その 1 回の ID。まとめて戻すときに使う。画面で読んだら null にして、戻しても既読のまま残す */
    batchId: uuid('batch_id'),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.noteId] }),
    // ノートを完全に消すときに使う
    index('note_reads_note').on(t.noteId),
  ],
);

// 閲覧がなかった回も含め、最後に成功した集計の開始時刻を 1 行だけ残す。過去の時刻は推測しない。
export const lastViewRollup = pgTable(
  'last_view_rollup',
  {
    id: smallint('id').primaryKey().default(1),
    startedAt: timestamp('started_at', { withTimezone: true }).notNull(),
  },
  (t) => [check('last_view_rollup_single_row', sql`${t.id} = 1`)],
);

/**
 * ノートごとの日ごとの閲覧の集計。計測のモジュールのテーブルで、ジョブ処理が note_views から作り直す。
 * ノートと人はほかのモジュールのものなので外部キーにしない。
 * ノートと日の組で 1 行。日やノートをまたいで足すと同じ人を重ねて数えるので、足せるのは、人数では firstReaders だけと、回数（views・aiReferences）
 */
export const noteDailyStats = pgTable(
  'note_daily_stats',
  {
    noteId: uuid('note_id').notNull(),
    /** 集計した日（全体設定の時間帯の暦の日） */
    day: date('day', { mode: 'string' }).notNull(),
    /** その日に画面で読んだ人の数（ユニーク読者） */
    readers: integer('readers').notNull(),
    /** その日のトークン（API・MCP）での取得の数。ノート・閲覧者・経路の組で 1 回 */
    aiReferences: integer('ai_references').notNull(),
    /** その日に初めて画面で読んだ人の数。日をまたいで足すと、重なりを除いたノートの読者数になる */
    firstReaders: integer('first_readers').notNull().default(0),
    /** その日に画面で読んだ回数。同じ人が読み返すたびに数える */
    views: integer('views').notNull().default(0),
  },
  (t) => [
    primaryKey({ columns: [t.noteId, t.day] }),
    // 管理者の記事の統計は、全員のノートを期間で読む
    index('note_daily_stats_day').on(t.day),
  ],
);

export const usageKindEnum = pgEnum('usage_kind', [
  'search',
  'search_open',
  'note_open',
  'publish_check',
  'stumble',
  'visit',
]);

/**
 * 利用の記録。人の行動を 1 件 1 行で残す（中核の UsageEvent）。計測のモジュールのテーブルで、人とノートはほかのモジュールのものなので
 * 外部キーにしない。管理者が決めた保存期間（UsageRecordSettings）を過ぎたら消す。ノートを完全に消しても残す（ノートは ID だけで、題も本文も持たない）。
 * 集計は日で選ぶので、日に索引を張る
 */
export const usageEvents = pgTable(
  'usage_events',
  {
    /** 画面が送る記録では画面が作る。送り直しても 1 行のままにする */
    id: uuid('id').primaryKey(),
    /** 行動した人。ログインの前なら null */
    userId: uuid('user_id'),
    channel: viewChannelEnum('channel').notNull(),
    kind: usageKindEnum('kind').notNull(),
    /** 行動した日（全体設定の時間帯の暦の日） */
    day: date('day', { mode: 'string' }).notNull(),
    noteId: uuid('note_id'),
    /** 結果を開いた（search_open）ときの、検索の記録の ID */
    searchId: uuid('search_id'),
    /** 記事を見ていた秒数（note_open だけ） */
    seconds: integer('seconds'),
    /** 種類ごとの残りの項目（検索した言葉、入口、断られた操作など） */
    detail: jsonb('detail').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('usage_events_day').on(t.day)],
);

/**
 * 人が使った日。人と日の組で 1 行で、使った人の数・定着率・使った日数の分布を、ここから数える。計測のモジュールのテーブルで、
 * ジョブ処理が利用の記録・閲覧の記録と、ほかのモジュールの公開・反応などから作り直す。人は外部キーにしない。
 * 管理者が決めた保存期間（UsageRecordSettings）を過ぎたら消す
 */
export const userActiveDays = pgTable(
  'user_active_days',
  {
    userId: uuid('user_id').notNull(),
    /** 使った日（全体設定の時間帯の暦の日） */
    day: date('day', { mode: 'string' }).notNull(),
    /** その日に画面で読んだ、ほかの人のノートの数。同じノートは何度読んでも 1 */
    reads: integer('reads').notNull(),
    /** その日に初めてほかの人に見せたノートの数（notes.first_shared_at） */
    published: integer('published').notNull(),
    /** その日の画面での探しものの数（中核の QUEST_GAP_MINUTES）と、そのうち見つかった数 */
    quests: integer('quests').notNull(),
    found: integer('found').notNull(),
    /** その日にこのサービスを開いた回数を、きっかけ（中核の VisitSource）ごとに */
    directVisits: integer('direct_visits').notNull().default(0),
    mailVisits: integer('mail_visits').notNull().default(0),
    linkVisits: integer('link_visits').notNull().default(0),
  },
  (t) => [
    // 人ごとに前に使った日を引く
    primaryKey({ columns: [t.userId, t.day] }),
    // 期間で選んで、その中の人を数える
    index('user_active_days_day').on(t.day, t.userId),
  ],
);

/* ---------- 外部連携 ---------- */

/**
 * Webhook の送り先。送った記録は残さず、送り先ごとに変更履歴のどこまで知らせたかだけを持つ
 */
export const webhooks = pgTable('webhooks', {
  id: id(),
  url: text('url').notNull(),
  /** 署名に使う秘密の値。署名のたびに元の値が要るので、ハッシュではなく SETTINGS_SECRET で暗号化して保存する */
  secret: text('secret').notNull(),
  /** 交換する前の秘密の値（これも暗号化したもの）と、使い終える時刻（ISO 8601）。新しい順。期限の過ぎたものは次に交換するときに消える */
  previousSecrets: jsonb('previous_secrets')
    .$type<{ secret: string; until: string }[]>()
    .notNull()
    .default([]),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAt(),
  /** 変更履歴（note_changes.seq）のここまでを知らせ終えた。まだ一度も届いていなければ null。変更がないときに届いたら 0 */
  deliveredSeq: bigint('delivered_seq', { mode: 'number' }),
  lastDeliveredAt: timestamp('last_delivered_at', { withTimezone: true }),
  /** 続けて失敗した回数 */
  attempts: integer('attempts').notNull().default(0),
  /** 次に送り直す時刻。続けて失敗しているときだけ入る */
  nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
  /** 最後の失敗の分類（中核の WebhookFailure）。続けて失敗しているときだけ入る */
  lastError: text('last_error'),
});

/**
 * 外のサイトのリンクのカード。URL ごとに 1 つで、公開したノートとそのコメントが使うあいだだけ残す（note_link_cards）。
 * 読む時刻（next_attempt_at）が入っていれば、ジョブ処理が相手のページを読む。read_at が null なら、まだ読めていない
 */
export const linkCards = pgTable(
  'link_cards',
  {
    url: text('url').primaryKey(),
    title: text('title'),
    description: text('description'),
    /** 画像の ID（ストレージの link-cards/{ID}）。次の 3 つと一緒に入る */
    imageId: uuid('image_id'),
    imageContentType: text('image_content_type'),
    imageWidth: integer('image_width'),
    imageHeight: integer('image_height'),
    /** 最後に読めたときの、読むために取り出した日時 */
    readAt: timestamp('read_at', { withTimezone: true }),
    /** 続けて失敗した回数 */
    attempts: integer('attempts').notNull().default(0),
    /** 次に読む時刻。読み終えたか、あきらめたら null */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
  },
  (t) => [
    index('link_cards_due').on(t.nextAttemptAt).where(sql`${t.nextAttemptAt} is not null`),
    uniqueIndex('link_cards_image').on(t.imageId),
  ],
);

/** ノートの公開中の版とコメントが使うリンクのカード。ノートは外部キーにせず、完全に消したイベントを受けて消す */
export const noteLinkCards = pgTable(
  'note_link_cards',
  {
    noteId: uuid('note_id').notNull(),
    url: text('url')
      .notNull()
      .references(() => linkCards.url),
    /** このノートが使い始めた日時。これより後に読んだカードだけを見せる */
    addedAt: timestamp('added_at', { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.noteId, t.url] }),
    // カードを使うノートが残っているかを調べる
    index('note_link_cards_url').on(t.url),
  ],
);

/* ---------- 共通 ---------- */

/**
 * モジュール間のイベント。更新と同じトランザクションで書き、ジョブ処理が配る。
 * 失敗したイベントは attempts と next_attempt_at で間をあけて配り直し、上限まで失敗したら quarantined_at を入れて配らない
 */
export const outboxEvents = pgTable(
  'outbox_events',
  {
    id: id(),
    type: text('type').notNull(),
    payload: jsonb('payload').notNull(),
    /** 配る順序の鍵（中核の orderKeyOf）。同じ鍵のイベントは追い越さない */
    orderKey: text('order_key').notNull(),
    createdAt: createdAt(),
    dispatchedAt: timestamp('dispatched_at', { withTimezone: true }),
    /** 続けて失敗した回数 */
    attempts: integer('attempts').notNull().default(0),
    /** 次に試す時刻。失敗して再試行を待っているときだけ入る */
    nextAttemptAt: timestamp('next_attempt_at', { withTimezone: true }),
    /** 最後の失敗の分類（エラーの名前と DB のコード）。失敗の文はノートの本文を含みうるので書かない */
    lastError: text('last_error'),
    quarantinedAt: timestamp('quarantined_at', { withTimezone: true }),
  },
  (t) => [index('outbox_events_pending').on(t.createdAt).where(sql`${t.dispatchedAt} is null`)],
);

/**
 * ストレージの、消してよいかもしれない実体の予約。
 * 添付とアイコンとリンクのカードのモジュールが、登録・切替と同じトランザクションで書く共通のテーブル
 */
export const storageCleanups = pgTable('storage_cleanups', {
  storageKey: text('storage_key').primaryKey(),
  /** 回収してよくなる日時。回収を始めたら、失敗したときにまた試す日時にする */
  dueAt: timestamp('due_at', { withTimezone: true }).notNull(),
  /** 回収を始めた日時。null でなければ、実体が消えているかもしれないので登録できない */
  claimedAt: timestamp('claimed_at', { withTimezone: true }),
});

/**
 * 監査ログ。どのモジュールからも、自分の変更と同じトランザクションで書く共通のテーブル。
 * 操作した人と対象はほかのモジュールのものなので外部キーにしない。操作した人が null なら設定（ADMIN_EMAILS）による変更。
 * 管理画面で新しい順に読む
 */
export const auditLogs = pgTable(
  'audit_logs',
  {
    id: id(),
    actorId: uuid('actor_id'),
    action: auditActionEnum('action').notNull(),
    /** 対象のない操作（全体設定の変更）は null */
    targetId: uuid('target_id'),
    detail: text('detail'),
    createdAt: createdAt(),
  },
  (t) => [index('audit_logs_newest').on(t.createdAt, t.id)],
);

/** 全体設定（管理画面の /admin/settings）。行は 1 つだけ（id は 1）。行がなければ中核の初期値を使う */
export const siteSettings = pgTable(
  'site_settings',
  {
    id: smallint('id').primaryKey().default(1),
    defaultEditorMode: editorModeEnum('default_editor_mode').notNull(),
    /** 検索の言い換えの辞書。組ごとに同じことを指す言い方の配列（契約の searchParaphraseGroup） */
    searchParaphrases: jsonb('search_paraphrases')
      .$type<string[][]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** 画像でないファイルの 1 件の大きさの上限（MiB） */
    fileMaxMib: smallint('file_max_mib').notNull().default(100),
    /** 1 人がアップロードして残しているファイルの合計の上限（GiB）。null なら上限なし */
    uploadQuotaGib: smallint('upload_quota_gib'),
    showProfileEmail: boolean('show_profile_email').notNull().default(false),
    /** 外のサイトのリンクをカードで見せるか */
    linkCards: boolean('link_cards').notNull().default(true),
    /** カードにしないサイトのホスト（契約の linkCardExcludedHost） */
    linkCardExcludedHosts: jsonb('link_card_excluded_hosts')
      .$type<string[]>()
      .notNull()
      .default(sql`'[]'::jsonb`),
    /** 時間帯の地域の名前（契約の timeZone） */
    timeZone: text('time_zone').notNull().default('Asia/Tokyo'),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
  },
  (t) => [check('site_settings_single_row', sql`${t.id} = 1`)],
);

/**
 * 管理画面で変えるサーバーの設定。まとまり（中核の SettingGroups の login など）ごとに 1 行で、値の形は中核の型が決める。
 * 環境変数で決めた値は入らない。行がなければ初期値を使う
 */
export const settingGroups = pgTable('setting_groups', {
  name: text('name').primaryKey(),
  value: jsonb('value').$type<object>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull(),
});

/**
 * 最後にバックアップが取れた日時。行は 1 つだけ（id は 1）。一度も取れていなければ行がない。
 * 書くのは deploy/record-backup.sh で、ジョブ処理が計測に出し、取れていない日が続くと監視が知らせる
 */
export const lastBackup = pgTable(
  'last_backup',
  {
    id: smallint('id').primaryKey().default(1),
    completedAt: timestamp('completed_at', { withTimezone: true }).notNull(),
  },
  (t) => [check('last_backup_single_row', sql`${t.id} = 1`)],
);

export const manualSectionEnum = pgEnum('manual_section', [
  'start',
  'read',
  'write',
  'ai',
  'admin',
]);

/**
 * アプリの「使い方」（/help）のページ。正本は Git（packages/manual）で、API が起動のたびに全部を入れ替える。
 * position は並べる順
 */
export const manualPages = pgTable(
  'manual_pages',
  {
    locale: localeEnum('locale').notNull(),
    slug: text('slug').notNull(),
    section: manualSectionEnum('section').notNull(),
    position: smallint('position').notNull(),
    title: text('title').notNull(),
    html: text('html').notNull(),
    // 既定値は、この 2 列を知らない前の版に戻しても、起動のときにページを入れ直せるようにするため
    markdown: text('markdown').notNull().default(''),
    searchText: text('search_text').notNull().default(''),
  },
  (t) => [primaryKey({ columns: [t.locale, t.slug] })],
);
