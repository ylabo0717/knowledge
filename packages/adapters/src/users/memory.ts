import { isDeepStrictEqual } from 'node:util';
import {
  type AdminUserFilter,
  type AdminUserListQuery,
  type AdminUserSummary,
  type AuditEntry,
  type AuditFilter,
  type AuditLogRecord,
  type AuditLogRepository,
  avatarStorageKey,
  foldName,
  type IdempotencyKey,
  type MentionCandidate,
  type MentionTarget,
  mailboxOf,
  type NewSuggestion,
  type NoteOwner,
  type SignInOptions,
  type SiteSettings,
  type SiteSettingsRepository,
  type SsoIdentity,
  SsoLinkUnconfirmedError,
  type StoredComment,
  type Suggestion,
  type User,
  type UserProfileChanges,
  type UserRepository,
  type UserRole,
  withoutSpaces,
} from '@knowledge/core';
import type { MemoryBookRow } from '../books/memory-row.js';
import { uuidV7Ids } from '../ids/uuidv7.js';
import type { ManuscriptRow, PeerReviewRow } from '../peer-reviews/memory-row.js';
import type { ReviewRow } from '../reviews/memory-row.js';
import { MemoryStorageCleanupRepository } from '../storage-cleanups/memory.js';

const ssoKey = ({ issuer, subject }: SsoIdentity) => `${issuer}:${subject}`;

/** メモリーに持つユーザーの行。users と user_identities にあたる */
interface UserRow extends User {
  /** ログイン方式とその側の ID（`${provider}:${subject}`） */
  identities: Set<string>;
  createdAt: Date;
  lastLoginAt: Date | null;
  accessGeneration: number;
}

const ALL_MAILS: User['notificationMails'] = {
  published: 'all',
  comment: true,
  reply: true,
  mention: true,
  shared: true,
  invited: true,
  like: true,
  link: true,
  weekly: true,
};

/** メモリーに持つコメントの行。書いた人は ID だけを持ち、読むときに users から引く */
export type CommentRow = Omit<StoredComment, 'author'> & {
  authorId: string;
  /** 投稿の要求の Idempotency-Key。書いた人ごとに一意 */
  idempotency: IdempotencyKey | null;
};

/** メモリーに持つ修正提案の行。出したトークンか人は ID だけを持ち、読むときに名前を引く */
export type SuggestionRow = Omit<Suggestion, 'origin'> & Pick<NewSuggestion, 'sender'>;

/** メモリーに持つ API トークンの行 */
export interface TokenRow {
  id: string;
  userId: string;
  name: string;
  /** 保存されている文字列のまま。知らないスコープも入れられる */
  scopes: string[];
  createdAt: Date;
  lastUsedAt: Date | null;
  expiresAt: Date | null;
  revokedAt: Date | null;
}

/**
 * メモリーに持つユーザー。テストや手元の試行で使う。
 * ノート・セッション・トークン・ログインのコードのメモリー実装はこれを持ち主の表として共有する
 */
export class MemoryUserRepository implements UserRepository {
  private readonly rows = new Map<string, UserRow>();
  /** 公開先を変えるときに MemoryNoteRepository が照合するので、同じ利用者の集合でコメントといいねを共有する */
  readonly comments: CommentRow[] = [];
  readonly commentLikes = new Map<string, Set<string>>();
  /** 下書きと一緒に MemoryNoteRepository が閉じるので、comments と同じくここに持つ */
  readonly suggestions: SuggestionRow[] = [];
  /** ノートを引き継ぐとき、下書きと一緒に移すので、suggestions と同じくここに持つ */
  readonly reviews: ReviewRow[] = [];
  readonly peerReviews: PeerReviewRow[] = [];
  readonly reviewManuscripts: ManuscriptRow[] = [];
  /** 監査ログ。MemoryAuditLogRepository が読む */
  readonly bookRows = new Map<string, MemoryBookRow>();
  readonly audits: (AuditEntry & { id: string })[] = [];
  /** 秘密の値 → 画面のセッション。MemorySessionRepository が読み書きする。有効に戻すときに一緒に消すので、ここに持つ */
  readonly sessions = new Map<
    string,
    { id: string; userId: string; expiresAt: Date; confirmedAt: Date | null }
  >();
  /** 秘密の値 → API トークン。MemoryApiTokenRepository が読み書きする。sessions と同じ理由でここに持つ */
  readonly tokens = new Map<string, TokenRow>();
  /** アドレス → ログインのコードとリンク（どちらも最新の 1 つだけ）。MemoryLoginCodeRepository が読み書きする。sessions と同じ理由でここに持つ */
  readonly loginCodes = new Map<
    string,
    { challengeHash: string; codeHash: string; expiresAt: Date; sso: SsoIdentity | null }
  >();
  readonly loginLinks = new Map<string, { tokenHash: string; expiresAt: Date }>();

