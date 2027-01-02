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
import type { MemoryNoteRepository } from '../notes/memory.js';
import type { MemorySuggestionRepository } from '../suggestions/memory.js';
import type { MemoryUserRepository } from '../users/memory.js';
import type { ReviewRow } from './memory-row.js';
import { newReviewSecret } from './secret.js';

/** メモリーに持つレビューの依頼。テストや手元の試行で使う */
export class MemoryReviewRepository implements ReviewRepository {
  private readonly rows: ReviewRow[];

  constructor(
    private readonly users: Pick<MemoryUserRepository, 'owner' | 'reviews'>,
    private readonly notes: Pick<MemoryNoteRepository, 'forSuggestion'>,
    private readonly suggestions: Pick<
      MemorySuggestionRepository,
      'findSame' | 'findOpen' | 'insert'
    >,
  ) {
    this.rows = users.reviews;
  }

  async start<R extends { kind: string }>(
    noteId: string,
    decide: (note: NoteForSuggestion | null) => NewReview | R,
  ): Promise<{ review: Review; secret: string } | R> {
    const decided = decide(this.notes.forSuggestion(noteId));
    if ('kind' in decided) return decided;
    const { body, ...review } = decided;
    for (const row of this.ofRequester(noteId, review.requesterId)) {
      if (row.review.state.kind === 'running') {
        end(row, { kind: 'canceled', at: review.createdAt });
      }
    }
    const row: ReviewRow = {
      review: structuredClone({ ...review, noteId, state: { kind: 'running' } }),
      body,
      secret: newReviewSecret(),
    };
    this.rows.push(row);
    return { review: structuredClone(row.review), secret: row.secret };
  }

  async findLatest(noteId: string, requesterId: string): Promise<Review | null> {
    const time = ({ review }: ReviewRow) => review.createdAt.getTime();
    const [latest] = this.ofRequester(noteId, requesterId).toSorted(
      (a, b) => time(b) - time(a) || (a.review.id < b.review.id ? 1 : -1),
    );
    return latest ? structuredClone(latest.review) : null;
  }

  async cancel(noteId: string, requesterId: string, id: string, at: Date): Promise<Review | null> {
    const row = this.ofRequester(noteId, requesterId).find(
      ({ review }) => review.id === id.toLowerCase(),
    );
    if (row === undefined) return null;
    const { state, expiresAt } = row.review;
    if (state.kind === 'running' && at < expiresAt) end(row, { kind: 'canceled', at });
    return structuredClone(row.review);
  }

  async findBySecret(secret: string): Promise<GrantedReview | null> {
    const row = this.rows.find((r) => r.secret === secret);
    if (row === undefined) return null;
    const requester = this.users.owner(row.review.requesterId);
    if (requester === null)
      throw new Error(`レビューを頼んだ人 ${row.review.requesterId} がいない`);
    return structuredClone({
      review: row.review,
      body: row.body,
      requesterDisabled: requester.disabled,
    });
  }

  async finish<R extends { kind: string }>(
    { id, noteId }: Pick<Review, 'id' | 'noteId'>,
    contents: readonly SuggestionContent[],
    decide: (locked: LockedReview) => ReviewFinish | R,
  ): Promise<Review | R> {
    const row = this.rows.find(({ review }) => review.id === id && review.noteId === noteId);
    const decided = decide({
      note: this.notes.forSuggestion(noteId),
      review: row ? structuredClone(row.review) : null,
      same: contents.map((content) => this.suggestions.findSame(noteId, content)),
      open: this.suggestions.findOpen(noteId),
    });
    if ('kind' in decided) return decided;
    if (row?.review.state.kind !== 'running') {
      throw new Error(`終わった依頼 ${id} を終えようとした`);
    }
    for (const suggestion of decided.suggestions) this.suggestions.insert(noteId, suggestion);
    end(row, decided.state);
    return structuredClone(row.review);
  }

  async deleteExpired(now: Date): Promise<number> {
    const before = now.getTime() - REVIEW_KEEP_EXPIRED_MS;
    const expired = this.rows.filter(
      ({ review: { state, expiresAt } }) =>
        state.kind === 'running' && before >= expiresAt.getTime(),
    );
    for (const { review } of expired) {
      const asked = this.ofRequester(review.noteId, review.requesterId);
      this.remove((row) => asked.includes(row));
    }
    return expired.length;
  }

  async removeAll(noteId: string): Promise<void> {
    this.remove(({ review }) => review.noteId === noteId);
  }

  /** 行の列はノートのメモリー実装と共有するので、作り直さずに除く */
  private remove(matches: (row: ReviewRow) => boolean) {
    this.rows.splice(0, Infinity, ...this.rows.filter((row) => !matches(row)));
  }

  private ofRequester(noteId: string, requesterId: string): ReviewRow[] {
    return this.rows.filter(
      ({ review }) => review.noteId === noteId.toLowerCase() && review.requesterId === requesterId,
    );
  }
}

/** 依頼を終え、本文の写しを消す */
function end(row: ReviewRow, state: Exclude<ReviewState, { kind: 'running' }>) {
  row.review = { ...row.review, state };
  row.body = null;
}
