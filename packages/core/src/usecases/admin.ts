import type { AdminUserSummary, AuditFilter, AuditLogRecord } from '../domain/audit.js';
import {
  embeddingGeneration,
  embeddingQuarantineLimit,
  type InitialBuild,
  type InitialBuildState,
  initialBuildState,
} from '../domain/embedding.js';
import { type Locale, mailLocale } from '../domain/locale.js';
import { type MailTemplates, renderMail } from '../domain/mail-template.js';
import {
  accessOf,
  authorSearchText,
  canRead,
  isAdminOverride,
  type Note,
  type Viewer,
} from '../domain/note.js';
import type { UserRole } from '../domain/user.js';
import type {
  AdminUserListQuery,
  AttachmentRepository,
  AttachmentUsage,
  AuditLogRepository,
  Clock,
  Embedder,
  EventOutbox,
  Mail,
  Mailer,
  NoteRepository,
  OutboxStatus,
  SemanticIndex,
  SemanticIndexStatus,
  SiteSettings,
  SiteSettingsRepository,
  TransferPreview,
  User,
  UserRepository,
} from '../ports/index.js';
import { type MailTemplatesDeps, mailTemplates } from './current-mail-templates.js';
import { sendIfConfigured } from './send-if-configured.js';

/*
 * 管理。使えるのは画面のログインのセッションの管理者だけで、
 * トークンには管理者の権限を付けない（一般の人とトークンには forbidden）
 */

/** 管理の操作をしてよい人か。役割はセッションを確かめるたびに読み直すので、外された管理者はすぐ使えなくなる */
export const isAdmin = (viewer: Viewer): boolean =>
  viewer.kind === 'session' && viewer.role === 'admin';

/**
 * ユーザーの一覧。承認待ちの人を先に、同じならユーザー名の順に、after の人より後ろを limit 件まで。
 * q は表示名・ユーザー名・メールアドレスのどれかに含まれる文字で、authorSearchText でそろえてから比べる
 */
export async function listUsers(
  deps: { users: UserRepository },
  viewer: Viewer,
  { q, ...rest }: Omit<AdminUserListQuery, 'text'> & { q: string },
): Promise<AdminUserSummary[] | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return deps.users.list({ ...rest, text: authorSearchText(q) });
}

export type ChangeRoleResult =
  | { kind: 'changed'; user: User }
  | { kind: 'forbidden' }
  | { kind: 'not_found' }
  /** 自分の役割は変えられない（最後の管理者が自分を外して、管理者がいなくなるのを防ぐ） */
  | { kind: 'own_role' };

/** ユーザーの役割を変える。変わったときは監査ログに残す */
export async function changeUserRole(
  deps: { users: UserRepository; clock: Clock },
  viewer: Viewer,
  userId: string,
  role: UserRole,
): Promise<ChangeRoleResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  if (userId === viewer.userId) return { kind: 'own_role' };
  const user = await deps.users.setRole(userId, role, {
    actorId: viewer.userId,
    action: 'user.role_changed',
    targetId: userId,
    detail: role,
    at: deps.clock.now(),
  });
  if (user === 'actor_not_admin') return { kind: 'forbidden' };
  return user === null ? { kind: 'not_found' } : { kind: 'changed', user };
}

export type ApproveUserResult =
  | { kind: 'approved'; user: User }
  | { kind: 'forbidden' }
  | { kind: 'not_found' }
  /** 無効の人（却下された人も）。承認では有効にしない */
  | { kind: 'disabled' };

/** 承認した人に、ログインできるようになったと知らせるメール */
export function approvedMail(to: string, locale: Locale, templates: MailTemplates): Mail {
  return { to, ...renderMail('approved', locale, {}, templates) };
}

