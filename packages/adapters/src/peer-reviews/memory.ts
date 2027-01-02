import {
  canReadPeerReview,
  type DomainEvent,
  type LockedPeerReview,
  type NewPeerReviews,
  type NewSuggestion,
  type NoteForSuggestion,
  type PeerReview,
  type PeerReviewInNote,
  type PeerReviewRepository,
  type PeerReviewState,
  type ReceivedPeerReview,
  type ReviewManuscript,
  type Suggestion,
  type SuggestionContent,
  sameManuscript,
} from '@knowledge/core';
import type { MemoryNoteRepository } from '../notes/memory.js';
import type { MemorySuggestionRepository } from '../suggestions/memory.js';
import type { MemoryUserRepository } from '../users/memory.js';
import type { ManuscriptRow, PeerReviewRow } from './memory-row.js';

/** メモリーに持つ原稿の確認の依頼。テストや手元の試行で使う */
export class MemoryPeerReviewRepository implements PeerReviewRepository {
  private readonly rows: PeerReviewRow[];
  private readonly manuscripts: ManuscriptRow[];

  constructor(
    private readonly users: Pick<
      MemoryUserRepository,
      'owner' | 'peerReviews' | 'reviewManuscripts'
    >,
    private readonly notes: Pick<MemoryNoteRepository, 'forSuggestion' | 'events' | 'findDraft'>,
    private readonly suggestions: Pick<
      MemorySuggestionRepository,
      'findSame' | 'findOpen' | 'insert'
    >,
  ) {
    this.rows = users.peerReviews;
    this.manuscripts = users.reviewManuscripts;
  }

  async create<R extends { kind: string }>(
    noteId: string,
    decide: (note: NoteForSuggestion | null, active: PeerReview[]) => NewPeerReviews | R,
  ): Promise<{ added: PeerReview[] } | R> {
    const active = this.listed(({ review }) => review.noteId === noteId).filter(isActive);
    const decided = decide(
      this.notes.forSuggestion(noteId),
      active.map(({ review }) => review),
    );
    if ('kind' in decided) return decided;
    const { manuscript, ownerId, message, createdAt, reviewers } = decided;
    let used = this.manuscripts.find(
      (m) => m.noteId === noteId && m.version === manuscript.version,
    );
    if (used === undefined) {
      used = structuredClone({ ...manuscript, noteId });
      this.manuscripts.push(used);
    }
    const added = reviewers.map(
      ({ id, userId }): PeerReviewRow => ({
        ...{ id, manuscriptId: used.id, ownerId, reviewerId: userId, message, createdAt },
        state: { kind: 'requested' },
      }),
    );
    this.rows.push(...added);
    this.notes.events.push(...added.map(({ id }) => eventOf('requested', noteId, id)));
    return { added: added.map((row) => this.toReview(row)) };
  }

  async settle<R extends { kind: string }>(
    noteId: string,
    id: string,
    decide: (
      note: NoteForSuggestion | null,
      review: PeerReview | null,
    ) => { state: PeerReviewState } | R,
  ): Promise<PeerReview | R> {
    const found = this.byId(noteId, id);
    const decided = decide(this.notes.forSuggestion(noteId), found && this.toReview(found));
    if ('kind' in decided) return decided;
    if (found === null) throw new Error(`ない確認の依頼 ${id} の状態を変えようとした`);
    found.state = structuredClone(decided.state);
    if (found.state.kind === 'confirmed') {
      this.notes.events.push(eventOf('confirmed', noteId, found.id));
    }
    return this.toReview(found);
  }

  async suggest<R extends { kind: string }>(
    noteId: string,
    id: string,
    content: SuggestionContent,
    decide: (locked: LockedPeerReview) => NewSuggestion | R,
  ): Promise<Suggestion | R> {
    const found = this.byId(noteId, id);
    const decided = decide({
      note: this.notes.forSuggestion(noteId),
      review: found && this.toReview(found),
      same: this.suggestions.findSame(noteId, content),
      open: this.suggestions.findOpen(noteId),
    });
    return 'kind' in decided ? decided : this.suggestions.insert(noteId, { ...decided, content });
  }

  async find(id: string): Promise<PeerReviewInNote | null> {
    const [found] = this.listed(({ review }) => review.id === id.toLowerCase());
    return found ? { review: found.review, note: found.note } : null;
  }

  async findManuscript(id: string): Promise<ReviewManuscript | null> {
    const found = this.manuscripts.find((m) => m.id === id.toLowerCase());
    if (found === undefined) return null;
    const { attachmentIds: _, ...manuscript } = found;
    return structuredClone(manuscript);
  }

