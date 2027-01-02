import type {
  GrantedReview,
  LockedReview,
  NewReview,
  NoteForSuggestion,
  Review,
  ReviewFinish,
  ReviewRepository,
  ReviewState,
  SuggestionContent,
} from '@knowledge/core';
import { REVIEW_KEEP_EXPIRED_MS } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  desc,
  eq,
  getTableColumns,
  gt,
  inArray,
  lte,
  ne,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { isUuid } from '../ids/uuidv7.js';
import { lockNoteForSuggestion } from '../notes/postgres.js';
import { findOpen, findSame, insertSuggestion } from '../suggestions/postgres.js';
import { hashReviewSecret, newReviewSecret } from './secret.js';

const { noteReviews, users } = schema;

// 編集画面が数秒おきに読むので、大きくなる本文の写しは、原稿を渡すときだけ読む
const { body: _body, secretHash: _secretHash, ...columns } = getTableColumns(noteReviews);

type Row = Omit<typeof noteReviews.$inferSelect, 'body' | 'secretHash'>;

function stateOf({ id, state, endedAt: at, suggested, refused, failure }: Row): ReviewState {
  if (state === 'running') return { kind: state };
  if (at !== null) {
    if (state === 'canceled') return { kind: state, at };
    if (state === 'failed' && failure !== null) return { kind: state, at, failure };
    if (state === 'done' && suggested !== null && refused !== null) {
      return { kind: state, at, suggested, refused };
    }
  }
  throw new Error(`レビューの依頼 ${id} の ${state} の中身がない`);
}

function toReview(row: Row): Review {
  const { id, noteId, requesterId, agent, focus, instruction, baseVersion } = row;
  const { scopeStart: start, scopeEnd: end, createdAt, expiresAt } = row;
  return {
    ...{ id, noteId, requesterId, agent, focus, instruction, baseVersion, createdAt, expiresAt },
    scope: start === null || end === null ? null : { start, end },
    state: stateOf(row),
  };
}

/** 状態ごとの列。running でなくなる更新は、どれもこれを通し、本文の写しを消す */
function ended(state: Exclude<ReviewState, { kind: 'running' }>) {
  const { kind, at, ...outcome } = state;
  return { state: kind, endedAt: at, ...outcome, body: null };
}

/**
 * 編集画面から頼んだレビューの保存。レビューのモジュールが持つテーブル（note_reviews）を読み書きし、ノートをロックして、頼んだ人を読む。
 * 案は、修正提案のモジュールの関数に同じトランザクションを渡して足す。ロックはどれもノート、依頼、案の順に取る
 */
export class PostgresReviewRepository implements ReviewRepository {
  constructor(private readonly db: Db) {}

  async start<R extends { kind: string }>(
    noteId: string,
    decide: (note: NoteForSuggestion | null) => NewReview | R,
  ): Promise<{ review: Review; secret: string } | R> {
    return this.db.transaction(async (tx) => {
      const decided = decide(isUuid(noteId) ? await lockNoteForSuggestion(tx, noteId) : null);
      if ('kind' in decided) return decided;
      const { scope, ...review } = decided;
      await tx
        .update(noteReviews)
        .set(ended({ kind: 'canceled', at: review.createdAt }))
        .where(and(ofRequester(noteId, review.requesterId), eq(noteReviews.state, 'running')));
      const secret = newReviewSecret();
      const [row] = await tx
        .insert(noteReviews)
        .values({
          ...review,
          noteId,
          scopeStart: scope?.start,
          scopeEnd: scope?.end,
          secretHash: hashReviewSecret(secret),
        })
        .returning(columns);
      if (row === undefined) throw new Error('レビューの依頼を足せない');
      return { review: toReview(row), secret };
    });
  }

  async findLatest(noteId: string, requesterId: string): Promise<Review | null> {
    if (!isUuid(noteId)) return null;
    const [row] = await this.db
      .select(columns)
      .from(noteReviews)
      .where(ofRequester(noteId, requesterId))
      .orderBy(desc(noteReviews.createdAt), desc(noteReviews.id))
      .limit(1);
    return row ? toReview(row) : null;
  }