  /** storageCleanups はアイコンの画像の予約で、MemoryAttachmentRepository と共有できる */
  constructor(readonly storageCleanups = new MemoryStorageCleanupRepository()) {}

  /** ログイン方式と紐付いていないユーザーを書き、ID を返す。管理者や無効のユーザーを用意するのに使う */
  insert(user: {
    handle: string;
    displayName?: string;
    email?: string;
    role?: UserRole;
    disabled?: boolean;
    pending?: boolean;
    /** 省けば、どの記録よりも前から使っている人にする */
    createdAt?: Date;
  }): string {
    const id = uuidV7Ids.newId();
    this.rows.set(id, {
      id,
      handle: user.handle,
      displayName: user.displayName ?? user.handle,
      email: user.email ?? `${user.handle}@example.com`,
      role: user.role ?? 'member',
      disabled: user.disabled ?? false,
      pending: user.pending ?? false,
      editorMode: null,
      locale: null,
      avatarId: null,
      notificationMails: { ...ALL_MAILS },
      profileConfirmed: false,
      siteGuideSeen: false,
      introduction: { affiliation: '', bio: '', interests: [], interestsUpdatedAt: null },
      pickedNoteIds: [],
      identities: new Set(),
      createdAt: user.createdAt ?? new Date(0),
      lastLoginAt: null,
      accessGeneration: 0,
    });
    return id;
  }

  async signIn(email: string, at: Date, options: SignInOptions = {}): Promise<User> {
    const identity = options.sso ? ssoKey(options.sso) : `email:${email}`;
    const rows = [...this.rows.values()];
    const local = email.slice(0, email.lastIndexOf('@'));
    const linked = rows.find((r) => options.sso && r.identities.has(identity));
    const existing = linked ?? rows.find((r) => r.email === email);
    if (
      options.sso &&
      !linked &&
      existing &&
      options.linkConfirmedAt !== existing.accessGeneration
    ) {
      throw new SsoLinkUnconfirmedError();
    }
    const row =
      existing ??
      this.rows.get(
        this.insert({
          handle: freeHandle(local, rows),
          displayName: options.displayName ?? local,
          email,
          pending: options.pending ?? false,
          role: options.admin ? 'admin' : 'member',
          createdAt: at,
        }),
      );
    if (row === undefined) throw new Error('作ったユーザーが見つからない');
    if (options.admin && !existing) {
      this.audits.push({
        id: uuidV7Ids.newId(),
        actorId: null,
        action: 'user.role_changed',
        targetId: row.id,
        detail: 'admin',
        at,
      });
    }
    if (options.sso && !row.identities.has(identity)) {
      this.audits.push({
        id: uuidV7Ids.newId(),
        actorId: row.id,
        action: 'user.sso_linked',
        targetId: row.id,
        detail: options.sso.issuer,
        at,
      });
    }
    row.identities.add(identity);
    row.lastLoginAt = at;
    row.locale ??= options.locale ?? null;
    return toUser(row);
  }

  async accessGeneration(email: string): Promise<number> {
    return [...this.rows.values()].find((r) => r.email === email)?.accessGeneration ?? 0;
  }

  /** ID の人の accessGeneration。セッションを作るときに使う */
  generationOf(id: string): number | undefined {
    return this.rows.get(id)?.accessGeneration;
  }

  async findByEmail(email: string): Promise<User | null> {
    const row = [...this.rows.values()].find((r) => r.email === email);
    return row ? toUser(row) : null;
  }

  async hasDisabledIn(mailbox: string): Promise<boolean> {
    return [...this.rows.values()].some((r) => r.disabled && mailboxOf(r.email) === mailbox);
  }