  async listForNote(
    noteId: string,
    ownerId: string,
    limit: number,
  ): Promise<{ review: PeerReview; changed: boolean }[]> {
    const draft = await this.notes.findDraft(noteId);
    if (draft === null) return [];
    const own = this.listed(
      ({ review }) => review.noteId === noteId && review.owner.id === ownerId,
    );
    return [...own.filter(isActive), ...own.filter((each) => !isActive(each))]
      .slice(0, limit)
      .map(({ review }) => ({
        review,
        changed: !sameManuscript(this.manuscriptOf(review), draft),
      }));
  }

  async listReceived(reviewerId: string, confirmedLimit: number): Promise<ReceivedPeerReview[]> {
    const readable = this.listed(({ note, review }) =>
      canReadPeerReview(note, review, { userId: reviewerId }),
    );
    const inState = (kind: PeerReviewState['kind']) =>
      readable.filter(({ review }) => review.state.kind === kind);
    return [...inState('requested'), ...inState('confirmed').slice(0, confirmedLimit)];
  }

  async listReceivedInNote(reviewerId: string, noteId: string): Promise<ReceivedPeerReview[]> {
    return this.listed(
      (each) =>
        isActive(each) && each.review.reviewer.id === reviewerId && each.review.noteId === noteId,
    );
  }

  async listSharing(attachmentId: string, reviewerId: string): Promise<PeerReviewInNote[]> {
    return this.listed(
      (each) =>
        isActive(each) &&
        each.review.reviewer.id === reviewerId &&
        this.manuscriptOf(each.review).attachmentIds.includes(attachmentId),
    ).map(({ review, note }) => ({ review, note }));
  }

  async usedAttachmentIds(attachmentIds: string[]): Promise<string[]> {
    return attachmentIds.filter((id) =>
      this.manuscripts.some((manuscript) => manuscript.attachmentIds.includes(id)),
    );
  }

  /** 行の列はノートのメモリー実装と共有するので、作り直さずに除く */
  async removeAll(noteId: string): Promise<void> {
    const kept = this.rows.filter((row) => this.manuscriptOf(row).noteId !== noteId);
    this.rows.splice(0, Infinity, ...kept);
    const keptManuscripts = this.manuscripts.filter((m) => m.noteId !== noteId);
    this.manuscripts.splice(0, Infinity, ...keptManuscripts);
  }

  /** 条件に合う依頼を、いまのノートと原稿の題を添えて、頼んだ日時の新しい順に */
  private listed(matches: (each: ReceivedPeerReview) => boolean): ReceivedPeerReview[] {
    const time = ({ review }: ReceivedPeerReview) => review.createdAt.getTime();
    return this.rows
      .flatMap((row) => {
        const review = this.toReview(row);
        const note = this.notes.forSuggestion(review.noteId);
        if (note === null) return [];
        const { ownerId, deletedAt } = note;
        return [{ review, note: { ownerId, deletedAt }, title: this.manuscriptOf(row).title }];
      })
      .filter(matches)
      .sort((a, b) => time(b) - time(a) || (a.review.id < b.review.id ? 1 : -1));
  }

  private byId(noteId: string, id: string): PeerReviewRow | null {
    const row = this.rows.find((r) => r.id === id.toLowerCase());
    return row && this.manuscriptOf(row).noteId === noteId.toLowerCase() ? row : null;
  }

  private manuscriptOf({ id, manuscriptId }: Pick<PeerReviewRow, 'id' | 'manuscriptId'>) {
    const manuscript = this.manuscripts.find((m) => m.id === manuscriptId);
    if (manuscript === undefined) throw new Error(`確認の依頼 ${id} の原稿がない`);
    return manuscript;
  }

  private toReview({ ownerId, reviewerId, ...row }: PeerReviewRow): PeerReview {
    const { noteId, version } = this.manuscriptOf(row);
    const [owner, reviewer] = [this.users.owner(ownerId), this.users.owner(reviewerId)];
    if (owner === null || reviewer === null) throw new Error(`確認の依頼 ${row.id} の人がいない`);
    return structuredClone({ ...row, noteId, version, owner, reviewer });
  }
}

const isActive = ({ review }: PeerReviewInNote) => review.state.kind !== 'canceled';

const eventOf = (
  kind: 'requested' | 'confirmed',
  noteId: string,
  reviewId: string,
): DomainEvent => ({ type: `peer_review.${kind}`, noteId, reviewId });
