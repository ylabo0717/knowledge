import {
  type AttachmentSemanticChunk,
  chunkMeetsConditions,
  type EmbeddingGeneration,
  type EmbeddingReservation,
  type FailedEmbedding,
  type InitialBuild,
  type PendingAttachment,
  type SemanticDocument,
  type SemanticHit,
  type SemanticIndex,
  type SemanticIndexStatus,
  type SemanticQuery,
  type TimeCondition,
  timeMentionPattern,
  timeValuePattern,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  and,
  asc,
  cosineDistance,
  count,
  desc,
  eq,
  gt,
  inArray,
  isNotNull,
  isNull,
  lte,
  min,
  ne,
  not,
  or,
  type SQL,
  sql,
} from 'drizzle-orm';
import { isUuid } from '../ids/uuidv7.js';
import { searchFilter, termIn } from './postgres.js';

const {
  searchAttachmentChunks: attachmentChunks,
  searchAttachmentEmbeddings: attachmentEmbeddings,
  searchAttachments,
  searchDocuments,
  searchEmbeddingChunks: chunks,
  searchEmbeddingGenerations: generations,
  searchEmbeddingPending: pending,
} = schema;

/** 節と、同じノートかつ同じ版の全文検索の索引の行をつなぐ（古い版の節を使わない） */
const sameRevision = and(
  eq(searchDocuments.noteId, chunks.noteId),
  eq(searchDocuments.revision, chunks.revision),
);

/** 節の識別子を確かめるために読む、全文検索の索引の版・題・本文・見出し */
type IndexedDocument = Pick<
  typeof searchDocuments.$inferSelect,
  'revision' | 'title' | 'body' | 'headings'
>;

/** 新しい ticket。ticket の列（bigserial）の連番から取る */
const nextTicket = sql`nextval(pg_get_serial_sequence('search_embedding_pending', 'ticket'))`;

/** まだ失敗していない予約の列 */
const untried = { attempts: 0, nextAttemptAt: null, lastError: null, quarantinedAt: null };

/** 近い順。同じ近さならノートの ID の順 */
const bySimilarity = (a: SemanticHit, b: SemanticHit) =>
  b.similarity - a.similarity || (a.noteId < b.noteId ? -1 : 1);

const notQuarantined = isNull(pending.quarantinedAt);

/** 取り出したあとに予約し直していない予約 */
const sameTicket = ({ noteId, ticket }: EmbeddingReservation) =>
  and(eq(pending.noteId, noteId), eq(pending.ticket, ticket));

/**
 * 意味検索の索引。検索のモジュールが持つテーブル（search_embedding_* と、添付ファイルの search_attachment_chunks・search_attachment_embeddings）に
 * pgvector で入れる。探すときは search_documents と note_id かつ版が等しい節だけをつなぎ、絞り込みは全文検索と同じ searchFilter で行う
 */
export class PostgresSemanticIndex implements SemanticIndex {
  constructor(private readonly db: Db) {}

  async reserve(noteId: string, at: Date): Promise<void> {
    await this.db
      .insert(pending)
      .values({ noteId, reservedAt: at })
      .onConflictDoUpdate({ target: pending.noteId, set: { ticket: nextTicket, ...untried } });
  }

  async pending(limit: number, now: Date): Promise<EmbeddingReservation[]> {
    return this.db
      .select({ noteId: pending.noteId, ticket: pending.ticket, attempts: pending.attempts })
      .from(pending)
      .where(
        and(notQuarantined, or(isNull(pending.nextAttemptAt), lte(pending.nextAttemptAt, now))),
      )
      .orderBy(asc(pending.ticket))
      .limit(limit);
  }

  async release(reservation: EmbeddingReservation): Promise<void> {
    await this.db.delete(pending).where(sameTicket(reservation));
  }

  async postpone(reservation: EmbeddingReservation): Promise<void> {
    await this.db.update(pending).set({ ticket: nextTicket }).where(sameTicket(reservation));
  }

  async fail(
    reservation: EmbeddingReservation,
    { attempts, reason, nextAttemptAt }: Omit<FailedEmbedding, 'noteId'>,
    at: Date,
  ): Promise<boolean> {
    const recorded = await this.db
      .update(pending)
      .set({
        attempts,
        lastError: reason,
        nextAttemptAt,
        quarantinedAt: nextAttemptAt === null ? at : null,
      })
      .where(sameTicket(reservation))
      .returning({ noteId: pending.noteId });
    return recorded.length > 0;
  }

