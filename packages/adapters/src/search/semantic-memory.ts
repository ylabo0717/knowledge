import {
  type AttachmentSemanticChunk,
  chunkChecker,
  type EmbeddingGeneration,
  type EmbeddingReservation,
  type FailedEmbedding,
  hasIdentifiers,
  type InitialBuild,
  meetsTimes,
  type PendingAttachment,
  type SemanticChunk,
  type SemanticDocument,
  type SemanticHit,
  type SemanticIndex,
  type SemanticIndexStatus,
  type SemanticQuery,
  timesInFilename,
  timesInLabel,
  timesInText,
  writesFact,
} from '@knowledge/core';
import type { MemorySearchIndex } from './memory.js';

/** 節の、全文検索の索引とつなぐための版つきの中身 */
interface StoredChunks {
  revision: number;
  chunks: SemanticChunk[];
}

/** 世代の記録 */
interface GenerationRecord {
  builtAt: Date | null;
}

/** 添付ファイルの、1 つの世代の埋め込みの記録。chunks が null なら、まだ作り終えていない */
interface StoredAttachment {
  chunks: AttachmentSemanticChunk[] | null;
  attempts: number;
  nextAttemptAt: Date | null;
  inProgress: boolean;
}

/** 予約。failure は最後の失敗で、nextAttemptAt が null なら隔離している */
interface StoredReservation {
  ticket: number;
  initial: boolean;
  reservedAt: Date;
  failure: Omit<FailedEmbedding, 'noteId'> | null;
  inProgress: boolean;
}

const isQuarantined = ({ failure }: StoredReservation) =>
  failure !== null && failure.nextAttemptAt === null;

/** コサイン類似度。どちらも L2 正規化したベクトルなので、内積 */
const similarityOf = (a: readonly number[], b: readonly number[]) =>
  a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0);

/**
 * メモリーに持つ意味検索の索引。テストや手元の試行で使う。PostgreSQL の実装と同じく、全文検索の索引（documents）の版と絞り込みの列で
 * 節を絞り、索引に入れた版と違う版の節は使わない
 */
export class MemorySemanticIndex implements SemanticIndex {
  /** ノートの ID → 世代 → 節 */
  private readonly chunks = new Map<string, Map<string, StoredChunks>>();
  /** 世代 → 添付ファイルの ID → 記録 */
  private readonly attachments = new Map<string, Map<string, StoredAttachment>>();
  private readonly generations = new Map<string, GenerationRecord>();
  private readonly reservations = new Map<string, StoredReservation>();
  private ticket = 0;

  constructor(private readonly documents: MemorySearchIndex) {}

  async reserve(noteId: string, at: Date): Promise<void> {
    const { initial = false, reservedAt = at } = this.reservations.get(noteId) ?? {};
    this.reservations.set(noteId, {
      ticket: ++this.ticket,
      initial,
      reservedAt,
      failure: null,
      inProgress: false,
    });
  }

  async pending(limit: number, now: Date): Promise<EmbeddingReservation[]> {
    return this.inOrder()
      .filter(([, r]) => !isQuarantined(r) && (r.failure?.nextAttemptAt ?? now) <= now)
      .slice(0, limit)
      .map(([noteId, { ticket, failure, inProgress }]) => ({
        noteId,
        ticket,
        attempts: failure?.attempts ?? 0,
        interrupted: inProgress,
      }));
  }

  async release(reservation: EmbeddingReservation): Promise<void> {
    if (this.unchanged(reservation)) this.reservations.delete(reservation.noteId);
  }

  async begin(reservation: EmbeddingReservation): Promise<void> {
    const stored = this.unchanged(reservation);
    if (stored) stored.inProgress = true;
  }

  async postpone(reservation: EmbeddingReservation): Promise<void> {
    const stored = this.unchanged(reservation);
    if (!stored) return;
    stored.ticket = ++this.ticket;
    stored.inProgress = false;
  }

  async fail(
    reservation: EmbeddingReservation,
    failure: Omit<FailedEmbedding, 'noteId'>,
  ): Promise<boolean> {
    const stored = this.unchanged(reservation);
    if (!stored) return false;
    stored.failure = failure;
    stored.inProgress = false;
    return true;
  }

  async retry(noteId: string): Promise<void> {
    const stored = this.reservations.get(noteId);
    if (stored && isQuarantined(stored)) stored.failure = null;
  }

  async replace({ noteId, revision, generation, chunks }: SemanticDocument): Promise<void> {
    const byGeneration = this.chunks.get(noteId) ?? new Map<string, StoredChunks>();
    if (chunks.length === 0) byGeneration.delete(generation);
    else {
      byGeneration.set(generation, {
        revision,
        chunks: chunks.map((chunk) => ({ ...chunk, embedding: [...chunk.embedding] })),
      });
    }
    this.chunks.set(noteId, byGeneration);
  }