  async findBySsoIdentity(identity: SsoIdentity): Promise<User | null> {
    const row = [...this.rows.values()].find((r) => r.identities.has(ssoKey(identity)));
    return row ? toUser(row) : null;
  }

  async findById(id: string): Promise<User | null> {
    const row = this.rows.get(id);
    return row ? toUser(row) : null;
  }

  async startedAt(id: string): Promise<Date> {
    const row = this.rows.get(id);
    if (!row) throw new Error(`ユーザー ${id} がいない`);
    return row.createdAt;
  }

  async findByHandle(handle: string): Promise<User | null> {
    const row = [...this.rows.values()].find((r) => r.handle === handle);
    return row ? toUser(row) : null;
  }

  async findActiveByHandles(handles: string[]): Promise<MentionTarget[]> {
    const wanted = new Set(handles);
    return [...this.rows.values()]
      .filter((r) => wanted.has(r.handle) && isActive(r))
      .map(({ id, handle, displayName }) => ({ userId: id, handle, displayName }));
  }

  async findByHandles(handles: string[]): Promise<NoteOwner[]> {
    const wanted = new Set(handles);
    return [...this.rows.values()]
      .filter((r) => wanted.has(r.handle))
      .map(({ id, handle, displayName, disabled }) => ({ id, handle, displayName, disabled }));
  }

  async searchActive(q: {
    text: string;
    excludeId: string;
    limit: number;
  }): Promise<MentionCandidate[]> {
    const compact = withoutSpaces(q.text);
    const displayName = (r: UserRow) => withoutSpaces(foldName(r.displayName));
    const same = (r: UserRow) => displayName(r) === compact || foldName(r.handle) === q.text;
    const starts = (r: UserRow) =>
      displayName(r).startsWith(compact) || foldName(r.handle).startsWith(q.text);
    return [...this.rows.values()]
      .filter((r) => r.id !== q.excludeId && isActive(r))
      .filter((r) => displayName(r).includes(compact) || foldName(r.handle).includes(q.text))
      .toSorted(
        (a, b) =>
          Number(same(b)) - Number(same(a)) ||
          Number(starts(b)) - Number(starts(a)) ||
          (a.handle < b.handle ? -1 : 1),
      )
      .slice(0, q.limit)
      .map(({ id, handle, displayName, introduction }) => ({
        id,
        handle,
        displayName,
        disabled: false,
        affiliation: introduction.affiliation,
      }));
  }

  async setAvatar(
    id: string,
    avatarId: string | null,
    at: Date,
    expected: string | null,
  ): Promise<boolean | 'conflict'> {
    const row = this.rows.get(id);
    if (row === undefined) return false;
    if (row.avatarId !== expected) return 'conflict';
    if (avatarId !== null && !this.storageCleanups.take(avatarStorageKey(avatarId))) return false;
    const previous = row.avatarId;
    row.avatarId = avatarId;
    if (previous !== null) await this.storageCleanups.reserve(avatarStorageKey(previous), at);
    return true;
  }

  async usesStorageKey(storageKey: string): Promise<boolean> {
    return [...this.rows.values()].some(
      ({ avatarId }) => avatarId !== null && avatarStorageKey(avatarId) === storageKey,
    );
  }

  async updateProfile(id: string, changes: UserProfileChanges): Promise<User | null> {
    const row = this.rows.get(id);
    if (row === undefined) return null;
    if (
      changes.basePickedNoteIds &&
      !isDeepStrictEqual(changes.basePickedNoteIds, row.pickedNoteIds)
    )
      return null;
    if (
      changes.baseDisplayName !== undefined &&
      changes.baseDisplayName !== row.displayName &&
      changes.displayName !== row.displayName
    )
      return null;
    const matches = (intro: UserProfileChanges['baseIntroduction']) =>
      intro &&
      intro.affiliation === row.introduction.affiliation &&
      intro.bio === row.introduction.bio &&
      isDeepStrictEqual(intro.interests, row.introduction.interests);
    if (
      changes.baseIntroduction &&
      !matches(changes.baseIntroduction) &&
      !matches(changes.introduction)
    )
      return null;
    if (changes.editorMode !== undefined) row.editorMode = changes.editorMode;
    if (changes.locale !== undefined) row.locale = changes.locale;
    if (changes.siteGuideSeen !== undefined) row.siteGuideSeen = changes.siteGuideSeen;
    const { notificationMails = {} } = changes;
    const written = Object.entries(notificationMails).filter(([, choice]) => choice !== undefined);
    Object.assign(row.notificationMails, Object.fromEntries(written));
    if (changes.displayName !== undefined) {
      row.displayName = changes.displayName;
      row.profileConfirmed = true;
    }
    if (changes.introduction !== undefined) {
      const { savedAt, ...written } = changes.introduction;
      const before = row.introduction;
      const same = JSON.stringify(before.interests) === JSON.stringify(written.interests);
      row.introduction = {
        ...written,
        interestsUpdatedAt:
          written.interests.length === 0 ? null : same ? before.interestsUpdatedAt : savedAt,
      };
    }
    if (changes.pickedNoteIds !== undefined) row.pickedNoteIds = [...changes.pickedNoteIds];
    return toUser(row);
  }

