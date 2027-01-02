import type {
  LockedPeerReview,
  NewPeerReviews,
  NewSuggestion,
  NoteForSuggestion,
  PeerReview,
  PeerReviewAccess,
  PeerReviewInNote,
  PeerReviewRepository,
  PeerReviewState,
  ReceivedPeerReview,
  ReviewManuscript,
  Suggestion,
  SuggestionContent,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  aliasedTable,
  and,
  desc,
  eq,
  getTableColumns,
  inArray,
  isNotNull,
  isNull,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { isUuid } from '../ids/uuidv7.js';
import { lockNoteForSuggestion } from '../notes/postgres.js';
import { outboxRow } from '../outbox/postgres.js';
import { findOpen, findSame, insertSuggestion, readSuggestion } from '../suggestions/postgres.js';
import { ownerColumnsOf, toOwner } from '../users/owner.js';

const { notes, outboxEvents, peerReviewAttachments, peerReviewManuscripts, peerReviews, users } =
  schema;
const owners = aliasedTable(users, 'owners');
const reviewers = aliasedTable(users, 'reviewers');

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 依頼を、原稿と人とノートを添えて読む。大きくなる本文と HTML は読まない */
const select = (db: Db | Tx, where: SQL | undefined) =>
  db
    .select({
      row: getTableColumns(peerReviews),
      manuscript: {
        noteId: peerReviewManuscripts.noteId,
        version: peerReviewManuscripts.version,
        title: peerReviewManuscripts.title,
      },
      owner: ownerColumnsOf(owners),
      reviewer: ownerColumnsOf(reviewers),
      note: { ownerId: notes.ownerId, deletedAt: notes.deletedAt },
    })
    .from(peerReviews)
    .innerJoin(peerReviewManuscripts, eq(peerReviewManuscripts.id, peerReviews.manuscriptId))
    .innerJoin(owners, eq(owners.id, peerReviews.ownerId))
    .innerJoin(reviewers, eq(reviewers.id, peerReviews.reviewerId))
    .innerJoin(notes, eq(notes.id, peerReviewManuscripts.noteId))
    .where(where);

type Row = Awaited<ReturnType<typeof select>>[number];

function stateOf({
  confirmedAt,
  canceledAt,
}: Pick<Row['row'], 'confirmedAt' | 'canceledAt'>): PeerReviewState {
  if (canceledAt !== null) return { kind: 'canceled', at: canceledAt, confirmedAt };
  return confirmedAt === null ? { kind: 'requested' } : { kind: 'confirmed', at: confirmedAt };
}

/** 状態を表す 2 つの列 */
const stateColumns = (state: PeerReviewState) => ({
  confirmedAt:
    state.kind === 'confirmed' ? state.at : state.kind === 'canceled' ? state.confirmedAt : null,
  canceledAt: state.kind === 'canceled' ? state.at : null,
});

function toReview({ row, manuscript: { noteId, version }, owner, reviewer }: Row): PeerReview {
  const { id, manuscriptId, message, createdAt } = row;
  return {
    id,
    noteId,
    manuscriptId,
    version,
    owner: toOwner(owner),
    reviewer: toOwner(reviewer),
    message,
    createdAt,
    state: stateOf(row),
  };
}

const toInNote = (row: Row): PeerReviewInNote => ({ review: toReview(row), note: row.note });
const toReceived = (row: Row): ReceivedPeerReview => ({
  ...toInNote(row),
  title: row.manuscript.title,
});

/**
 * 原稿の確認の依頼の保存。依頼のモジュールが持つテーブル（peer_review_manuscripts・peer_review_attachments・peer_reviews）を読み書きし、
 * ノートをロックして、人を読む。案は、修正提案のモジュールの関数に同じトランザクションを渡して足す。ロックはどれもノート、依頼、案の順に取る
 */
export class PostgresPeerReviewRepository implements PeerReviewRepository {
  constructor(private readonly db: Db) {}

  async create<R extends { kind: string }>(
    noteId: string,
    decide: (note: NoteForSuggestion | null, active: PeerReview[]) => NewPeerReviews | R,
  ): Promise<{ added: PeerReview[] } | R> {
    return this.db.transaction(async (tx) => {
      const note = isUuid(noteId) ? await lockNoteForSuggestion(tx, noteId) : null;
      const active = note ? await select(tx, and(inNote(noteId), isActive)).orderBy(...newest) : [];
      const decided = decide(note, active.map(toReview));
      if ('kind' in decided) return decided;
      const { manuscript, ownerId, message, createdAt, reviewers: asked } = decided;
      const manuscriptId = await findOrInsertManuscript(tx, noteId, manuscript);
      const ids = asked.map(({ id }) => id);
      await tx.insert(peerReviews).values(
        asked.map(({ id, userId: reviewerId }) => ({
          id,
          manuscriptId,
          ownerId,
          reviewerId,
          message,
          createdAt,
        })),
      );
      await tx
        .insert(outboxEvents)
        .values(
          ids.map((reviewId) => outboxRow({ type: 'peer_review.requested', noteId, reviewId })),
        );
      return { added: (await select(tx, inArray(peerReviews.id, ids))).map(toReview) };
    });
  }

  async settle<R extends { kind: string }>(
    noteId: string,
    id: string,
    decide: (
      note: NoteForSuggestion | null,
      review: PeerReview | null,
    ) => { state: PeerReviewState } | R,
  ): Promise<PeerReview | R> {
    return this.db.transaction(async (tx) => {
      const { note, review } = await lock(tx, noteId, id);
      const decided = decide(note, review);
      if ('kind' in decided) return decided;
      if (review === null) throw new Error(`ない確認の依頼 ${id} の状態を変えようとした`);
      const { state } = decided;
      await tx.update(peerReviews).set(stateColumns(state)).where(eq(peerReviews.id, review.id));
      if (state.kind === 'confirmed') {
        const event = { type: 'peer_review.confirmed', noteId, reviewId: review.id } as const;
        await tx.insert(outboxEvents).values(outboxRow(event));
      }
      return { ...review, state };
    });
  }

  async suggest<R extends { kind: string }>(
    noteId: string,
    id: string,
    content: SuggestionContent,
    decide: (locked: LockedPeerReview) => NewSuggestion | R,
  ): Promise<Suggestion | R> {
    return this.db.transaction(async (tx) => {
      const { note, review } = await lock(tx, noteId, id);
      const decided = decide({
        note,
        review,
        same: note ? await findSame(tx, noteId, content) : [],
        open: note ? await findOpen(tx, noteId) : [],
      });
      if ('kind' in decided) return decided;
      await insertSuggestion(tx, noteId, { ...decided, content });
      return readSuggestion(tx, noteId, decided.id);
    });
  }

  async find(id: string): Promise<PeerReviewInNote | null> {
    if (!isUuid(id)) return null;
    const [row] = await select(this.db, eq(peerReviews.id, id));
    return row ? toInNote(row) : null;
  }

  async findManuscript(id: string): Promise<ReviewManuscript | null> {
    if (!isUuid(id)) return null;
    const [row] = await this.db
      .select()
      .from(peerReviewManuscripts)
      .where(eq(peerReviewManuscripts.id, id));
    return row ?? null;
  }

  async listForNote(
    noteId: string,
    ownerId: string,
    limit: number,
  ): Promise<{ review: PeerReview; changed: boolean }[]> {
    if (!isUuid(noteId)) return [];
    const rows = await select(this.db, and(inNote(noteId), eq(peerReviews.ownerId, ownerId)))
      .orderBy(sql`${peerReviews.canceledAt} is not null`, ...newest)
      .limit(limit);
    if (rows.length === 0) return [];
    // 原稿と下書きの本文は、比べるだけで読み出さない
    const changed = await this.db
      .select({ id: peerReviewManuscripts.id })
      .from(peerReviewManuscripts)
      .innerJoin(notes, eq(notes.id, peerReviewManuscripts.noteId))
      .where(
        and(
          inArray(
            peerReviewManuscripts.id,
            rows.map(({ row }) => row.manuscriptId),
          ),
          or(
            ne(peerReviewManuscripts.title, notes.title),
            ne(peerReviewManuscripts.body, notes.body),
          ),
        ),
      );
    return rows.map(toReview).map((review) => ({
      review,
      changed: changed.some(({ id }) => id === review.manuscriptId),
    }));
  }

  async listReceived(reviewerId: string, confirmedLimit: number): Promise<ReceivedPeerReview[]> {
    // 中核の canReadPeerReview と同じ条件
    const readable = and(
      receivedBy(reviewerId),
      isNull(notes.deletedAt),
      eq(notes.ownerId, peerReviews.ownerId),
    );
    const confirmed = this.db
      .select({ id: peerReviews.id })
      .from(peerReviews)
      .innerJoin(peerReviewManuscripts, eq(peerReviewManuscripts.id, peerReviews.manuscriptId))
      .innerJoin(notes, eq(notes.id, peerReviewManuscripts.noteId))
      .where(and(readable, isNotNull(peerReviews.confirmedAt)))
      .orderBy(...newest)
      .limit(confirmedLimit);
    // 2 回に分けて読むと、間に確認済みになった依頼が、両方に出るかどちらにも出ない
    const rows = await select(
      this.db,
      and(readable, or(isNull(peerReviews.confirmedAt), inArray(peerReviews.id, confirmed))),
    ).orderBy(sql`${peerReviews.confirmedAt} is not null`, ...newest);
    return rows.map(toReceived);
  }

  async listReceivedInNote(reviewerId: string, noteId: string): Promise<ReceivedPeerReview[]> {
    if (!isUuid(noteId)) return [];
    const rows = await select(this.db, and(receivedBy(reviewerId), inNote(noteId))).orderBy(
      ...newest,
    );
    return rows.map(toReceived);
  }

  async listSharing(
    attachmentId: string,
    reviewerId: string,
  ): Promise<PeerReviewInNote<PeerReviewAccess>[]> {
    if (!isUuid(attachmentId)) return [];
    // ファイルを読むたびに引くので、見せてよいかを決めるものだけを読む
    const rows = await this.db
      .select({
        id: peerReviews.id,
        ownerId: peerReviews.ownerId,
        confirmedAt: peerReviews.confirmedAt,
        canceledAt: peerReviews.canceledAt,
        note: { ownerId: notes.ownerId, deletedAt: notes.deletedAt },
      })
      .from(peerReviewAttachments)
      .innerJoin(peerReviews, eq(peerReviews.manuscriptId, peerReviewAttachments.manuscriptId))
      .innerJoin(peerReviewManuscripts, eq(peerReviewManuscripts.id, peerReviews.manuscriptId))
      .innerJoin(notes, eq(notes.id, peerReviewManuscripts.noteId))
      .where(and(eq(peerReviewAttachments.attachmentId, attachmentId), receivedBy(reviewerId)));
    return rows.map(({ id, ownerId, note, ...state }) => ({
      review: { id, owner: { id: ownerId }, reviewer: { id: reviewerId }, state: stateOf(state) },
      note,
    }));
  }

  async usedAttachmentIds(attachmentIds: string[]): Promise<string[]> {
    const ids = attachmentIds.filter(isUuid);
    const rows = await this.db
      .selectDistinct({ id: peerReviewAttachments.attachmentId })
      .from(peerReviewAttachments)
      .where(sql`${peerReviewAttachments.attachmentId} = any(${sql.param(ids)}::uuid[])`);
    return rows.map(({ id }) => id);
  }

  async removeAll(noteId: string): Promise<void> {
    if (!isUuid(noteId)) return;
    // 依頼とファイルの行は、外部キーで一緒に消える
    await this.db.delete(peerReviewManuscripts).where(eq(peerReviewManuscripts.noteId, noteId));
  }
}

const inNote = (noteId: string) => eq(peerReviewManuscripts.noteId, noteId);
const isActive = isNull(peerReviews.canceledAt);
const receivedBy = (userId: string) => and(eq(peerReviews.reviewerId, userId), isActive);
const newest = [desc(peerReviews.createdAt), desc(peerReviews.id)];

/** ノートと依頼の行を、この順にロックして読む。待つ間に取り消されたか引き継がれていれば、そのあとの状態を返す */
async function lock(
  tx: Tx,
  noteId: string,
  id: string,
): Promise<{ note: NoteForSuggestion | null; review: PeerReview | null }> {
  const note = isUuid(noteId) ? await lockNoteForSuggestion(tx, noteId) : null;
  if (note === null || !isUuid(id)) return { note, review: null };
  const [row] = await select(tx, and(eq(peerReviews.id, id), inNote(noteId))).for('update', {
    of: peerReviews,
  });
  return { note, review: row ? toReview(row) : null };
}

/** この版の原稿の ID。まだなければ、見せるファイルと一緒に足す。ノートの行をロックしてから呼ぶ */
async function findOrInsertManuscript(
  tx: Tx,
  noteId: string,
  { attachmentIds, ...manuscript }: NewPeerReviews['manuscript'],
): Promise<string> {
  const [found] = await tx
    .select({ id: peerReviewManuscripts.id })
    .from(peerReviewManuscripts)
    .where(and(inNote(noteId), eq(peerReviewManuscripts.version, manuscript.version)));
  if (found !== undefined) return found.id;
  await tx.insert(peerReviewManuscripts).values({ ...manuscript, noteId });
  if (attachmentIds.length > 0) {
    await tx
      .insert(peerReviewAttachments)
      .values(attachmentIds.map((attachmentId) => ({ manuscriptId: manuscript.id, attachmentId })));
  }
  return manuscript.id;
}
