import type { NoteOwner } from './note.js';
import type { UserRole } from './user.js';

/**
 * 監査ログに残す操作。本の引き継ぎは user.notes_transferred の別の行で、detail は to と count（0）、本の ID 一覧（bookIds）の JSON。
 * - user.role_changed: ユーザーの役割を変えた。detail は変えたあとの役割
 * - user.approved: 承認待ちのユーザーを承認した。対象はユーザーで、detail は null
 * - user.disabled・user.enabled: ユーザーを無効にした（承認待ちの人の却下も含む）・有効に戻した。対象はユーザーで、detail は null
 * - user.access_revoked: ユーザーのログイン中のセッション・API トークン・ログインのコードとリンクを、すべて使えなくした。対象はユーザーで、detail は null
 * - user.notes_transferred: 無効のユーザーのノートを、ほかの人に引き継いだ。対象は前の持ち主で、detail は引き継いだ人のユーザー名（to）とノートの数（count）、ノートの ID 一覧（noteIds、古い記録では省略）の JSON
 * - note.read_by_admin: 管理者が他人の非公開ノートか、自分が指定されていないノートを読んだ。対象はノートで、detail は null
 * - settings.changed: 全体設定を変えた。対象はなく（null）、detail は変えたあとの設定（JSON）
 * - settings.login_changed: ログインの設定を変えた。対象はなく（null）、detail は変えたあとの設定（JSON）
 * - settings.mail_changed: メールの設定を変えた。対象はなく（null）、detail は変えたあとの設定（JSON、パスワードは含まない）
 * - settings.sso_changed: SSO の設定を変えた。対象はなく（null）、detail は変えたあとの設定（JSON、クライアントシークレットは含まない）
 * - settings.semantic_search_changed: 意味検索の設定を変えた。対象はなく（null）、detail は変えたあとの設定（JSON）
 * - settings.announcement_changed: 全員に出すお知らせを変えた。対象はなく（null）、detail は変更前後の文と、指定があればそれぞれの終了日時（JSON。変更後の文が空ならやめた）
 * - settings.site_guide_changed: 「このサイトについて」の案内を変えた。対象はなく（null）、detail は変えたあとの日本語と英語の本文（JSON）
 * - settings.usage_records_changed: 利用の記録の残し方を変えた。対象はなく（null）、detail は変えたあとの設定（JSON）
 * - settings.mail_template_changed: メールの文面を変えた。対象はなく（null）、detail は種類と変えたあとの文面（JSON）
 * - webhook.created・webhook.deleted・webhook.secret_rotated: Webhook の送り先を足した・消した・署名に使う秘密の値を交換した。対象は送り先で、detail は URL のオリジン
 * - user.sso_linked: ユーザーが SSO のアカウントで初めてログインし、ひも付いた（作ったばかりの人も）。操作した人も対象もその人で、detail は発行者（issuer）
 * - user.login_blocked: ログインコードの間違いが上限を超え、ユーザーのログインをしばらく止めた。だれが試したかは分からないので、操作した人は null。detail も null
 * - user.login_link_used: サーバーで発行した 1 回限りのリンクでログインした。操作した人も対象もその人で、detail は null
 * - token.issued・token.revoked: 本人が API トークンを発行した・失効させた。対象はトークンで、detail はトークンの名前
 * - notes.exported: ノートを書き出した。対象はなく（null）、detail は本人のノートなら own、管理者による公開ノート一括なら null
 */
export type AuditAction =
  | 'user.role_changed'
  | 'user.approved'
  | 'user.disabled'
  | 'user.enabled'
  | 'user.access_revoked'
  | 'user.notes_transferred'
  | 'note.read_by_admin'
  | 'settings.changed'
  | 'settings.login_changed'
  | 'settings.mail_changed'
  | 'settings.mail_template_changed'
  | 'settings.sso_changed'
  | 'settings.semantic_search_changed'
  | 'settings.announcement_changed'
  | 'settings.site_guide_changed'
  | 'settings.usage_records_changed'
  | 'webhook.created'
  | 'webhook.deleted'
  | 'webhook.secret_rotated'
  | 'user.sso_linked'
  | 'user.login_blocked'
  | 'user.login_link_used'
  | 'token.issued'
  | 'token.revoked'
  | 'notes.exported';

/** 監査ログに書く 1 件。actorId が null なら、設定（ADMIN_EMAILS と、初回の承認をやめたこと）による変更か、だれがしたのか分からないこと（user.login_blocked） */
export interface AuditEntry {
  actorId: string | null;
  action: AuditAction;
  /** 操作の対象（user.role_changed ならユーザー、note.read_by_admin ならノート、webhook.created なら送り先）の ID。対象のない操作は null */
  targetId: string | null;
  detail: string | null;
  at: Date;
}

export interface AuditFilter {
  action?: AuditAction;
  handle?: string;
  from?: Date;
  until?: Date;
}

/** 読み出した監査ログの 1 件。操作した人と対象のユーザーは、いまの名前を添える（対象がユーザーでなければ null） */
export interface AuditLogRecord {
  id: string;
  actor: NoteOwner | null;
  action: AuditAction;
  targetId: string | null;
  targetUser: NoteOwner | null;
  detail: string | null;
  at: Date;
}

/** 管理画面のユーザーの一覧の 1 件 */
export interface AdminUserSummary extends NoteOwner {
  email: string;
  role: UserRole;
  /** 管理者の承認を待っているか */
  pending: boolean;
  /** 最後にログインした日時。まだなければ null */
  lastLoginAt: Date | null;
}

/** 管理画面のユーザーの一覧の絞り込み。承認待ちの人・無効の人・管理者（無効の人も含む） */
export type AdminUserFilter = 'pending' | 'disabled' | 'admin';