  async retry(noteId: string): Promise<void> {
    if (!isUuid(noteId)) return;
    await this.db
      .update(pending)
      .set(untried)
      .where(and(eq(pending.noteId, noteId), isNotNull(pending.quarantinedAt)));
  }

  async replace({ noteId, revision, generation, chunks: list }: SemanticDocument): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .delete(chunks)
        .where(and(eq(chunks.noteId, noteId), eq(chunks.generation, generation)));
      if (list.length === 0) return;
      await tx.insert(chunks).values(
        list.map(({ index, ...chunk }) => ({
          noteId,
          generation,
          revision,
          idx: index,
          ...chunk,
        })),
      );
    });
  }

  async remove(noteId: string): Promise<void> {
    await this.db.delete(chunks).where(eq(chunks.noteId, noteId));
  }

  async pendingAttachment(generation: string, now: Date): Promise<PendingAttachment | null> {
    const [row] = await this.db
      .select({
        attachmentId: searchAttachments.attachmentId,
        filename: searchAttachments.filename,
        text: searchAttachments.text,
        attempts: attachmentEmbeddings.attempts,
      })
      .from(searchAttachments)
      .leftJoin(
        attachmentEmbeddings,
        and(
          eq(attachmentEmbeddings.attachmentId, searchAttachments.attachmentId),
          eq(attachmentEmbeddings.generation, generation),
        ),
      )
      .where(
        and(
          isNull(attachmentEmbeddings.embeddedAt),
          or(
            isNull(attachmentEmbeddings.nextAttemptAt),
            lte(attachmentEmbeddings.nextAttemptAt, now),
          ),
          // どのノートにも付いていない（下書き・コメントだけの）ファイルは、検索に出ないので作らない
          sql`exists (select 1 from ${searchDocuments} where ${searchDocuments.attachmentIds} @> array[${searchAttachments.attachmentId}])`,
        ),
      )
      .orderBy(desc(searchAttachments.attachmentId))
      .limit(1);
    return row === undefined ? null : { ...row, attempts: row.attempts ?? 0 };
  }

  async replaceAttachment(
    attachmentId: string,
    generation: string,
    list: AttachmentSemanticChunk[],
    at: Date,
  ): Promise<void> {
    const done = { embeddedAt: at, attempts: 0, nextAttemptAt: null, lastError: null };
    await this.db.transaction(async (tx) => {
      if (!(await this.recordAttachment(tx, attachmentId, generation, done))) return;
      await tx
        .delete(attachmentChunks)
        .where(
          and(
            eq(attachmentChunks.attachmentId, attachmentId),
            eq(attachmentChunks.generation, generation),
          ),
        );
      if (list.length === 0) return;
      await tx.insert(attachmentChunks).values(
        list.map(({ index, excerpt, embedding }) => ({
          attachmentId,
          generation,
          idx: index,
          text: excerpt,
          embedding,
        })),
      );
    });
  }

  async failAttachment(
    attachmentId: string,
    generation: string,
    { attempts, reason, nextAttemptAt }: { attempts: number; reason: string; nextAttemptAt: Date },
  ): Promise<void> {
    await this.db.transaction((tx) =>
      this.recordAttachment(tx, attachmentId, generation, {
        embeddedAt: null,
        attempts,
        nextAttemptAt,
        lastError: reason,
      }),
    );
  }

  /** 添付ファイルのその世代の記録を書く。添付ファイルの行か世代の行がもうなければ（作る間に消えた）書かずに false を返す */
  private async recordAttachment(
    tx: Pick<Db, 'select' | 'insert'>,
    attachmentId: string,
    generation: string,
    record: Omit<typeof attachmentEmbeddings.$inferSelect, 'attachmentId' | 'generation'>,
  ): Promise<boolean> {
    // 書き終えるまで消されないように、外部キーの先の行を押さえてから書く
    const file = await tx
      .select({ id: searchAttachments.attachmentId })
      .from(searchAttachments)
      .where(eq(searchAttachments.attachmentId, attachmentId))
      .for('key share');
    const current = await tx
      .select({ id: generations.generation })
      .from(generations)
      .where(eq(generations.generation, generation))
      .for('key share');
    if (file.length === 0 || current.length === 0) return false;
    await tx
      .insert(attachmentEmbeddings)
      .values({ attachmentId, generation, ...record })
      .onConflictDoUpdate({
        target: [attachmentEmbeddings.attachmentId, attachmentEmbeddings.generation],
        set: record,
      });
    return true;
  }

  async beginGeneration(
    generation: EmbeddingGeneration,
    at: Date,
  ): Promise<{ builtAt: Date | null }> {
    return this.db.transaction(async (tx) => {
      const others = await tx
        .select({ generation: generations.generation })
        .from(generations)
        .where(ne(generations.generation, generation.id));
      // 作り終えていないほかの世代は、もう作らない（設定のモデルを変えた）ので、記録と節を消す
      await tx
        .delete(generations)
        .where(and(ne(generations.generation, generation.id), isNull(generations.builtAt)));
      const [current] = await tx
        .select({ builtAt: generations.builtAt })
        .from(generations)
        .where(eq(generations.generation, generation.id));
      // 記録があって、作っている途中か、作り終えてからほかの世代を作り始めていなければ、そのまま続ける
      if (current !== undefined && (current.builtAt === null || others.length === 0)) {
        return { builtAt: current.builtAt };
      }
      if (current === undefined) {
        await tx
          .insert(generations)
          .values({
            generation: generation.id,
            model: generation.model.name,
            modelRevision: generation.model.revision,
            dimensions: generation.model.dimensions,
            inputFormat: generation.inputFormat,
            chunking: generation.chunking,
          })
          .onConflictDoNothing();
      } else {
        // 作り終えたあとにほかの世代を作り始めていた。その間はこの世代の節を書き換えていないので、作り直す
        await tx
          .update(generations)
          .set({ builtAt: null })
          .where(eq(generations.generation, generation.id));
      }
      // 全文検索の索引にある（公開中でゴミ箱にない）ノートだけを、初期構築の対象にする
      await tx.update(pending).set({ initial: false }).where(eq(pending.initial, true));
      await tx.execute(sql`
        insert into ${pending} (note_id, initial, reserved_at)
        select ${searchDocuments.noteId}, true, ${at.toISOString()}::timestamptz
        from ${searchDocuments}
        on conflict (note_id) do update
        set initial = true, attempts = 0, next_attempt_at = null, last_error = null, quarantined_at = null`);
      return { builtAt: null };
    });
  }

  async initialBuild(): Promise<InitialBuild> {
    const [counts] = await this.db
      .select({
        remaining: sql<number>`count(*) filter (where ${notQuarantined})`.mapWith(Number),
        quarantined: count(pending.quarantinedAt),
      })
      .from(pending)
      .where(eq(pending.initial, true));
    return {
      remaining: counts?.remaining ?? 0,
      quarantined: counts?.quarantined ?? 0,
      indexed: await this.db.$count(searchDocuments),
    };
  }

  async finishGeneration(generation: string, at: Date): Promise<void> {
    await this.db.transaction(async (tx) => {
      await tx
        .update(generations)
        .set({ builtAt: at })
        .where(and(eq(generations.generation, generation), isNull(generations.builtAt)));
      // ほかの世代の節は、世代の行を消すと外部キーでいっしょに消える
      await tx.delete(generations).where(ne(generations.generation, generation));
    });
  }

  async generationBuiltAt(generation: string): Promise<Date | null> {
    const [row] = await this.db
      .select({ builtAt: generations.builtAt })
      .from(generations)
      .where(eq(generations.generation, generation));
    return row?.builtAt ?? null;
  }

  async status(generation: string, limit: number): Promise<SemanticIndexStatus> {
    const [record] = await this.db
      .select({ builtAt: generations.builtAt })
      .from(generations)
      .where(eq(generations.generation, generation));
    const [counts] = await this.db
      .select({
        pending: sql<number>`count(*) filter (where ${notQuarantined})`.mapWith(Number),
        quarantined: count(pending.quarantinedAt),
        oldestPendingAt: min(
          sql`case when ${notQuarantined} then ${pending.reservedAt} end`,
        ).mapWith(pending.reservedAt),
      })
      .from(pending);
    const failed = await this.db
      .select()
      .from(pending)
      .where(gt(pending.attempts, 0))
      .orderBy(desc(isNotNull(pending.quarantinedAt)), asc(pending.ticket))
      .limit(limit);
    return {
      generation: record ?? null,
      pending: counts?.pending ?? 0,
      quarantined: counts?.quarantined ?? 0,
      oldestPendingAt: counts?.oldestPendingAt ?? null,
      failed: failed.map((row) => ({
        noteId: row.noteId,
        attempts: row.attempts,
        reason: row.lastError ?? '',
        nextAttemptAt: row.nextAttemptAt,
      })),
    };
  }

  async search(q: SemanticQuery): Promise<SemanticHit[]> {
    const conditional = (q.identifiers ?? []).length + (q.times ?? []).length > 0;
    const [bodies, attachments] = await Promise.all([
      conditional ? this.nearestWithConditions(q) : this.nearest(q),
      q.withAttachments === true ? this.nearestAttachments(q) : [],
    ]);
    if (attachments.length === 0) return bodies;
    // どちらもノートごとに一番近い節の上位なので、ノートごとに近いほうを残せば、合わせた上位になる（同じ近さなら本文）
    const best = new Map<string, SemanticHit>(bodies.map((hit) => [hit.noteId, hit]));
    for (const hit of attachments) {
      const body = best.get(hit.noteId);
      if (body === undefined || hit.similarity > body.similarity) best.set(hit.noteId, hit);
    }
    return [...best.values()].toSorted(bySimilarity).slice(0, q.limit);
  }

  /**
   * ノートに付いた添付ファイルの節から、ノートごとに一番近い節を選び、近い順に上限を切る。
   * 識別子は、ファイル名か節の文字に識別子全体で含む節だけに絞り、日付・期間の条件は中核の meetsTime と同じに確かめる。節の文字とファイル名は、上限を切ったノートの分だけ読む
   */
  private async nearestAttachments(q: SemanticQuery): Promise<SemanticHit[]> {
    const distance = cosineDistance(attachmentChunks.embedding, q.vector);
    const contains = termIn({ wholeIdentifiers: true });
    const times = q.times ?? [];
    const flags = (of: (time: TimeCondition) => SQL) =>
      sql<boolean[]>`array[${sql.join(times.map(of), sql`, `)}]::boolean[]`;
    const near = this.db.$with('near').as(
      this.db
        .select({
          noteId: searchDocuments.noteId,
          revision: searchDocuments.revision,
          attachmentId: attachmentChunks.attachmentId,
          idx: attachmentChunks.idx,
          distance: sql<number>`${distance}`.as('distance'),
          // 条件ごとの、ファイル名か節の文字に同じ値があるか
          written: flags((time) => {
            const value = timeValuePattern(time);
            return sql`${searchAttachments.filename} ~* ${value} or ${attachmentChunks.text} ~* ${value}`;
          }).as('written'),
        })
        .from(searchDocuments)
        // 配列を行に開いてから等しい ID でつなぐ（= any(配列) のままだと、ノートと節の総当たりになる）
        .innerJoin(sql`lateral unnest(${searchDocuments.attachmentIds}) as file(id)`, sql`true`)
        .innerJoin(attachmentChunks, sql`${attachmentChunks.attachmentId} = file.id`)
        .innerJoin(
          searchAttachments,
          eq(searchAttachments.attachmentId, attachmentChunks.attachmentId),
        )
        .where(
          and(
            eq(attachmentChunks.generation, q.generation),
            sql`${distance} <= ${1 - q.minSimilarity}`,
            searchFilter(this.db, q),
            ...(q.identifiers ?? []).map((identifier) =>
              or(
                contains(searchAttachments.filename, identifier),
                contains(attachmentChunks.text, identifier),
              ),
            ),
          ),
        ),
    );
    // ノートの本文とファイルの文字全体は長いので、同じ単位の値がないことは、節ごとではなくノートとファイルの組ごとに 1 回だけ確かめる
    const files = this.db
      .selectDistinct({ noteId: near.noteId, attachmentId: near.attachmentId })
      .from(near)
      .where(sql`false = any(${near.written})`)
      .as('files');
    const silent = this.db.$with('silent').as(
      this.db
        .select({
          noteId: files.noteId,
          attachmentId: files.attachmentId,
          unwritten: flags((time) => {
            const mention = timeMentionPattern(time);
            const texts = [
              searchDocuments.title,
              searchDocuments.body,
              searchAttachments.filename,
              searchAttachments.text,
            ];
            return sql`not (${sql.join(
              texts.map((text) => sql`${text} ~* ${mention}`),
              sql` or `,
            )})`;
          }).as('unwritten'),
        })
        .from(files)
        .innerJoin(searchDocuments, eq(searchDocuments.noteId, files.noteId))
        .innerJoin(searchAttachments, eq(searchAttachments.attachmentId, files.attachmentId)),
    );
    const best = this.db
      .with(near, silent)
      .selectDistinctOn([near.noteId], {
        noteId: near.noteId,
        revision: near.revision,
        attachmentId: near.attachmentId,
        idx: near.idx,
        distance: near.distance,
      })
      .from(near)
      .leftJoin(
        silent,
        and(eq(silent.noteId, near.noteId), eq(silent.attachmentId, near.attachmentId)),
      )
      .where(
        and(
          ...times.map(
            (_, i) =>
              sql`(${near.written}[${sql.raw(`${i + 1}`)}] or ${silent.unwritten}[${sql.raw(`${i + 1}`)}])`,
          ),
        ),
      )
      .orderBy(near.noteId, near.distance, near.attachmentId, near.idx)
      .as('best');
    const top = this.db
      .select()
      .from(best)
      .orderBy(best.distance, best.noteId)
      .limit(q.limit)
      .as('top');
    const rows = await this.db
      .select({
        noteId: top.noteId,
        revision: top.revision,
        distance: top.distance,
        attachment: {
          attachmentId: top.attachmentId,
          filename: searchAttachments.filename,
          text: attachmentChunks.text,
        },
      })
      .from(top)
      .innerJoin(searchAttachments, eq(searchAttachments.attachmentId, top.attachmentId))
      .innerJoin(
        attachmentChunks,
        and(
          eq(attachmentChunks.attachmentId, top.attachmentId),
          eq(attachmentChunks.generation, q.generation),
          eq(attachmentChunks.idx, top.idx),
        ),
      )
      .orderBy(top.distance, top.noteId);
    return rows.map(({ distance: d, ...hit }) => ({ ...hit, similarity: 1 - Number(d) }));
  }

  /** 節を探す条件。世代・類似度の下限・絞り込みは、節を選ぶ前（上限を切る前）に where で行う */
  private chunkFilter(
    q: SemanticQuery,
    distance: SQL,
    ...more: (SQL | undefined)[]
  ): SQL | undefined {
    return and(
      eq(chunks.generation, q.generation),
      sql`${distance} <= ${1 - q.minSimilarity}`,
      searchFilter(this.db, q),
      ...more,
    );
  }

  /** ノートごとに一番近い節（同じ近さなら番号の小さい節）を 1 つ選んでから、近い順に上限を切る */
  private async nearest(q: SemanticQuery): Promise<SemanticHit[]> {
    const distance = cosineDistance(chunks.embedding, q.vector);
    const best = this.db
      .selectDistinctOn([chunks.noteId], {
        noteId: chunks.noteId,
        revision: chunks.revision,
        index: chunks.idx,
        anchor: chunks.anchor,
        start: chunks.start,
        end: chunks.end,
        distance: sql<number>`${distance}`.as('distance'),
      })
      .from(chunks)
      .innerJoin(searchDocuments, sameRevision)
      .where(this.chunkFilter(q, distance))
      .orderBy(chunks.noteId, distance, chunks.idx)
      .as('best');
    const top = this.db
      .select()
      .from(best)
      .orderBy(best.distance, best.noteId)
      .limit(q.limit)
      .as('top');
    // 原文と見出しは上限を切ったノートの分だけ、同じ文の中で（節と同じ版の行を）読む
    const rows = await this.db
      .select({
        noteId: top.noteId,
        revision: top.revision,
        index: top.index,
        anchor: top.anchor,
        start: top.start,
        end: top.end,
        distance: top.distance,
        body: searchDocuments.body,
        headings: searchDocuments.headings,
      })
      .from(top)
      .innerJoin(searchDocuments, eq(searchDocuments.noteId, top.noteId))
      .orderBy(top.distance, top.noteId);
    return rows.map(({ noteId, revision, body, headings, distance: d, ...chunk }) => ({
      noteId,
      revision,
      body,
      headings,
      chunk,
      similarity: 1 - Number(d),
    }));
  }

  /**
   * 識別子を含み、日付・期間の条件に合う節だけから、ノートごとに一番近い節を選ぶ。埋め込んだ文字（題・見出しの階層・節の本文）は持たないので、
   * どの識別子も題か本文に識別子全体で含むノート（見出しは本文の行にある）に絞り（全文検索と同じく、pg_bigm の索引が効く like で
   * 候補を絞ってから ~* で確かめる）、その節を 1 つの文で近い順に読む（距離を計算して並べるのは 1 回だけで、読む間に索引が
   * 書き換わっても読み飛ばさない）。節の行は位置と距離だけで、埋め込みも本文も含まない。距離の計算は識別子のない意味検索と同じく
   * 絞り込んだ節のすべてに対して行う（約 1 万ノートまでは総当たりで足りる見込み。超えたら、近似の索引（HNSW）の速さと取りこぼしを比べて入れる）。節を作った版の題・本文・見出しは、近い順に要るノートの分だけを
   * 上限の数ずつ読み、中核の chunkMeetsConditions で節ごとに確かめ、上限のノートがそろったらやめる（上限を切る前に絞る）。
   * 2 つの読み出しの間に索引が書き換わったノートは、節の版と合わないので使わない
   */
  private async nearestWithConditions(q: SemanticQuery): Promise<SemanticHit[]> {
    const distance = cosineDistance(chunks.embedding, q.vector);
    const contains = termIn({ wholeIdentifiers: true });
    const containing = (q.identifiers ?? []).map((identifier) =>
      or(contains(searchDocuments.title, identifier), contains(searchDocuments.body, identifier)),
    );
    const candidates = await this.db
      .select({
        noteId: chunks.noteId,
        revision: chunks.revision,
        index: chunks.idx,
        anchor: chunks.anchor,
        start: chunks.start,
        end: chunks.end,
        distance: sql<number>`${distance}`,
      })
      .from(chunks)
      .innerJoin(searchDocuments, sameRevision)
      .where(this.chunkFilter(q, distance, ...containing))
      .orderBy(distance, chunks.noteId, chunks.idx);
    /** 読んだノートの題・本文・見出し。読んだあとに索引から消えたノートは入らない */
    const documents = new Map<string, IndexedDocument>();
    const read = new Set<string>();
    const hits = new Map<string, SemanticHit>();
    for (const [i, { noteId, revision, distance: d, ...chunk }] of candidates.entries()) {
      if (hits.size >= q.limit) break;
      if (hits.has(noteId)) continue;
      if (!read.has(noteId)) {
        // これから確かめる節のノートを、まだ読んでいないものから上限の数だけまとめて読む
        const unread: string[] = [];
        for (let j = i; j < candidates.length && unread.length < q.limit; j++) {
          const id = candidates[j]?.noteId;
          if (id === undefined || read.has(id)) continue;
          read.add(id);
          unread.push(id);
        }
        for (const { noteId: id, ...document } of await this.documentsOf(unread)) {
          documents.set(id, document);
        }
      }
      const document = documents.get(noteId);
      if (document?.revision !== revision || !chunkMeetsConditions(document, chunk, q)) {
        continue;
      }
      const { body, headings } = document;
      hits.set(noteId, { noteId, revision, body, headings, chunk, similarity: 1 - Number(d) });
    }
    return [...hits.values()];
  }

  /** ノートの全文検索の索引の版・題・本文・見出し */
  private documentsOf(noteIds: string[]): Promise<({ noteId: string } & IndexedDocument)[]> {
    return this.db
      .select({
        noteId: searchDocuments.noteId,
        revision: searchDocuments.revision,
        title: searchDocuments.title,
        body: searchDocuments.body,
        headings: searchDocuments.headings,
      })
      .from(searchDocuments)
      .where(inArray(searchDocuments.noteId, noteIds));
  }
}
