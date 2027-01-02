import {
  type InboxKind,
  isInAppKind,
  isInboxKind,
  type MailedKind,
  type NotificationCursor,
  type NotificationEntry,
  type NotificationOutcome,
  type NotificationReadTarget,
  type NotificationRepository,
  type PendingNotification,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { dayIn } from '../day-sql.js';
import { isUuid } from '../ids/uuidv7.js';

const { notifications } = schema;

/** 1 つの文で作る通知の数。文に渡せる値の数（65,535）を超えないようにする */
const INSERT_BATCH = 1000;

const notDropped = sql`${notifications.outcome} is distinct from 'dropped'`;

/** 画面の一覧に出す種類（中核の InboxKind） */
const inInbox = ne(notifications.kind, 'published');

// 同じノートかコメントに同じ日（timeZone の暦の日）に付いたいいねは 1 行にまとめ、いちばん新しい通知で代表する
const inboxKey = (timeZone: string) => sql`case when ${notifications.kind} = 'like'
  then coalesce(${notifications.commentId}, ${notifications.noteId})::text || ${dayIn(notifications.createdAt, timeZone)}::text
  else ${notifications.id}::text end`;

const pendingColumns = {
  id: notifications.id,
  recipientId: notifications.recipientId,
  // 画面だけで知らせる種類は、作るときに結果を決めるので、まだ送っていないものには入らない
  kind: sql<MailedKind>`${notifications.kind}`,
  noteId: notifications.noteId,
  actorId: notifications.actorId,
  commentId: notifications.commentId,
  linkedNoteIds: notifications.linkedNoteIds,
  suggestionId: notifications.suggestionId,
  createdAt: notifications.createdAt,
  read: sql<boolean>`${notifications.readAt} is not null`,
};

/** 一覧に出す通知のうち、id と、一覧でそれより後ろに並ぶもの。id が recipientId への通知でなければ何にも当たらない */
const upTo = (recipientId: string, id: string): SQL =>
  sql`${inInbox} and (${notifications.createdAt}, ${notifications.id}) <= (
    select n.created_at, n.id from ${notifications} n where n.id = ${id}::uuid and n.recipient_id = ${recipientId}::uuid
  )`;

/** at に既読にする。まだ見ていなければ、見たことにもする */
const readSince = (at: Date) => ({
  seenAt: sql`coalesce(${notifications.seenAt}, ${at.toISOString()})`,
  readAt: at,
});

/** 既読にする通知の条件。ID の形が正しくなければ null */
function readRange(recipientId: string, target: NotificationReadTarget): SQL[] | null {
  if ('commentIds' in target) {
    return [
      ne(notifications.kind, 'like'),
      inArray(notifications.commentId, target.commentIds.filter(isUuid)),
    ];
  }
  if ('noteId' in target) {
    return isUuid(target.noteId) ? [eq(notifications.noteId, target.noteId)] : null;
  }
  const id = 'throughId' in target ? target.throughId : target.notificationId;
  if (!isUuid(id)) return null;
  const range = [upTo(recipientId, id)];
  if ('notificationId' in target) {
    const key = inboxKey(target.timeZone);
    range.push(sql`${key} = (select ${key} from ${notifications} where id = ${id}::uuid)`);
  }
  return range;
}

/** 通知の記録。通知のモジュールが持つテーブル（notifications）だけを読み書きする */
export class PostgresNotificationRepository implements NotificationRepository {
  constructor(private readonly db: Db) {}

  async add(added: Parameters<NotificationRepository['add']>[0]): Promise<void> {
    for (let i = 0; i < added.length; i += INSERT_BATCH) {
      const values = added.slice(i, i + INSERT_BATCH).map(({ at, ...n }) => ({
        ...n,
        createdAt: at,
        // 一覧に出さないものは初めから見たことにし、ベルの数の索引（notifications_unseen）に溜めない
        seenAt: isInboxKind(n.kind) ? null : at,
        ...(isInAppKind(n.kind) ? { outcome: 'mail_off' as const, finishedAt: at } : {}),
      }));
      await this.db
        .insert(notifications)
        .values(values)
        .onConflictDoNothing({ target: notifications.key });
    }
  }

  async listNotifiedLinks(noteId: string): Promise<string[]> {
    const rows = await this.db
      .select({ linkedNoteIds: notifications.linkedNoteIds })
      .from(notifications)
      .where(
        and(eq(notifications.noteId, noteId), isNotNull(notifications.linkedNoteIds), notDropped),
      );
    return rows.flatMap((r) => r.linkedNoteIds ?? []);
  }

  async listNotified(noteId: string, kinds: MailedKind[], recipientIds: string[]) {
    if (recipientIds.length === 0) return [];
    // ノートと受け取る人の索引（notifications_note）で引く
    return this.db
      .select({
        kind: sql<MailedKind>`${notifications.kind}`,
        recipientId: notifications.recipientId,
        actorId: notifications.actorId,
      })
      .from(notifications)
      .where(
        and(
          sql`${notifications.recipientId} = any(${sql.param(recipientIds)}::uuid[])`,
          eq(notifications.noteId, noteId),
          inArray(notifications.kind, kinds),
          isNull(notifications.commentId),
          notDropped,
        ),
      );
  }

  async listPending(limit: number, likesUntil?: Date): Promise<PendingNotification[]> {
    return this.db
      .select(pendingColumns)
      .from(notifications)
      .where(
        and(
          isNull(notifications.outcome),
          likesUntil &&
            or(ne(notifications.kind, 'like'), lte(notifications.createdAt, likesUntil)),
        ),
      )
      .orderBy(
        sql`${notifications.postponedAt} asc nulls first`,
        sql`${notifications.kind} = 'published'`,
        asc(notifications.createdAt),
        asc(notifications.id),
      )
      .limit(limit);
  }

  async findPending(id: string): Promise<PendingNotification | null> {
    const [row] = await this.db
      .select(pendingColumns)
      .from(notifications)
      .where(and(eq(notifications.id, id), isNull(notifications.outcome)));
    return row ?? null;
  }

  async listPendingLikes({
    recipientId,
    noteId,
    commentId,
  }: Parameters<NotificationRepository['listPendingLikes']>[0]): Promise<string[]> {
    const rows = await this.db
      .select({ id: notifications.id })
      .from(notifications)
      .where(
        and(
          eq(notifications.kind, 'like'),
          isNull(notifications.outcome),
          isNull(notifications.readAt),
          eq(notifications.recipientId, recipientId),
          eq(notifications.noteId, noteId),
          sql`${notifications.commentId} is not distinct from ${commentId}`,
        ),
      );
    return rows.map(({ id }) => id);
  }

  async postpone(ids: string[], at: Date): Promise<void> {
    await this.mark({ postponedAt: at }, [
      inArray(notifications.id, ids),
      isNull(notifications.outcome),
    ]);
  }

  async expirePending(before: Date, at: Date): Promise<number> {
    const { count } = await this.db
      .update(notifications)
      .set({ outcome: 'expired', finishedAt: at })
      .where(and(isNull(notifications.outcome), lt(notifications.createdAt, before)));
    return count;
  }

  async deletePublished(before: Date): Promise<number> {
    const { count } = await this.db
      .delete(notifications)
      .where(and(eq(notifications.kind, 'published'), lte(notifications.finishedAt, before)));
    return count;
  }

  async finish(ids: string[], outcome: NotificationOutcome, at: Date): Promise<void> {
    await this.mark({ outcome, finishedAt: at }, [
      inArray(notifications.id, ids),
      isNull(notifications.outcome),
    ]);
  }

  async list(
    recipientId: string,
    {
      timeZone,
      after,
      limit,
      unseen,
      unread,
      comments,
      mutedNoteIds = [],
    }: Parameters<NotificationRepository['list']>[1],
  ): Promise<{ items: NotificationEntry[]; next: NotificationCursor | null }> {
    const group = sql`partition by ${inboxKey(timeZone)}`;
    const rows = this.db.$with('rows').as(
      this.db
        .select({
          id: notifications.id,
          kind: sql<InboxKind>`${notifications.kind}`.as('kind'),
          noteId: notifications.noteId,
          actorId: notifications.actorId,
          commentId: notifications.commentId,
          linkedNoteIds: notifications.linkedNoteIds,
          suggestionId: notifications.suggestionId,
          createdAt: notifications.createdAt,
          count: sql<number>`(count(*) over (${group}))::int`.as('count'),
          read: sql<boolean>`bool_and(${notifications.readAt} is not null) over (${group})`.as(
            'read',
          ),
          rank: sql<number>`row_number() over (${group} order by ${notifications.createdAt} desc, ${notifications.id} desc)`.as(
            'rank',
          ),
        })
        .from(notifications)
        .where(
          and(
            eq(notifications.recipientId, recipientId),
            notDropped,
            inInbox,
            comments ? inArray(notifications.kind, ['comment', 'reply']) : undefined,
            unseen ? isNull(notifications.seenAt) : undefined,
            mutedNoteIds.length === 0
              ? undefined
              : sql`${notifications.noteId} <> all(${sql.param(mutedNoteIds)}::uuid[])`,
          ),
        ),
    );
    // 続きがあるかを知るために 1 件多く読む
    const found = await this.db
      .with(rows)
      .select()
      .from(rows)
      .where(
        and(
          eq(rows.rank, 1),
          unread ? eq(rows.read, false) : undefined,
          after === undefined
            ? undefined
            : sql`(${rows.createdAt}, ${rows.id}) < (${after.at.toISOString()}::timestamptz, ${after.id}::uuid)`,
        ),
      )
      .orderBy(desc(rows.createdAt), desc(rows.id))
      .limit(limit + 1);
    const items = found.slice(0, limit).map(({ rank: _rank, ...entry }) => entry);
    const last = items.at(-1);
    return {
      items,
      next: found.length > limit && last ? { at: last.createdAt, id: last.id } : null,
    };
  }

  async markSeen(recipientId: string, throughId: string, at: Date): Promise<void> {
    if (!isUuid(throughId)) return;
    await this.mark({ seenAt: at }, [
      eq(notifications.recipientId, recipientId),
      isNull(notifications.seenAt),
      upTo(recipientId, throughId),
    ]);
  }

  async markRead(recipientId: string, target: NotificationReadTarget, at: Date): Promise<void> {
    const where = readRange(recipientId, target);
    if (where === null) return;
    await this.mark(readSince(at), [
      eq(notifications.recipientId, recipientId),
      isNull(notifications.readAt),
      ...where,
    ]);
  }

  async markKeyRead(key: string, at: Date): Promise<void> {
    await this.db
      .update(notifications)
      .set(readSince(at))
      .where(and(eq(notifications.key, key), isNull(notifications.readAt)));
  }

  /**
   * where のどれにも当たる通知をまとめて書き換える。同じ通知を別の順に押さえると、同時に届いた「見た」「読んだ」や、メールの結果の記録が互いに待ち合うので、
   * ID の順に押さえてから書く（1 つの update が行を押さえる順は、DB の実行計画しだいで決まらない）
   */
  private async mark(set: PgUpdateSetSource<typeof notifications>, where: SQL[]): Promise<void> {
    await this.db.transaction(async (tx) => {
      const held = await tx
        .select({ id: notifications.id })
        .from(notifications)
        .where(and(...where))
        .orderBy(asc(notifications.id))
        .for('no key update');
      if (held.length === 0) return;
      const ids = held.map((r) => r.id);
      await tx
        .update(notifications)
        .set(set)
        .where(sql`${notifications.id} = any(${sql.param(ids)}::uuid[])`);
    });
  }
}