/** 承認待ちのユーザーを承認する。本人にメールで知らせてから承認し、監査ログに残す。無効の人でなく、承認待ちでもなければ何もしない */
export async function approveUser(
  deps: MailTemplatesDeps & { users: UserRepository; mailer: Mailer; clock: Clock },
  viewer: Viewer,
  userId: string,
): Promise<ApproveUserResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const user = await deps.users.findById(userId);
  if (user === null) return { kind: 'not_found' };
  if (user.disabled) return { kind: 'disabled' };
  if (!user.pending) return { kind: 'approved', user };
  // 知らせてから承認する。送れなければ承認待ちのままなので、押し直せば知らせが届く
  // （同時に押されると 2 通届くことはあるが、届かないよりよい）
  await sendIfConfigured(
    deps.mailer,
    approvedMail(user.email, mailLocale(user), await mailTemplates(deps)),
  );
  const result = await deps.users.approve(userId, {
    actorId: viewer.userId,
    action: 'user.approved',
    targetId: userId,
    detail: null,
    at: deps.clock.now(),
  });
  if (result === 'actor_not_admin') return { kind: 'forbidden' };
  if (result === null) return { kind: 'not_found' };
  // 知らせている間に、ほかの管理者が却下した
  if (result.disabled) return { kind: 'disabled' };
  return { kind: 'approved', user: result };
}

export type RejectUserResult =
  | { kind: 'rejected'; user: User }
  | { kind: 'forbidden' }
  | { kind: 'not_found' }
  /** もう承認されている。使っている人を却下のつもりで止めないよう、何もしない */
  | { kind: 'already_approved' };

/** 承認待ちのユーザーを却下する（無効にする）。変わったときは監査ログに残す。もう無効なら何もしない */
export async function rejectUser(
  deps: { users: UserRepository; clock: Clock },
  viewer: Viewer,
  userId: string,
): Promise<RejectUserResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const user = await deps.users.reject(userId, {
    actorId: viewer.userId,
    action: 'user.disabled',
    targetId: userId,
    detail: null,
    at: deps.clock.now(),
  });
  if (user === 'actor_not_admin') return { kind: 'forbidden' };
  if (user === null) return { kind: 'not_found' };
  return user.disabled ? { kind: 'rejected', user } : { kind: 'already_approved' };
}

export type SetUserDisabledResult =
  | { kind: 'changed'; user: User }
  | { kind: 'forbidden' }
  | { kind: 'not_found' }
  /** 自分は無効にできない（最後の管理者が自分を無効にして、管理者がいなくなるのを防ぐ） */
  | { kind: 'own_account' };

/**
 * ユーザーを無効にするか、有効に戻す。変わったときは監査ログに残す。承認待ちの人を無効にすると却下になる。
 * 無効の間はセッションもトークンも使えない。有効に戻すと、トークンはまた使える（本人が発行し直さずに済むように）。セッションは戻すときに消える。
 * 戻したあとも前のトークンを使わせないときは、revokeUserAccess で失効させる
 */
export async function setUserDisabled(
  deps: { users: UserRepository; clock: Clock },
  viewer: Viewer,
  userId: string,
  disabled: boolean,
): Promise<SetUserDisabledResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  if (disabled && userId === viewer.userId) return { kind: 'own_account' };
  const user = await deps.users.setDisabled(userId, disabled, {
    actorId: viewer.userId,
    action: disabled ? 'user.disabled' : 'user.enabled',
    targetId: userId,
    detail: null,
    at: deps.clock.now(),
  });
  if (user === 'actor_not_admin') return { kind: 'forbidden' };
  return user === null ? { kind: 'not_found' } : { kind: 'changed', user };
}

export type RevokeUserAccessResult =
  { kind: 'revoked'; user: User } | { kind: 'forbidden' } | { kind: 'not_found' };

/**
 * 端末をなくしたときなどに、ユーザーがこれまでに得たログインの手段（セッション・トークン・コード・リンク・一時 URL・あとからつないだ SSO のアカウント）をすべて使えなくする。途中のログインも終えられない。
 * アカウントの状態は変えないので、有効な人はログインし直せる。無効の人は、有効に戻しても前のトークンを使えない。監査ログに残す
 */
export async function revokeUserAccess(
  deps: { users: UserRepository; clock: Clock },
  viewer: Viewer,
  userId: string,
): Promise<RevokeUserAccessResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const user = await deps.users.revokeAccess(userId, {
    actorId: viewer.userId,
    action: 'user.access_revoked',
    targetId: userId,
    detail: null,
    at: deps.clock.now(),
  });
  if (user === 'actor_not_admin') return { kind: 'forbidden' };
  return user === null ? { kind: 'not_found' } : { kind: 'revoked', user };
}

