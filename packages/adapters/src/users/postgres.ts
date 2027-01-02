import {
  type AdminUserFilter,
  type AdminUserListQuery,
  type AdminUserSummary,
  type AuditEntry,
  type AuditFilter,
  type AuditLogRecord,
  type AuditLogRepository,
  avatarStorageKey,
  type MentionCandidate,
  type MentionTarget,
  type NoteOwner,
  type SignInOptions,
  type SiteSettings,
  type SiteSettingsRepository,
  type SsoIdentity,
  SsoLinkUnconfirmedError,
  type User,
  type UserProfileChanges,
  type UserRepository,
  type UserRole,
  withoutSpaces,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lt,
  max,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { alias, type PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { isUuid, uuidV7Ids } from '../ids/uuidv7.js';
import { deleteLoginCodes } from '../login-codes/postgres.js';
import { deleteSessions } from '../sessions/postgres.js';
import { reserveCleanup, takeReservation } from '../storage-cleanups/postgres.js';
import { revokeTokens } from '../tokens/postgres.js';
import { auditRow } from './audit-row.js';
import { ownerColumns, toOwner } from './owner.js';

const { users, userIdentities, auditLogs, siteSettings } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

const columns = {
  id: users.id,
  handle: users.handle,
  displayName: users.displayName,
  email: users.email,
  role: users.role,
  status: users.status,
  editorMode: users.editorMode,
  locale: users.locale,
  avatarId: users.avatarId,
  notificationMails: {
    published: users.mailOnPublished,
    comment: users.mailOnComment,
    reply: users.mailOnReply,
    mention: users.mailOnMention,
    shared: users.mailOnShared,
    invited: users.mailOnInvited,
    like: users.mailOnLike,
    link: users.mailOnLink,
    weekly: users.mailOnWeekly,
  },
  profileConfirmedAt: users.profileConfirmedAt,
  siteGuideSeen: users.siteGuideSeen,
  introduction: {
    affiliation: users.affiliation,
    bio: users.bio,
    interests: users.interests,
    interestsUpdatedAt: users.interestsUpdatedAt,
  },
  pickedNoteIds: users.pickedNoteIds,
};

type Status = (typeof users.status.enumValues)[number];

type Row = Omit<User, 'disabled' | 'pending' | 'profileConfirmed'> & {
  status: Status;
  profileConfirmedAt: Date | null;
};

/** ユーザー名が handles のどれかか。名前ごとに引数を作る in (…) は引数の数の上限（65535）に当たるので、配列 1 つで渡す */
const handleIn = (handles: string[]) => sql`${users.handle} = any(${sql.param(handles)}::text[])`;

const toUser = ({ status, profileConfirmedAt, ...row }: Row): User => ({
  ...row,
  disabled: status === 'disabled',
  pending: status === 'pending',
  profileConfirmed: profileConfirmedAt !== null,
});

type NameColumn = typeof users.displayName | typeof users.handle | typeof users.email;

/** 人を探すときの、表示名・ユーザー名・メールアドレスのそろえ方。中核の foldName と同じ */
const foldedName = (column: NameColumn) => sql`normalize(regexp_replace(
    translate(lower(normalize(${column}, NFKD)), '‘’ʼ', ${"'''"}),
    ${'([a-z])[\u0300-\u036f]+'}, ${'\\1'}, 'g'), NFC)`;

/**
 * columns のどれかが text（中核の authorSearchText でそろえたもの）を含むか。空の text はだれにでも含まれる。
 * like を使わないので、text の % と _ をエスケープしなくてよい
 */
const anyContains = (columns: NameColumn[], text: string) =>
  or(...columns.map((column) => sql`strpos(${foldedName(column)}, ${text}) > 0`));

export function authorNameMatches(text: string, exact = false) {
  const columns = [users.displayName, users.handle];
  return exact
    ? or(...columns.map((column) => sql`${foldedName(column)} = ${text}`))
    : anyContains(columns, text);
}

/** 管理画面の一覧の絞り込みの条件 */
const adminFilters: Record<AdminUserFilter, SQL> = {
  pending: eq(users.status, 'pending'),
  disabled: eq(users.status, 'disabled'),
  admin: eq(users.role, 'admin'),
};

/** SSO の ID に紐付いたユーザーの ID */
async function linkedUserId(
  db: Pick<Db, 'select'>,
  { issuer, subject }: SsoIdentity,
): Promise<string | undefined> {
  const [row] = await db
    .select({ userId: userIdentities.userId })
    .from(userIdentities)
    .where(and(eq(userIdentities.provider, issuer), eq(userIdentities.subject, subject)));
  return row?.userId;
}

/**
 * ユーザーを作ったもの（ID がいちばん小さい）のほかの、SSO の紐付けを外す。
 * 管理画面の最終ログインは紐付けの日時から出すので、残すものに引き継ぐ
 */
async function unlinkLaterSso(tx: Tx, userId: string) {
  const [first, ...later] = await tx
    .select()
    .from(userIdentities)
    .where(eq(userIdentities.userId, userId))
    .orderBy(asc(userIdentities.id));
  const unlinked = later.filter((identity) => identity.provider !== 'email').map(({ id }) => id);
  if (first === undefined || unlinked.length === 0) return;
  await tx
    .update(userIdentities)
    .set({
      lastLoginAt: sql`(select max(last_login_at) from user_identities where user_id = ${userId})`,
    })
    .where(eq(userIdentities.id, first.id));
  await tx.delete(userIdentities).where(inArray(userIdentities.id, unlinked));
}

/** 管理者の操作を書く直前に、操作した人がいまも有効な管理者かを確かめる */
export const isActiveAdmin = (row: Pick<Row, 'role' | 'status'> | undefined): boolean =>
  row?.role === 'admin' && row.status === 'active';

/**
 * ユーザー本体とログイン方式との紐付け。認証のモジュールが持つテーブル（users / user_identities）を読み書きし、
 * アイコンを替えるときは同じトランザクションで共通のテーブル storage_cleanups に画像の予約を書く
 */
export class PostgresUserRepository implements UserRepository {
  constructor(private readonly db: Db) {}

  async signIn(
    email: string,
    at: Date,
    {
      pending = false,
      admin = false,
      sso,
      linkConfirmedAt,
      displayName,
      locale,
    }: SignInOptions = {},
  ): Promise<User> {
    return this.db.transaction(async (tx) => {
      const local = email.slice(0, email.lastIndexOf('@'));
      /**
       * SSO の ID が付いている人か、アドレスの人の ID。付いていないアドレスの人は、本人だと確かめたときだけ返す。
       * アドレスを先に読むのは、同じ人の 2 つのログインが重なり、もう一方がユーザーを作って付けたところでも見つけるため
       */
      const findExisting = async () => {
        // 一括の失効（revokeAccess）と重ならないように押さえてから、紐付けと失効の回数を見る
        const [row] = await tx
          .select({ id: users.id, accessGeneration: users.accessGeneration })
          .from(users)
          .where(eq(users.email, email))
          .for('key share');
        const linked = sso && (await linkedUserId(tx, sso));
        if (row && sso && !linked && linkConfirmedAt !== row.accessGeneration) {
          throw new SsoLinkUnconfirmedError();
        }
        return linked ?? row?.id;
      };
      let userId = await findExisting();
      // ユーザー名が使われていれば -2、-3 と番号を付けて試す。同じアドレスを同時に作られたら、そのユーザーを使う
      for (let n = 1; userId === undefined; n++) {
        const [inserted] = await tx
          .insert(users)
          .values({
            id: uuidV7Ids.newId(),
            email,
            handle: n === 1 ? local : `${local}-${n}`,
            displayName: displayName ?? local,
            status: pending ? 'pending' : 'active',
            role: admin ? 'admin' : 'member',
            createdAt: at,
          })
          .onConflictDoNothing()
          .returning({ id: users.id });
        if (inserted && admin) {
          await tx.insert(auditLogs).values(
            auditRow({
              actorId: null,
              action: 'user.role_changed',
              targetId: inserted.id,
              detail: 'admin',
              at,
            }),
          );
        }
        userId = inserted?.id ?? (await findExisting());
      }
      const [identity] = await tx
        .insert(userIdentities)
        .values({
          id: uuidV7Ids.newId(),
          userId,
          provider: sso?.issuer ?? 'email',
          subject: sso?.subject ?? email,
          lastLoginAt: at,
        })
        .onConflictDoUpdate({
          target: [userIdentities.provider, userIdentities.subject],
          set: { lastLoginAt: at },
        })
        // 同時に 2 回ログインしても、紐付けたのは行を作った 1 回だけ
        .returning({ created: sql<boolean>`xmax = 0` });
      if (sso && identity?.created) {
        await tx.insert(auditLogs).values(
          auditRow({
            actorId: userId,
            action: 'user.sso_linked',
            targetId: userId,
            detail: sso.issuer,
            at,
          }),
        );
      }
      if (locale !== undefined) {
        await tx
          .update(users)
          .set({ locale })
          .where(and(eq(users.id, userId), isNull(users.locale)));
      }
      const [row] = await tx.select(columns).from(users).where(eq(users.id, userId));
      if (!row) throw new Error(`ユーザー ${userId} がない`);
      return toUser(row);
    });
  }

  async accessGeneration(email: string): Promise<number> {
    const [row] = await this.db
      .select({ generation: users.accessGeneration })
      .from(users)
      .where(eq(users.email, email));
    return row?.generation ?? 0;
  }

  async findByEmail(email: string): Promise<User | null> {
    const [row] = await this.db.select(columns).from(users).where(eq(users.email, email));
    return row ? toUser(row) : null;
  }

  async hasDisabledIn(mailbox: string): Promise<boolean> {
    // まとめ方は中核の mailboxOf と同じ
    const [row] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.status, 'disabled'),
          eq(sql`regexp_replace(${users.email}, ${'\\+[^@]*'}, '')`, mailbox),
        ),
      )
      .limit(1);
    return row !== undefined;
  }

  async findBySsoIdentity(identity: SsoIdentity): Promise<User | null> {
    const id = await linkedUserId(this.db, identity);
    return id === undefined ? null : this.findById(id);
  }

  async findById(id: string): Promise<User | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db.select(columns).from(users).where(eq(users.id, id));
    return row ? toUser(row) : null;
  }

  async startedAt(id: string): Promise<Date> {
    const [row] = await this.db
      .select({ createdAt: users.createdAt })
      .from(users)
      .where(eq(users.id, id));
    if (!row) throw new Error(`ユーザー ${id} がいない`);
    return row.createdAt;
  }

  async findByHandle(handle: string): Promise<User | null> {
    const [row] = await this.db.select(columns).from(users).where(eq(users.handle, handle));
    return row ? toUser(row) : null;
  }

  async findActiveByHandles(handles: string[]): Promise<MentionTarget[]> {
    if (handles.length === 0) return [];
    return this.db
      .select({ userId: users.id, handle: users.handle, displayName: users.displayName })
      .from(users)
      .where(and(handleIn(handles), eq(users.status, 'active')));
  }

  async findByHandles(handles: string[]): Promise<NoteOwner[]> {
    if (handles.length === 0) return [];
    const rows = await this.db.select(ownerColumns).from(users).where(handleIn(handles));
    return rows.map(toOwner);
  }

  async searchActive(q: {
    text: string;
    excludeId: string;
    limit: number;
  }): Promise<MentionCandidate[]> {
    const compact = withoutSpaces(q.text);
    const name = sql`replace(${foldedName(users.displayName)}, ' ', '')`;
    const handle = foldedName(users.handle);
    const namePosition = sql`strpos(${name}, ${compact})`;
    const handlePosition = sql`strpos(${handle}, ${q.text})`;
    const rows = await this.db
      .select({
        id: users.id,
        handle: users.handle,
        displayName: users.displayName,
        affiliation: users.affiliation,
      })
      .from(users)
      .where(
        and(
          eq(users.status, 'active'),
          ne(users.id, q.excludeId),
          sql`(${namePosition} > 0 or ${handlePosition} > 0)`,
        ),
      )
      .orderBy(
        sql`(${name} = ${compact} or ${handle} = ${q.text}) desc`,
        sql`(${namePosition} = 1 or ${handlePosition} = 1) desc`,
        sql`${users.handle} collate "C"`,
      )
      .limit(q.limit);
    return rows.map((row) => ({ ...row, disabled: false }));
  }

  async setRole(
    id: string,
    role: UserRole,
    audit: AuditEntry,
  ): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, async (before) =>
      before.role === role ? null : { role },
    );
  }

  async setDisabled(
    id: string,
    disabled: boolean,
    audit: AuditEntry,
  ): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, async ({ status }, tx) => {
      if (disabled === (status === 'disabled')) return null;
      if (disabled) return { status: 'disabled', disabledAt: audit.at };
      await deleteSessions(tx, id);
      return { status: 'active', disabledAt: null };
    });
  }

  async revokeAccess(id: string, audit: AuditEntry): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, async ({ email }, tx) => {
      await deleteSessions(tx, id);
      await deleteLoginCodes(tx, email);
      await revokeTokens(tx, id, audit.at);
      await unlinkLaterSso(tx, id);
      return { accessGeneration: sql`${users.accessGeneration} + 1` };
    });
  }

  /**
   * 操作した人がいまも有効な管理者であることを確かめて、ユーザーを変え、監査ログに audit を書く。
   * change はいまの行から変える列を決める。null なら何も変えず、監査ログにも書かない。空なら監査ログだけを書く
   */
  private async changeAsAdmin(
    id: string,
    audit: AuditEntry,
    change: (before: Row, tx: Tx) => Promise<PgUpdateSetSource<typeof users> | null>,
  ): Promise<User | null | 'actor_not_admin'> {
    if (!isUuid(id)) return null;
    return this.db.transaction(async (tx) => {
      // 対象と操作した人の行を ID の順にロックする（2 人が同時に外し合っても、順番待ちになり行き詰まらない）
      const locked = await tx
        .select(columns)
        .from(users)
        .where(inArray(users.id, audit.actorId === null ? [id] : [id, audit.actorId]))
        .orderBy(asc(users.id))
        .for('update');
      const before = locked.find((r) => r.id === id);
      if (before === undefined) return null;
      if (audit.actorId !== null && !isActiveAdmin(locked.find((r) => r.id === audit.actorId))) {
        return 'actor_not_admin';
      }
      const changes = await change(before, tx);
      if (changes === null) return toUser(before);
      const [row] = await tx
        .update(users)
        // 変える列がないときも行を返すよう、変わらない列を書く
        .set({ id: sql`${users.id}`, ...changes })
        .where(eq(users.id, id))
        .returning(columns);
      if (!row) return null;
      await tx.insert(auditLogs).values(auditRow(audit));
      return toUser(row);
    });
  }

  async list({ text, filter, after, limit }: AdminUserListQuery): Promise<AdminUserSummary[]> {
    // false が先に並ぶので、承認待ちの人が先になる
    const settled = sql`(${users.status} <> 'pending')`;
    const rows = await this.db
      .select({
        id: users.id,
        handle: users.handle,
        displayName: users.displayName,
        email: users.email,
        status: users.status,
        role: users.role,
        lastLoginAt: max(userIdentities.lastLoginAt),
      })
      .from(users)
      .leftJoin(userIdentities, eq(userIdentities.userId, users.id))
      .where(
        and(
          text === ''
            ? undefined
            : anyContains([users.displayName, users.handle, users.email], text),
          filter === null ? undefined : adminFilters[filter],
          after === null
            ? undefined
            : sql`(${settled}, ${users.handle}) > (${!after.pending}::boolean, ${after.handle}::text)`,
        ),
      )
      .groupBy(users.id)
      .orderBy(settled, asc(users.handle))
      .limit(limit);
    return rows.map(({ status, ...row }) => ({
      ...row,
      disabled: status === 'disabled',
      pending: status === 'pending',
    }));
  }

  async approve(id: string, audit: AuditEntry): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, async ({ status }) =>
      status === 'pending' ? { status: 'active' } : null,
    );
  }

  async reject(id: string, audit: AuditEntry): Promise<User | null | 'actor_not_admin'> {
    return this.changeAsAdmin(id, audit, async ({ status }) =>
      status === 'pending' ? { status: 'disabled', disabledAt: audit.at } : null,
    );
  }

  async activeAdminContacts(): Promise<Pick<User, 'email' | 'locale'>[]> {
    return this.db
      .select({ email: users.email, locale: users.locale })
      .from(users)
      .where(and(eq(users.role, 'admin'), eq(users.status, 'active')));
  }

  async listActiveMailChoices(): Promise<Pick<User, 'id' | 'notificationMails'>[]> {
    return this.db
      .select({ id: users.id, notificationMails: columns.notificationMails })
      .from(users)
      .where(eq(users.status, 'active'));
  }

  async setAvatar(
    id: string,
    avatarId: string | null,
    at: Date,
    expected: string | null,
  ): Promise<boolean | 'conflict'> {
    return this.db.transaction(async (tx) => {
      const [row] = await tx
        .select({ avatarId: users.avatarId })
        .from(users)
        .where(eq(users.id, id))
        .for('update');
      if (row === undefined) return false;
      if (row.avatarId !== expected) return 'conflict';
      if (avatarId !== null && !(await takeReservation(tx, avatarStorageKey(avatarId)))) {
        return false;
      }
      await tx.update(users).set({ avatarId }).where(eq(users.id, id));
      if (row.avatarId !== null) await reserveCleanup(tx, avatarStorageKey(row.avatarId), at);
      return true;
    });
  }

  async usesStorageKey(storageKey: string): Promise<boolean> {
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .where(sql`${avatarStorageKey('')} || ${users.avatarId}::text = ${storageKey}`)
      .limit(1);
    return rows.length > 0;
  }

  async updateProfile(id: string, changes: UserProfileChanges): Promise<User | null> {
    const mails = changes.notificationMails;
    const intro = changes.introduction;
    const base = changes.baseIntroduction;
    // 応答だけ失って同じ要求を送ることがある。自己紹介は3項目まとめて同じ場合だけ保存済み。
    const matches = (value: UserProfileChanges['baseIntroduction']) =>
      value &&
      and(
        eq(users.affiliation, value.affiliation),
        eq(users.bio, value.bio),
        eq(users.interests, value.interests),
      );
    const [row] = await this.db
      .update(users)
      .set({
        // 何も変えないときも行を返すよう、変わらない列を書く
        id: sql`${users.id}`,
        ...(changes.editorMode !== undefined && { editorMode: changes.editorMode }),
        // undefined の列は書かれない
        locale: changes.locale,
        mailOnPublished: mails?.published,
        mailOnComment: mails?.comment,
        mailOnReply: mails?.reply,
        mailOnMention: mails?.mention,
        mailOnShared: mails?.shared,
        mailOnInvited: mails?.invited,
        mailOnLike: mails?.like,
        mailOnLink: mails?.link,
        mailOnWeekly: mails?.weekly,
        ...(changes.displayName !== undefined && {
          displayName: changes.displayName,
          profileConfirmedAt: sql`coalesce(${users.profileConfirmedAt}, now())`,
        }),
        pickedNoteIds: changes.pickedNoteIds,
        siteGuideSeen: changes.siteGuideSeen,
        ...(intro !== undefined && {
          affiliation: intro.affiliation,
          bio: intro.bio,
          interests: intro.interests,
          // 同じ文の中の users.interests は、書き換える前の値
          interestsUpdatedAt:
            intro.interests.length === 0
              ? null
              : sql`case when ${users.interests} = ${sql.param(intro.interests, users.interests)} then ${users.interestsUpdatedAt} else ${sql.param(intro.savedAt, users.interestsUpdatedAt)} end`,
        }),
      })
      .where(
        and(
          eq(users.id, id),
          changes.basePickedNoteIds && eq(users.pickedNoteIds, changes.basePickedNoteIds),
          changes.baseDisplayName === undefined
            ? undefined
            : or(
                eq(users.displayName, changes.baseDisplayName),
                changes.displayName === undefined
                  ? undefined
                  : eq(users.displayName, changes.displayName),
              ),
          base && or(matches(base), matches(intro)),
        ),
      )
      .returning(columns);
    return row ? toUser(row) : null;
  }
}