  async cancel(noteId: string, requesterId: string, id: string, at: Date): Promise<Review | null> {
    if (!isUuid(noteId) || !isUuid(id)) return null;
    const own = and(ofRequester(noteId, requesterId), eq(noteReviews.id, id));
    // 行の状態を書くのと同時に確かめるので、結果が届くのと重なっても、先に決まったほうだけが残る
    const [canceled] = await this.db
      .update(noteReviews)
      .set(ended({ kind: 'canceled', at }))
      .where(and(own, eq(noteReviews.state, 'running'), gt(noteReviews.expiresAt, at)))
      .returning(columns);
    const [row] = canceled
      ? [canceled]
      : await this.db.select(columns).from(noteReviews).where(own);
    return row ? toReview(row) : null;
  }

  async findBySecret(secret: string): Promise<GrantedReview | null> {
    const [found] = await this.db
      .select({ row: noteReviews, status: users.status })
      .from(noteReviews)
      .innerJoin(users, eq(users.id, noteReviews.requesterId))
      .where(eq(noteReviews.secretHash, hashReviewSecret(secret)));
    if (found === undefined) return null;
    const { row, status } = found;
    return {
      review: toReview(row),
      body: row.body,
      requesterDisabled: status === 'disabled',
    };
  }

  async finish<R extends { kind: string }>(
    { id, noteId }: Pick<Review, 'id' | 'noteId'>,
    contents: readonly SuggestionContent[],
    decide: (locked: LockedReview) => ReviewFinish | R,
  ): Promise<Review | R> {
    return this.db.transaction(async (tx) => {
      const note = await lockNoteForSuggestion(tx, noteId);
      const [row] = await tx
        .select(columns)
        .from(noteReviews)
        // 待つ間にノートを引き継いで依頼を移したら、引き継いだ人のノートには足さない
        .where(and(eq(noteReviews.id, id), eq(noteReviews.noteId, noteId)))
        .for('update');
      const same = [];
      for (const content of contents) same.push(await findSame(tx, noteId, content));
      const decided = decide({
        note,
        review: row ? toReview(row) : null,
        same,
        open: await findOpen(tx, noteId),
      });
      if ('kind' in decided) return decided;
      const [finished] = await tx
        .update(noteReviews)
        .set(ended(decided.state))
        .where(and(eq(noteReviews.id, id), eq(noteReviews.state, 'running')))
        .returning(columns);
      if (finished === undefined) throw new Error(`終わった依頼 ${id} を終えようとした`);
      for (const suggestion of decided.suggestions) await insertSuggestion(tx, noteId, suggestion);
      return toReview(finished);
    });
  }

  async deleteExpired(now: Date): Promise<number> {
    const isExpired = lte(noteReviews.expiresAt, new Date(now.getTime() - REVIEW_KEEP_EXPIRED_MS));
    const expired = this.db
      .select({ noteId: noteReviews.noteId, requesterId: noteReviews.requesterId })
      .from(noteReviews)
      .where(and(eq(noteReviews.state, 'running'), isExpired));
    const deleted = await this.db
      .delete(noteReviews)
      .where(
        and(
          inArray(sql`(${noteReviews.noteId}, ${noteReviews.requesterId})`, expired),
          // 調べたあとに頼み直された依頼は残す
          or(ne(noteReviews.state, 'running'), isExpired),
        ),
      )
      .returning({ state: noteReviews.state });
    return deleted.filter(({ state }) => state === 'running').length;
  }

  async removeAll(noteId: string): Promise<void> {
    if (!isUuid(noteId)) return;
    await this.db.delete(noteReviews).where(eq(noteReviews.noteId, noteId));
  }
}

const ofRequester = (noteId: string, requesterId: string): SQL | undefined =>
  and(eq(noteReviews.noteId, noteId), eq(noteReviews.requesterId, requesterId));