export async function previewUserTransfer(
  deps: { users: UserRepository; notes: Pick<NoteRepository, 'transferPreview'> },
  viewer: Viewer,
  id: string,
) {
  if (!isAdmin(viewer)) return 'forbidden';
  const user = await deps.users.findById(id);
  if (!user) return 'not_found';
  if (!user.disabled) return 'not_disabled';
  return deps.notes.transferPreview(id, viewer.userId);
}

export type TransferNotesResult =
  | { kind: 'book_access_denied' }
  | { kind: 'changed' }
  | { kind: 'transferred'; count: number }
  | { kind: 'forbidden' }
  | { kind: 'not_found' }
  /** 引き継げるのは無効の人のノートだけ（使っている人のノートを、知らないうちに取り上げない） */
  | { kind: 'not_disabled' }
  /** 引き継ぐ人がいないか、有効でない */
  | { kind: 'recipient_not_found' };

/**
 * 無効のユーザーのノートを、ユーザー名 handle の人に引き継ぐ。ほかの人が読んでいるノートを、直せる人がいないままにしないため。
 * 引き継ぐのは、公開したことのある公開ノートと、指定した人だけのノート。非公開・未公開・ゴミ箱のノートは、本人だけが見るつもりのものなので替えない。
 * 引き継いだ人は持ち主になり、公開中の版から続きを書ける。公開していない変更とほかの人に見せていない版は、元の持ち主の未公開のノートとして残す（もとから共同編集者だった人には、そのまま引き継ぐ）。1 件でも替えたら監査ログに残す。もう替えるノートがなければ 0 件
 */
export async function transferUserNotes(
  deps: { users: UserRepository; notes: Pick<NoteRepository, 'transferNotes'>; clock: Clock },
  viewer: Viewer,
  userId: string,
  handle: string,
  expected?: TransferPreview,
): Promise<TransferNotesResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  if ((await deps.users.findById(userId)) === null) return { kind: 'not_found' };
  const [recipient] = await deps.users.findActiveByHandles([handle]);
  if (recipient === undefined) return { kind: 'recipient_not_found' };
  const result = await deps.notes.transferNotes({
    confirmed: expected && { expected, to: recipient.handle },
    fromId: userId,
    toId: recipient.userId,
    audit: {
      actorId: viewer.userId,
      action: 'user.notes_transferred',
      targetId: userId,
      at: deps.clock.now(),
    },
    detail: (noteIds) => JSON.stringify({ to: recipient.handle, count: noteIds.length, noteIds }),
  });
  switch (result) {
    case 'actor_not_admin':
      return { kind: 'forbidden' };
    case 'book_access_denied':
      return { kind: 'book_access_denied' };
    case 'transfer_changed':
      return { kind: 'changed' };
    case 'owner_not_disabled':
      return { kind: 'not_disabled' };
    case 'recipient_not_active':
      return { kind: 'recipient_not_found' };
    default:
      return { kind: 'transferred', count: result };
  }
}

/** 監査ログ。新しい順に、before より前を limit 件まで */
export async function listAuditLogs(
  deps: { auditLogs: AuditLogRepository },
  viewer: Viewer,
  before: { at: Date; id: string } | null,
  limit: number,
  filter: AuditFilter = {},
): Promise<AuditLogRecord[] | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return deps.auditLogs.list(before, limit, filter);
}

export type AdminNoteResult =
  { kind: 'found'; note: Note } | { kind: 'forbidden' } | { kind: 'not_found' };

/**
 * readNoteAsAdmin で読む前に、どのノートかを確かめるためのもの。読めなければ null。
 * 中身は返さず、監査ログに残すノート（ほかの人の非公開ノートなど）では題も null にする。題だけでも、記録なしには見せない
 */
export async function peekNoteAsAdmin(
  deps: { notes: Pick<NoteRepository, 'findById'> },
  viewer: Viewer,
  id: string,
): Promise<(Pick<Note, 'number' | 'owner' | 'revision'> & { title: string | null }) | null> {
  const note = isAdmin(viewer) ? await deps.notes.findById(id) : null;
  if (note === null || !canRead(accessOf(note), viewer)) return null;
  const { number, owner, revision, title } = note;
  return { number, owner, revision, title: isAdminOverride(accessOf(note), viewer) ? null : title };
}

