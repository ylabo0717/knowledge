import {
  dayAt,
  type InboxKind,
  isInAppKind,
  isInboxKind,
  type MailedKind,
  type NotificationCursor,
  type NotificationEntry,
  type NotificationOutcome,
  type NotificationReadTarget,
  type NotificationRepository,
  type NotificationTarget,
  type PendingNotification,
} from '@knowledge/core';

type Row = NotificationTarget & {
  id: string;
  createdAt: Date;
  key: string;
  outcome: NotificationOutcome | null;
  postponedAt: Date | null;
  finishedAt: Date | null;
  seenAt: Date | null;
  readAt: Date | null;
};

type InboxRow = Row & { kind: InboxKind };
type MailedRow = Row & { kind: MailedKind };

/** 一覧の並び（作成日時の新しい順、同じなら ID の大きい順）で a が b より前なら負 */
const newestFirst = (a: NotificationCursor, b: NotificationCursor) =>
  b.at.getTime() - a.at.getTime() || (a.id === b.id ? 0 : a.id > b.id ? -1 : 1);

const positionOf = ({ id, createdAt }: { id: string; createdAt: Date }): NotificationCursor => ({
  at: createdAt,
  id,
});

const inboxKey = (row: Row, timeZone: string) =>
  row.kind === 'like' ? `${row.commentId ?? row.noteId}:${dayAt(row.createdAt, timeZone)}` : row.id;

/** メモリーに持つ通知の記録。テストや手元の試行で使う */
export class MemoryNotificationRepository implements NotificationRepository {
  private rows: Row[] = [];

  async add(notifications: Parameters<NotificationRepository['add']>[0]): Promise<void> {
    for (const { key, at, ...n } of notifications) {
      if (this.rows.some((r) => r.key === key)) continue;
      this.rows.push({
        ...n,
        key,
        createdAt: at,
        outcome: isInAppKind(n.kind) ? 'mail_off' : null,
        postponedAt: null,
        finishedAt: isInAppKind(n.kind) ? at : null,
        seenAt: null,
        readAt: null,
      });
    }
  }

  async listNotifiedLinks(noteId: string): Promise<string[]> {
    return this.rows
      .filter((r) => r.noteId === noteId && r.outcome !== 'dropped')
      .flatMap((r) => r.linkedNoteIds ?? []);
  }

  async listNotified(noteId: string, kinds: MailedKind[], recipientIds: string[]) {
    return this.rows
      .filter((r): r is MailedRow => !isInAppKind(r.kind))
      .filter((r) => r.noteId === noteId && r.commentId === null)
      .filter((r) => kinds.some((kind) => kind === r.kind) && r.outcome !== 'dropped')
      .filter((r) => recipientIds.includes(r.recipientId))
      .map(({ kind, recipientId, actorId }) => ({ kind, recipientId, actorId }));
  }

  async listPending(limit: number, likesUntil?: Date): Promise<PendingNotification[]> {
    return this.rows
      .filter((r): r is MailedRow => !isInAppKind(r.kind))
      .filter((r) => r.outcome === null)
      .filter((r) => r.kind !== 'like' || !likesUntil || r.createdAt <= likesUntil)
      .toSorted(
        (a, b) =>
          (a.postponedAt?.getTime() ?? -1) - (b.postponedAt?.getTime() ?? -1) ||
          Number(a.kind === 'published') - Number(b.kind === 'published') ||
          a.createdAt.getTime() - b.createdAt.getTime() ||
          (a.id < b.id ? -1 : 1),
      )
      .slice(0, limit)
      .map(
        ({
          key: _key,
          outcome: _outcome,
          postponedAt: _postponedAt,
          finishedAt: _finishedAt,
          seenAt: _seenAt,
          readAt,
          ...n
        }) => ({ ...n, read: readAt !== null }),
      );
  }

  async findPending(id: string): Promise<PendingNotification | null> {
    return (await this.listPending(this.rows.length)).find((n) => n.id === id) ?? null;
  }

  async listPendingLikes({
    recipientId,
    noteId,
    commentId,
  }: Parameters<NotificationRepository['listPendingLikes']>[0]): Promise<string[]> {
    return this.rows
      .filter((r) => r.kind === 'like' && r.outcome === null && r.readAt === null)
      .filter((r) => r.recipientId === recipientId && r.noteId === noteId)
      .filter((r) => r.commentId === commentId)
      .map((r) => r.id);
  }

