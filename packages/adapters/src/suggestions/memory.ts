import { isDeepStrictEqual } from 'node:util';
import {
  type DomainEvent,
  type ExistingSuggestions,
  isSameSender,
  type NewSuggestion,
  type NoteForSuggestion,
  type Suggestion,
  type SuggestionClosing,
  type SuggestionContent,
  type SuggestionRepository,
  type SuggestionSender,
} from '@knowledge/core';
import type { MemoryNoteRepository } from '../notes/memory.js';
import type { MemoryUserRepository, SuggestionRow } from '../users/memory.js';
import { changeOf } from './apply-memory.js';

/** 関係の案から、出した側が読んだ相手の版を除いたもの。本文の案はそのまま */
const withoutRevision = (content: SuggestionContent) =>
  content.kind !== 'relation'
    ? content
    : {
        ...content,
        relation: { ...content.relation, target: { ...content.relation.target, revision: null } },
      };

/** メモリーに持つ修正提案。テストや手元の試行で使う */
export class MemorySuggestionRepository implements SuggestionRepository {
  private readonly rows: SuggestionRow[];

  constructor(
    private readonly users: MemoryUserRepository,
    private readonly notes: Pick<MemoryNoteRepository, 'forSuggestion'>,
    /** 記録したイベントの列。MemoryEventOutbox と共有できる */
    private readonly events: DomainEvent[] = [],
  ) {
    this.rows = users.suggestions;
  }

  async create<R extends { kind: string }>(
    noteId: string,
    content: SuggestionContent,
    decide: (note: NoteForSuggestion | null, existing: ExistingSuggestions) => NewSuggestion | R,
  ): Promise<Suggestion | R> {
    const decided = decide(this.notes.forSuggestion(noteId), {
      same: this.findSame(noteId, content),
      open: this.findOpen(noteId),
    });
    if ('kind' in decided) return decided;
    return this.insert(noteId, { ...decided, content });
  }

  /** ノートにもうある、中身が同じ案。レビューの結果を預ける MemoryReviewRepository も使う */
  findSame(noteId: string, content: SuggestionContent): Suggestion[] {
    return this.from(noteId, null).filter((suggestion) =>
      isDeepStrictEqual(withoutRevision(suggestion.content), withoutRevision(content)),
    );
  }

  /** ノートの開いている案のすべて */
  findOpen(noteId: string): Suggestion[] {
    return this.from(noteId, null).filter(({ status }) => status === 'open');
  }

  /** 案を 1 件足し、イベントを記録する */
  insert(
    noteId: string,
    { content, ...suggestion }: NewSuggestion & Pick<Suggestion, 'content'>,
  ): Suggestion {
    const row: SuggestionRow = {
      ...suggestion,
      noteId,
      content: structuredClone(content),
      status: 'open',
      closedBy: null,
      closedAt: null,
      reply: null,
      appliedVersion: null,
    };
    this.rows.push(row);
    this.events.push(changeOf(row));
    return this.toSuggestion(row);
  }

  async close<R extends { kind: string }>(
    noteId: string,
    id: string,
    decide: (
      note: NoteForSuggestion | null,
      suggestion: Suggestion | null,
    ) => SuggestionClosing | R,
  ): Promise<Suggestion | R> {
    const row = this.byId(noteId, id);
    const decided = decide(this.notes.forSuggestion(noteId), row ? this.toSuggestion(row) : null);
    if ('kind' in decided) return decided;
    if (row === undefined) throw new Error(`ない修正提案 ${id} を閉じようとした`);
    if (row.status === 'open') {
      const { outcome, by, at, reply } = decided;
      Object.assign(row, {
        status: outcome,
        closedBy: by,
        closedAt: at,
        reply,
      } satisfies Partial<SuggestionRow>);
      this.events.push(changeOf(row));
    }
    return this.toSuggestion(row);
  }

  async find(noteId: string, id: string): Promise<Suggestion | null> {
    const row = this.byId(noteId, id);
    return row ? this.toSuggestion(row) : null;
  }

  async findStatuses(ids: string[]): Promise<Pick<Suggestion, 'id' | 'status'>[]> {
    return this.rows.filter(({ id }) => ids.includes(id)).map(({ id, status }) => ({ id, status }));
  }

  async countOpenTexts(noteId: string, sender: SuggestionSender | null): Promise<number> {
    return (await this.listOpen(noteId, sender)).filter(
      ({ content }) => content.kind !== 'relation',
    ).length;
  }

  async countOpenByPeerReview(noteId: string): Promise<Map<string, number>> {
    const counts = new Map<string, number>();
    for (const { origin } of this.findOpen(noteId)) {
      if (origin.kind !== 'peer') continue;
      counts.set(origin.reviewId, (counts.get(origin.reviewId) ?? 0) + 1);
    }
    return counts;
  }

  async listOpen(noteId: string, sender: SuggestionSender | null): Promise<Suggestion[]> {
    return this.from(noteId, sender)
      .filter(({ status }) => status === 'open')
      .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : 1));
  }

  async listClosed(
    noteId: string,
    sender: SuggestionSender | null,
    limit: number,
  ): Promise<Suggestion[]> {
    const time = ({ closedAt }: Suggestion) => closedAt?.getTime() ?? 0;
    return this.from(noteId, sender)
      .filter(({ status }) => status !== 'open')
      .sort((a, b) => time(b) - time(a) || (a.id < b.id ? 1 : -1))
      .slice(0, limit);
  }

  async removeAll(noteId: string): Promise<void> {
    const kept = this.rows.filter((row) => row.noteId !== noteId);
    this.rows.splice(0, this.rows.length, ...kept);
  }

  private byId(noteId: string, id: string): SuggestionRow | undefined {
    return this.rows.find(
      (row) => row.id === id.toLowerCase() && row.noteId === noteId.toLowerCase(),
    );
  }

  private from(noteId: string, sender: SuggestionSender | null): Suggestion[] {
    return this.rows
      .filter(
        (row) => row.noteId === noteId && (sender === null || isSameSender(row.sender, sender)),
      )
      .map((row) => this.toSuggestion(row));
  }

  private toSuggestion({ sender, ...row }: SuggestionRow): Suggestion {
    return structuredClone({ ...row, origin: this.originOf(sender) });
  }

  private originOf(sender: SuggestionRow['sender']): Suggestion['origin'] {
    if (sender.kind === 'review') return sender;
    if (sender.kind === 'reader') {
      const reader = this.users.owner(sender.userId);
      if (reader === null) throw new Error(`修正提案を送った人 ${sender.userId} がいない`);
      return { ...sender, displayName: reader.displayName, disabled: reader.disabled };
    }
    if (sender.kind === 'peer') {
      const { tokenId, ...rest } = sender;
      const review = this.users.peerReviews.find(({ id }) => id === sender.reviewId);
      const reviewer = review && this.users.owner(review.reviewerId);
      if (!reviewer) throw new Error(`修正提案を返した依頼 ${sender.reviewId} がない`);
      const { id: userId, displayName, disabled } = reviewer;
      return { ...rest, userId, displayName, disabled, byAgent: tokenId !== null };
    }
    const token = [...this.users.tokens.values()].find(({ id }) => id === sender.tokenId);
    if (token === undefined) throw new Error(`修正提案を出したトークン ${sender.tokenId} がない`);
    return { ...sender, userId: token.userId, tokenName: token.name };
  }
}