/**
 * 管理者としてノートを読む（POST /admin/notes/{id}/read）。返すのは公開中の版で、ほかの人の非公開ノートと、自分が指定されていないノートも読める。
 * そのどちらかを読んだときは、内容を返す前に監査ログに残す（残せなければ返さない）。
 * ゴミ箱のノートとまだ公開していないノートは、管理者にも見つからないときと同じ
 */
export async function readNoteAsAdmin(
  deps: { notes: Pick<NoteRepository, 'findById'>; auditLogs: AuditLogRepository; clock: Clock },
  viewer: Viewer,
  id: string,
): Promise<AdminNoteResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const note = await deps.notes.findById(id);
  if (note === null || !canRead(accessOf(note), viewer)) return { kind: 'not_found' };
  if (isAdminOverride(accessOf(note), viewer)) {
    await deps.auditLogs.add({
      actorId: viewer.userId,
      action: 'note.read_by_admin',
      targetId: note.id,
      detail: null,
      at: deps.clock.now(),
    });
  }
  return { kind: 'found', note };
}

/** 全体設定の初期値（一度も保存していないとき）。エディタは当面ライブプレビュー、言い換えの辞書は空、画像でないファイルの上限は 100 MiB、1 人の合計の上限はなし、外のサイトのリンクはすべてカードにする */
export const INITIAL_SITE_SETTINGS: SiteSettings = {
  defaultEditorMode: 'live',
  searchParaphrases: [],
  fileMaxMib: 100,
  uploadQuotaGib: null,
  showProfileEmail: false,
  linkCards: true,
  linkCardExcludedHosts: [],
  timeZone: 'Asia/Tokyo',
};

/** いまの全体設定。誰でも使う値（自分の情報の defaultEditorMode など）なので、権限は問わない */
export async function siteSettings(deps: {
  siteSettings: SiteSettingsRepository;
}): Promise<SiteSettings> {
  return (await deps.siteSettings.get()) ?? INITIAL_SITE_SETTINGS;
}

/** 管理画面で読む全体設定 */
export async function getSiteSettings(
  deps: { siteSettings: SiteSettingsRepository },
  viewer: Viewer,
): Promise<SiteSettings | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return siteSettings(deps);
}

const sameSettings = (a: SiteSettings, b: SiteSettings) =>
  a.defaultEditorMode === b.defaultEditorMode &&
  a.fileMaxMib === b.fileMaxMib &&
  a.uploadQuotaGib === b.uploadQuotaGib &&
  a.showProfileEmail === b.showProfileEmail &&
  a.linkCards === b.linkCards &&
  a.timeZone === b.timeZone &&
  JSON.stringify(a.linkCardExcludedHosts) === JSON.stringify(b.linkCardExcludedHosts) &&
  JSON.stringify(a.searchParaphrases) === JSON.stringify(b.searchParaphrases);

/** changed は、base を見たあとにほかの管理者が変えていて、何も変えなかったこと。current はいまの設定 */
export type SiteSettingsUpdateResult =
  | { kind: 'saved'; settings: SiteSettings }
  | { kind: 'changed'; current: SiteSettings }
  | { kind: 'forbidden' };

/**
 * 全体設定を next に変える。base は変える人が見ていた設定で、いまの設定と違えば、先の変更を知らないうちに消さないよう何も変えない。
 * もう next になっていれば（応答だけが届かなかった保存の送り直しなど）、base が違っても保存済みとして返す。
 * 変わったときだけ書き、監査ログに変えたあとの設定を残す
 */
export async function updateSiteSettings(
  deps: { siteSettings: SiteSettingsRepository; clock: Clock },
  viewer: Viewer,
  next: SiteSettings,
  base: SiteSettings,
): Promise<SiteSettingsUpdateResult> {
  if (!isAdmin(viewer)) return { kind: 'forbidden' };
  const stored = await deps.siteSettings.get();
  const current = stored ?? INITIAL_SITE_SETTINGS;
  if (sameSettings(current, next)) return { kind: 'saved', settings: current };
  if (!sameSettings(current, base)) return { kind: 'changed', current };
  const saved = await deps.siteSettings.update(next, stored, {
    actorId: viewer.userId,
    action: 'settings.changed',
    targetId: null,
    detail: JSON.stringify(next),
    at: deps.clock.now(),
  });
  if (saved) return { kind: 'saved', settings: next };
  // 読んでから書くまでの間に、ほかの管理者が変えた。いまの設定ともう一度照合する（同じ内容が先に保存されていれば、保存済みになる）
  return updateSiteSettings(deps, viewer, next, base);
}