  async postpone(ids: string[], at: Date): Promise<void> {
    const pending = this.rows.filter((r) => ids.includes(r.id) && r.outcome === null);
    for (const row of pending) row.postponedAt = at;
  }

  async expirePending(before: Date, at: Date): Promise<number> {
    const old = this.rows.filter((r) => r.outcome === null && r.createdAt < before);
    for (const row of old) Object.assign(row, { outcome: 'expired', finishedAt: at });
    return old.length;
  }

  async deletePublished(before: Date): Promise<number> {
    const kept = this.rows.filter(
      (r) => r.kind !== 'published' || r.finishedAt === null || r.finishedAt > before,
    );
    const deleted = this.rows.length - kept.length;
    this.rows = kept;
    return deleted;
  }

  async finish(ids: string[], outcome: NotificationOutcome, at: Date): Promise<void> {
    const pending = this.rows.filter((r) => ids.includes(r.id) && r.outcome === null);
    for (const row of pending) Object.assign(row, { outcome, finishedAt: at });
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
    const groups = new Map<string, InboxRow[]>();
    const rows = this.rows
      .filter((r): r is InboxRow => isInboxKind(r.kind))
      .filter((r) => r.recipientId === recipientId && r.outcome !== 'dropped')
      .filter((r) => !comments || r.kind === 'comment' || r.kind === 'reply')
      .filter((r) => !unseen || r.seenAt === null)
      .filter((r) => !mutedNoteIds.includes(r.noteId))
      .toSorted((a, b) => newestFirst(positionOf(a), positionOf(b)));
    for (const row of rows) {
      const key = inboxKey(row, timeZone);
      groups.set(key, [...(groups.get(key) ?? []), row]);
    }
    const entries = [...groups.values()].flatMap(([newest, ...rest]): NotificationEntry[] => {
      if (newest === undefined) return [];
      const { id, kind, noteId, actorId, commentId, linkedNoteIds, suggestionId, createdAt } =
        newest;
      const read = [newest, ...rest].every((r) => r.readAt !== null);
      if (unread && read) return [];
      return [
        {
          id,
          kind,
          noteId,
          actorId,
          commentId,
          linkedNoteIds,
          suggestionId,
          createdAt,
          count: rest.length + 1,
          read,
        },
      ];
    });
    const rest = entries.filter((e) => !after || newestFirst(after, positionOf(e)) < 0);
    const items = rest.slice(0, limit);
    const last = items.at(-1);
    return { items, next: rest.length > limit && last ? positionOf(last) : null };
  }

  async markSeen(recipientId: string, throughId: string, at: Date): Promise<void> {
    for (const row of this.through(recipientId, throughId)) row.seenAt ??= at;
  }

  async markRead(recipientId: string, target: NotificationReadTarget, at: Date): Promise<void> {
    this.read(this.readRange(recipientId, target), at);
  }

  async markKeyRead(key: string, at: Date): Promise<void> {
    this.read(
      this.rows.filter((r) => r.key === key),
      at,
    );
  }

  private read(rows: Row[], at: Date) {
    for (const row of rows) {
      row.seenAt ??= at;
      row.readAt ??= at;
    }
  }

  /** 既読にする通知 */
  private readRange(recipientId: string, target: NotificationReadTarget): Row[] {
    if ('throughId' in target) return this.through(recipientId, target.throughId);
    if ('notificationId' in target)
      return this.through(recipientId, target.notificationId, target.timeZone);
    const mine = this.rows.filter((r) => r.recipientId === recipientId);
    if ('noteId' in target) return mine.filter((r) => r.noteId === target.noteId);
    return mine.filter(
      (r) => r.kind !== 'like' && r.commentId !== null && target.commentIds.includes(r.commentId),
    );
  }

  /** recipientId への一覧に出す通知のうち、id のものと、一覧でそれより後ろに並ぶもの。時間帯 rowsOf を渡すと、その日で分けた一覧の同じ行のものだけ */
  private through(recipientId: string, id: string, rowsOf?: string): Row[] {
    const mine = this.rows.filter((r) => r.recipientId === recipientId && isInboxKind(r.kind));
    const top = mine.find((r) => r.id === id);
    if (top === undefined) return [];
    return mine.filter(
      (r) =>
        (rowsOf === undefined || inboxKey(r, rowsOf) === inboxKey(top, rowsOf)) &&
        newestFirst(positionOf(top), positionOf(r)) <= 0,
    );
  }
}