  async remove(noteId: string): Promise<void> {
    this.chunks.delete(noteId);
  }

  async pendingAttachment(generation: string, now: Date): Promise<PendingAttachment | null> {
    const records = this.attachments.get(generation);
    const pending = this.documents
      .listedAttachments()
      .filter(({ attachmentId }) => {
        const record = records?.get(attachmentId);
        return !record || (record.chunks === null && (record.nextAttemptAt ?? now) <= now);
      })
      .toSorted((a, b) => (a.attachmentId < b.attachmentId ? 1 : -1))[0];
    if (pending === undefined) return null;
    const { attempts = 0, inProgress = false } = records?.get(pending.attachmentId) ?? {};
    return { ...pending, attempts, interrupted: inProgress };
  }

  async replaceAttachment(
    attachmentId: string,
    generation: string,
    chunks: AttachmentSemanticChunk[],
  ): Promise<void> {
    this.record(attachmentId, generation, {
      chunks,
      attempts: 0,
      nextAttemptAt: null,
      inProgress: false,
    });
  }

  async failAttachment(
    attachmentId: string,
    generation: string,
    { attempts, nextAttemptAt }: { attempts: number; nextAttemptAt: Date },
  ): Promise<void> {
    this.record(attachmentId, generation, {
      chunks: null,
      attempts,
      nextAttemptAt,
      inProgress: false,
    });
  }

  async beginAttachment(attachmentId: string, generation: string): Promise<void> {
    this.record(attachmentId, generation, { inProgress: true });
  }

  async postponeAttachment(attachmentId: string, generation: string): Promise<void> {
    this.record(attachmentId, generation, { inProgress: false });
  }

  /** 添付ファイルが索引にないか、世代の記録がなければ書かない */
  private record(attachmentId: string, generation: string, change: Partial<StoredAttachment>) {
    if (!this.documents.attachment(attachmentId) || !this.generations.has(generation)) return;
    const records = this.attachments.get(generation) ?? new Map<string, StoredAttachment>();
    const untried = { chunks: null, attempts: 0, nextAttemptAt: null, inProgress: false };
    records.set(attachmentId, { ...untried, ...records.get(attachmentId), ...change });
    this.attachments.set(generation, records);
  }

  async beginGeneration(
    generation: EmbeddingGeneration,
    at: Date,
  ): Promise<{ builtAt: Date | null }> {
    const others = [...this.generations.keys()].filter((id) => id !== generation.id);
    // 作り終えていないほかの世代は、もう作らない（設定のモデルを変えた）ので、記録と節を消す
    for (const id of others) {
      if (this.generations.get(id)?.builtAt === null) this.dropGeneration(id);
    }
    const current = this.generations.get(generation.id);
    // 記録があって、作っている途中か、作り終えてからほかの世代を作り始めていなければ、そのまま続ける
    if (current !== undefined && (current.builtAt === null || others.length === 0)) {
      return { builtAt: current.builtAt };
    }
    // 初めての世代か、作り終えたあとにほかの世代を作り始めていた（その間はこの世代の節を書き換えていない）ので、作り直す
    this.generations.set(generation.id, { builtAt: null });
    for (const stored of this.reservations.values()) stored.initial = false;
    for (const noteId of this.documents.noteIds()) {
      const { ticket = ++this.ticket, reservedAt = at } = this.reservations.get(noteId) ?? {};
      this.reservations.set(noteId, {
        ticket,
        initial: true,
        reservedAt,
        failure: null,
        inProgress: false,
      });
    }
    return { builtAt: null };
  }

  async initialBuild(): Promise<InitialBuild> {
    const targets = [...this.reservations.values()].filter((r) => r.initial);
    const quarantined = targets.filter(isQuarantined).length;
    return {
      remaining: targets.length - quarantined,
      quarantined,
      indexed: [...this.documents.noteIds()].length,
    };
  }

  async finishGeneration(generation: string, at: Date): Promise<void> {
    const record = this.generations.get(generation);
    if (record !== undefined && record.builtAt === null) record.builtAt = at;
    for (const id of [...this.generations.keys()]) {
      if (id !== generation) this.dropGeneration(id);
    }
  }

  async generationBuiltAt(generation: string): Promise<Date | null> {
    return this.generations.get(generation)?.builtAt ?? null;
  }

  async status(generation: string, limit: number): Promise<SemanticIndexStatus> {
    const record = this.generations.get(generation);
    const all = this.inOrder();
    const waiting = all.filter(([, r]) => !isQuarantined(r));
    const quarantined = all.filter(([, r]) => isQuarantined(r));
    return {
      generation: record ? { builtAt: record.builtAt } : null,
      pending: waiting.length,
      quarantined: quarantined.length,
      oldestPendingAt: waiting
        .map(([, r]) => r.reservedAt)
        .reduce<Date | null>((min, at) => (min === null || at < min ? at : min), null),
      failed: [...quarantined, ...waiting]
        .flatMap(([noteId, { failure }]) => (failure === null ? [] : [{ noteId, ...failure }]))
        .slice(0, limit),
    };
  }