/** 添付ファイルの使用量。人は、合計の大きい順に limit 人まで */
export async function attachmentUsage(
  deps: { attachments: Pick<AttachmentRepository, 'usage'> },
  viewer: Viewer,
  limit: number,
): Promise<AttachmentUsage | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return deps.attachments.usage(limit);
}

/** 管理画面に並べる、失敗したイベントの数。再実行して減れば、残りが出てくる */
const FAILED_DELIVERIES_LIMIT = 100;

/** イベントの配信の状態 */
export async function eventDeliveryStatus(
  deps: { outbox: Pick<EventOutbox, 'status'> },
  viewer: Viewer,
): Promise<OutboxStatus | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return deps.outbox.status(FAILED_DELIVERIES_LIMIT);
}

/** 隔離したイベントを、次の配信でもう一度配る。隔離していなければ何もしない */
export async function retryEventDelivery(
  deps: { outbox: Pick<EventOutbox, 'retry'> },
  viewer: Viewer,
  id: string,
): Promise<'accepted' | 'forbidden' | 'not_found'> {
  if (!isAdmin(viewer)) return 'forbidden';
  return (await deps.outbox.retry(id)) ? 'accepted' : 'not_found';
}

/** 意味検索の索引の状態を読む接続口。意味検索の設定がなければ semanticSearch は undefined */
interface SemanticIndexDeps {
  semanticSearch?: {
    index: Pick<SemanticIndex, 'status' | 'initialBuild' | 'retry'>;
    embedder: Pick<Embedder, 'model'>;
  };
}

/** 意味検索の索引の状態。設定がなければ configured が false */
export type SemanticIndexReport =
  | { configured: false }
  | ({
      configured: true;
      /** ready なら意味検索に使える。notStarted はジョブ処理がまだいまのモデルの世代を作り始めていない */
      state: InitialBuildState | 'notStarted';
      initialBuild: Pick<InitialBuild, 'remaining' | 'quarantined'> & {
        /** 隔離したまま使い始めてよい数（embeddingQuarantineLimit） */
        quarantineLimit: number;
      };
    } & Omit<SemanticIndexStatus, 'generation'>);

/** 管理画面に返す、埋め込みに失敗したノートの数の上限 */
const FAILED_EMBEDDINGS_LIMIT = 100;

/** 意味検索の索引の、いまのモデルの世代の状態 */
export async function semanticIndexStatus(
  { semanticSearch }: SemanticIndexDeps,
  viewer: Viewer,
): Promise<SemanticIndexReport | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  if (semanticSearch === undefined) return { configured: false };
  const { index, embedder } = semanticSearch;
  const [{ generation, ...status }, build] = await Promise.all([
    index.status(embeddingGeneration(embedder.model).id, FAILED_EMBEDDINGS_LIMIT),
    index.initialBuild(),
  ]);
  const { remaining, quarantined } = build;
  return {
    configured: true,
    state: generationState(generation, build),
    initialBuild: { remaining, quarantined, quarantineLimit: embeddingQuarantineLimit(build) },
    ...status,
  };
}

function generationState(
  generation: SemanticIndexStatus['generation'],
  build: InitialBuild,
): InitialBuildState | 'notStarted' {
  if (generation === null) return 'notStarted';
  if (generation.builtAt !== null) return 'ready';
  const state = initialBuildState(build);
  // 終えてよくても、作り終えたと記録するのは次のジョブなので、それまではまだ使えない
  return state === 'ready' ? 'building' : state;
}

/** 隔離したノートの埋め込みを、次のジョブでもう一度作る。隔離していなければ何もしない */
export async function retryNoteEmbedding(
  { semanticSearch }: SemanticIndexDeps,
  viewer: Viewer,
  noteId: string,
): Promise<'accepted' | 'forbidden'> {
  if (!isAdmin(viewer)) return 'forbidden';
  await semanticSearch?.index.retry(noteId);
  return 'accepted';
}