const actors = alias(users, 'actors');
const targets = alias(users, 'targets');

/** 監査ログの操作した人・対象の人を、持ち主と同じ形にする。つないだ行がなければ null */
const ownerOf = (
  row: { id: string; handle: string; displayName: string; status: Status } | null,
): NoteOwner | null =>
  row === null
    ? null
    : {
        id: row.id,
        handle: row.handle,
        displayName: row.displayName,
        disabled: row.status === 'disabled',
      };

/** 監査ログ（audit_logs）を読む。操作した人と対象のユーザーのいまの名前を添える */
export class PostgresAuditLogRepository implements AuditLogRepository {
  constructor(private readonly db: Db) {}

  async add(entry: AuditEntry): Promise<void> {
    await this.db.insert(auditLogs).values(auditRow(entry));
  }

  async list(
    before: { at: Date; id: string } | null,
    limit: number,
    filter: AuditFilter = {},
  ): Promise<AuditLogRecord[]> {
    const rows = await this.db
      .select({
        id: auditLogs.id,
        action: auditLogs.action,
        targetId: auditLogs.targetId,
        detail: auditLogs.detail,
        at: auditLogs.createdAt,
        actor: {
          id: actors.id,
          handle: actors.handle,
          displayName: actors.displayName,
          status: actors.status,
        },
        target: {
          id: targets.id,
          handle: targets.handle,
          displayName: targets.displayName,
          status: targets.status,
        },
      })
      .from(auditLogs)
      .leftJoin(actors, eq(actors.id, auditLogs.actorId))
      .leftJoin(targets, eq(targets.id, auditLogs.targetId))
      .where(
        and(
          before === null
            ? undefined
            : or(
                lt(auditLogs.createdAt, before.at),
                and(eq(auditLogs.createdAt, before.at), lt(auditLogs.id, before.id)),
              ),
          filter.action && eq(auditLogs.action, filter.action),
          filter.from && gte(auditLogs.createdAt, filter.from),
          filter.until && lt(auditLogs.createdAt, filter.until),
          filter.handle === undefined
            ? undefined
            : or(
                eq(actors.handle, filter.handle),
                eq(targets.handle, filter.handle),
                sql`case when ${auditLogs.action} = 'user.notes_transferred' then ${auditLogs.detail}::jsonb ->> 'to' end = ${filter.handle}`,
              ),
        ),
      )
      .orderBy(desc(auditLogs.createdAt), desc(auditLogs.id))
      .limit(limit);
    return rows.map(({ actor, target, ...row }) => ({
      ...row,
      actor: ownerOf(actor),
      targetUser: ownerOf(target),
    }));
  }
}