  async search(q: SemanticQuery): Promise<SemanticHit[]> {
    const hits: SemanticHit[] = q.withAttachments === true ? this.attachmentHits(q) : [];
    for (const [noteId, byGeneration] of this.chunks) {
      const stored = byGeneration.get(q.generation);
      const document = this.documents.document(noteId);
      if (
        stored === undefined ||
        document === undefined ||
        document.revision !== stored.revision ||
        !this.documents.matchesFilter(document, q) ||
        // PostgreSQL の実装と同じく、どの識別子も題か本文に識別子全体で含むノートだけを見る
        !hasIdentifiers(`${document.title}\n${document.body}`, q.identifiers ?? [])
      ) {
        continue;
      }
      const near = stored.chunks
        .map((chunk) => ({ chunk, similarity: similarityOf(chunk.embedding, q.vector) }))
        .filter(({ similarity }) => similarity >= q.minSimilarity);
      if (near.length === 0) continue;
      const meets = chunkChecker(document, q);
      // ノートごとに一番近い節（同じ近さなら番号の小さい節）。類似度の下限と識別子・日付・求めている事実は、節を選ぶ前に確かめる
      const best = near
        .filter(({ chunk }) => meets(chunk))
        .toSorted((a, b) => b.similarity - a.similarity || a.chunk.index - b.chunk.index)[0];
      if (best === undefined) continue;
      // ノートごとに 1 つ。添付ファイルの節のほうが近ければそちらを残す
      const inAttachment = hits.findIndex((hit) => hit.noteId === noteId);
      if (inAttachment >= 0) {
        if ((hits[inAttachment]?.similarity ?? 0) > best.similarity) continue;
        hits.splice(inAttachment, 1);
      }
      const { embedding: _embedding, ...chunk } = best.chunk;
      hits.push({
        noteId,
        revision: stored.revision,
        body: document.body,
        headings: document.headings,
        chunk,
        similarity: best.similarity,
      });
    }
    return hits
      .toSorted(
        (a, b) =>
          b.similarity - a.similarity || (a.noteId < b.noteId ? -1 : a.noteId > b.noteId ? 1 : 0),
      )
      .slice(0, q.limit);
  }

  /** ノートごとの、添付ファイルの節のうち一番近いもの */
  private attachmentHits(q: SemanticQuery): SemanticHit[] {
    return this.documents.noteIds().flatMap((noteId) => {
      const document = this.documents.document(noteId);
      if (document === undefined || !this.documents.matchesFilter(document, q)) return [];
      const best = document.attachmentIds
        .flatMap((id) => {
          const attachment = this.documents.attachment(id);
          const chunks = this.attachments.get(q.generation)?.get(id)?.chunks ?? [];
          if (attachment === undefined) return [];
          const { filename } = attachment;
          const near = chunks
            .map(({ excerpt, embedding }) => ({
              attachment: { ...attachment, text: excerpt },
              similarity: similarityOf(embedding, q.vector),
            }))
            .filter(
              ({ attachment: { text }, similarity }) =>
                similarity >= q.minSimilarity &&
                (q.identifiers ?? []).every(
                  (identifier) =>
                    hasIdentifiers(filename, [identifier]) || hasIdentifiers(text, [identifier]),
                ),
            );
          if (near.length === 0) return [];
          const named = [...timesInLabel(document.title), ...timesInFilename(filename)];
          return near.filter(
            ({ attachment: { text } }) =>
              meetsTimes(q.times ?? [], [...named, ...timesInText(text)]) &&
              (!q.asked || writesFact(q.asked, [document.title, filename, text].join('\n'))),
          );
        })
        .toSorted((a, b) => b.similarity - a.similarity)[0];
      return best === undefined ? [] : [{ noteId, revision: document.revision, ...best }];
    });
  }

  /** 予約を ticket の順に */
  private inOrder(): [string, StoredReservation][] {
    return [...this.reservations].toSorted(([, a], [, b]) => a.ticket - b.ticket);
  }

  /** 取り出したあとに予約し直していない予約。予約し直したか消えていれば undefined */
  private unchanged({ noteId, ticket }: EmbeddingReservation): StoredReservation | undefined {
    const stored = this.reservations.get(noteId);
    return stored?.ticket === ticket ? stored : undefined;
  }

  /** 世代の記録と、その世代の節を消す */
  private dropGeneration(generation: string): void {
    this.generations.delete(generation);
    this.attachments.delete(generation);
    for (const byGeneration of this.chunks.values()) byGeneration.delete(generation);
  }
}