  async setRole(
    id: string,
    role: UserRole,
    audit: AuditEntry,
  ): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, (row) => (row.role === role ? null : { role }));
  }

  async setDisabled(
    id: string,
    disabled: boolean,
    audit: AuditEntry,
  ): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, (row) => {
      if (row.disabled === disabled) return null;
      if (!disabled) this.deleteSessions(id);
      return { disabled, pending: row.pending && !disabled };
    });
  }

  async revokeAccess(id: string, audit: AuditEntry): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, ({ email, identities, accessGeneration }) => {
      this.deleteSessions(id);
      this.loginCodes.delete(email);
      this.loginLinks.delete(email);
      for (const token of this.tokens.values()) {
        if (token.userId === id) token.revokedAt ??= audit.at;
      }
      return {
        identities: new Set([...identities].filter((v, i) => i === 0 || v.startsWith('email:'))),
        accessGeneration: accessGeneration + 1,
      };
    });
  }

  private deleteSessions(userId: string): void {
    for (const [secret, session] of this.sessions) {
      if (session.userId === userId) this.sessions.delete(secret);
    }
  }

  private changeAsAdmin(
    id: string,
    audit: AuditEntry,
    change: (row: UserRow) => Partial<UserRow> | null,
  ): User | null | 'actor_not_admin' {
    const row = this.rows.get(id);
    if (row === undefined) return null;
    const actor = audit.actorId === null ? null : this.rows.get(audit.actorId);
    if (actor !== null && !isActiveAdmin(actor)) return 'actor_not_admin';
    const changes = change(row);
    if (changes !== null) {
      Object.assign(row, changes);
      this.audits.push({ id: uuidV7Ids.newId(), ...audit });
    }
    return toUser(row);
  }

  async approve(id: string, audit: AuditEntry): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, (row) => (row.pending ? { pending: false } : null));
  }

  async reject(id: string, audit: AuditEntry): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, (row) =>
      row.pending ? { pending: false, disabled: true } : null,
    );
  }

  async activeAdminContacts(): Promise<Pick<User, 'email' | 'locale'>[]> {
    return [...this.rows.values()]
      .filter((row) => row.role === 'admin' && isActive(row))
      .map(({ email, locale }) => ({ email, locale }));
  }

  async listActiveMailChoices(): Promise<Pick<User, 'id' | 'notificationMails'>[]> {
    return [...this.rows.values()]
      .filter(isActive)
      .map(({ id, notificationMails }) => ({ id, notificationMails: { ...notificationMails } }));
  }

  async list({ text, filter, after, limit }: AdminUserListQuery): Promise<AdminUserSummary[]> {
    const matches: Record<AdminUserFilter, (row: UserRow) => boolean> = {
      pending: (row) => row.pending,
      disabled: (row) => row.disabled,
      admin: (row) => row.role === 'admin',
    };
    type Position = Pick<AdminUserSummary, 'handle' | 'pending'>;
    const precedes = (a: Position, b: Position) =>
      a.pending === b.pending ? a.handle < b.handle : a.pending;
    return [...this.rows.values()]
      .filter((row) => after === null || precedes(after, row))
      .filter((row) => filter === null || matches[filter](row))
      .filter((row) =>
        [row.displayName, row.handle, row.email].some((name) => foldName(name).includes(text)),
      )
      .sort((a, b) => (precedes(a, b) ? -1 : 1))
      .slice(0, limit)
      .map((row) => ({
        id: row.id,
        handle: row.handle,
        displayName: row.displayName,
        email: row.email,
        disabled: row.disabled,
        pending: row.pending,
        role: row.role,
        lastLoginAt: row.lastLoginAt,
      }));
  }

  /** ノートの持ち主として見せる情報。いなければ null */
  owner(id: string): NoteOwner | null {
    const row = this.rows.get(id);
    return row
      ? { id: row.id, handle: row.handle, displayName: row.displayName, disabled: row.disabled }
      : null;
  }
}