/** 全体設定。行は 1 つ（id は 1）で、書くときに作るか書き換える */
export class PostgresSiteSettingsRepository implements SiteSettingsRepository {
  constructor(private readonly db: Db) {}

  async get(): Promise<SiteSettings | null> {
    const [row] = await this.db
      .select({
        defaultEditorMode: siteSettings.defaultEditorMode,
        searchParaphrases: siteSettings.searchParaphrases,
        fileMaxMib: siteSettings.fileMaxMib,
        uploadQuotaGib: siteSettings.uploadQuotaGib,
        showProfileEmail: siteSettings.showProfileEmail,
        linkCards: siteSettings.linkCards,
        linkCardExcludedHosts: siteSettings.linkCardExcludedHosts,
        timeZone: siteSettings.timeZone,
      })
      .from(siteSettings)
      .where(eq(siteSettings.id, 1));
    return row ?? null;
  }

  async update(
    settings: SiteSettings,
    base: SiteSettings | null,
    audit: AuditEntry,
  ): Promise<boolean> {
    return this.db.transaction(async (tx) => {
      const values = {
        defaultEditorMode: settings.defaultEditorMode,
        searchParaphrases: settings.searchParaphrases,
        fileMaxMib: settings.fileMaxMib,
        uploadQuotaGib: settings.uploadQuotaGib,
        showProfileEmail: settings.showProfileEmail,
        linkCards: settings.linkCards,
        linkCardExcludedHosts: settings.linkCardExcludedHosts,
        timeZone: settings.timeZone,
        updatedAt: audit.at,
      };
      // 照合と書き込みを 1 つの文で行う。ほかの書き込みの途中なら終わるのを待ち、書いたあとの行と比べる
      const written =
        base === null
          ? await tx
              .insert(siteSettings)
              .values({ id: 1, ...values })
              .onConflictDoNothing()
              .returning({ id: siteSettings.id })
          : await tx
              .update(siteSettings)
              .set(values)
              .where(
                and(
                  eq(siteSettings.id, 1),
                  eq(siteSettings.showProfileEmail, base.showProfileEmail),
                  eq(siteSettings.linkCards, base.linkCards),
                  eq(siteSettings.linkCardExcludedHosts, base.linkCardExcludedHosts),
                  eq(siteSettings.timeZone, base.timeZone),
                  eq(siteSettings.defaultEditorMode, base.defaultEditorMode),
                  eq(siteSettings.searchParaphrases, base.searchParaphrases),
                  eq(siteSettings.fileMaxMib, base.fileMaxMib),
                  sql`${siteSettings.uploadQuotaGib} is not distinct from ${base.uploadQuotaGib}`,
                ),
              )
              .returning({ id: siteSettings.id });
      if (written.length === 0) return false;
      await tx.insert(auditLogs).values(auditRow(audit));
      return true;
    });
  }
}