export const isActive = (user: Pick<User, 'disabled' | 'pending'>) =>
  !user.disabled && !user.pending;

export const isActiveAdmin = (
  user: Pick<User, 'role' | 'disabled' | 'pending'> | null | undefined,
): boolean => user?.role === 'admin' && isActive(user);

const toUser = ({
  id,
  handle,
  displayName,
  email,
  role,
  disabled,
  pending,
  editorMode,
  locale,
  avatarId,
  notificationMails,
  profileConfirmed,
  siteGuideSeen,
  introduction,
  pickedNoteIds,
}: UserRow): User => ({
  id,
  handle,
  displayName,
  email,
  role,
  disabled,
  pending,
  editorMode,
  locale,
  avatarId,
  notificationMails: { ...notificationMails },
  profileConfirmed,
  siteGuideSeen,
  introduction: { ...introduction, interests: [...introduction.interests] },
  pickedNoteIds: [...pickedNoteIds],
});

/** メモリーの監査ログ。MemoryUserRepository が書いたものを読む */
export class MemoryAuditLogRepository implements AuditLogRepository {
  constructor(private readonly users: MemoryUserRepository) {}

  async add(entry: AuditEntry): Promise<void> {
    this.users.audits.push({ id: uuidV7Ids.newId(), ...entry });
  }

  async list(
    before: { at: Date; id: string } | null,
    limit: number,
    filter: AuditFilter = {},
  ): Promise<AuditLogRecord[]> {
    const newer = (a: { at: Date; id: string }, b: { at: Date; id: string }) =>
      a.at.getTime() !== b.at.getTime() ? a.at.getTime() > b.at.getTime() : a.id > b.id;
    return this.users.audits
      .filter((entry) => {
        if (before !== null && !newer(before, entry)) return false;
        if (filter.action && entry.action !== filter.action) return false;
        if (filter.from && entry.at < filter.from) return false;
        if (filter.until && entry.at >= filter.until) return false;
        if (filter.handle === undefined) return true;
        return (
          (entry.actorId !== null && this.users.owner(entry.actorId)?.handle === filter.handle) ||
          (entry.targetId !== null && this.users.owner(entry.targetId)?.handle === filter.handle) ||
          (entry.action === 'user.notes_transferred' &&
            JSON.parse(entry.detail ?? '{}').to === filter.handle)
        );
      })
      .sort((a, b) => (newer(a, b) ? -1 : 1))
      .slice(0, limit)
      .map((entry) => ({
        id: entry.id,
        actor: entry.actorId === null ? null : this.users.owner(entry.actorId),
        action: entry.action,
        targetId: entry.targetId,
        targetUser: entry.targetId === null ? null : this.users.owner(entry.targetId),
        detail: entry.detail,
        at: entry.at,
      }));
  }
}

/** メモリーに持つ全体設定。監査ログは users の audits に書く */
export class MemorySiteSettingsRepository implements SiteSettingsRepository {
  private settings: SiteSettings | null = null;

  constructor(private readonly users: MemoryUserRepository) {}

  async get(): Promise<SiteSettings | null> {
    return this.settings && structuredClone(this.settings);
  }

  async update(
    settings: SiteSettings,
    base: SiteSettings | null,
    audit: AuditEntry,
  ): Promise<boolean> {
    if (!isDeepStrictEqual(this.settings, base)) return false;
    this.settings = structuredClone(settings);
    this.users.audits.push({ id: uuidV7Ids.newId(), ...audit });
    return true;
  }
}

/** local をユーザー名にする。使われていれば -2、-3 と番号を付けた、まだ使われていないもの */
function freeHandle(local: string, rows: readonly UserRow[]): string {
  const used = new Set(rows.map((r) => r.handle));
  let handle = local;
  for (let n = 2; used.has(handle); n++) handle = `${local}-${n}`;
  return handle;
}
