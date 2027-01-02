import type {
  ExistingSuggestions,
  NewSuggestion,
  NoteForSuggestion,
  Suggestion,
  SuggestionClosing,
  SuggestionContent,
  SuggestionRepository,
  SuggestionSender,
} from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import {
  aliasedTable,
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  type SQL,
  sql,
} from 'drizzle-orm';
import { isUuid } from '../ids/uuidv7.js';
import { lockNoteForSuggestion } from '../notes/postgres.js';
import { recordChange } from './apply.js';

const { apiTokens, noteSuggestions, peerReviews, users } = schema;
const peers = aliasedTable(users, 'peers');

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 出したトークンの名前と持ち主は認証のモジュールから、原稿の確認を頼まれた人は依頼のモジュールから、読者とその人の名前は人のモジュールから引く */
const select = (db: Db | Tx, where: SQL | undefined) =>
  db
    .select({
      suggestion: noteSuggestions,
      token: { userId: apiTokens.userId, tokenId: apiTokens.id, tokenName: apiTokens.name },
      reader: { userId: users.id, displayName: users.displayName, status: users.status },
      peer: { userId: peers.id, displayName: peers.displayName, status: peers.status },
    })
    .from(noteSuggestions)
    .leftJoin(apiTokens, eq(apiTokens.id, noteSuggestions.tokenId))
    .leftJoin(users, eq(users.id, noteSuggestions.readerId))
    .leftJoin(peerReviews, eq(peerReviews.id, noteSuggestions.peerReviewId))
    .leftJoin(peers, eq(peers.id, peerReviews.reviewerId))
    .where(where);

const personOf = ({
  status,
  ...person
}: Pick<typeof users.$inferSelect, 'displayName' | 'status'> & { userId: string }) => ({
  ...person,
  disabled: status === 'disabled',
});

function toSuggestion({
  suggestion: {
    tokenId: _,
    readerId: _readerId,
    reviewerId,
    reviewAgent: agent,
    peerReviewId: reviewId,
    baseVersion,
    revision,
    ...suggestion
  },
  token,
  reader,
  peer,
}: Awaited<ReturnType<typeof select>>[number]): Suggestion {
  // 頼まれた人が AI から送った案は、トークンも持つので、先に見分ける
  if (reviewId !== null) {
    if (peer === null || baseVersion === null)
      throw new Error(`修正提案 ${suggestion.id} の依頼がない`);
    const origin = {
      kind: 'peer',
      ...personOf(peer),
      reviewId,
      baseVersion,
      byAgent: token !== null,
    } as const;
    return { ...suggestion, origin };
  }
  if (token !== null && baseVersion !== null) {
    return { ...suggestion, origin: { kind: 'token', ...token, baseVersion } };
  }
  if (reviewerId !== null && agent !== null && baseVersion !== null) {
    return { ...suggestion, origin: { kind: 'review', userId: reviewerId, agent, baseVersion } };
  }
  if (reader !== null && revision !== null) {
    return { ...suggestion, origin: { kind: 'reader', ...personOf(reader), revision } };
  }
  throw new Error(`修正提案 ${suggestion.id} を出した側がない`);
}

/** ノートにもうある、中身が同じ案。ノートの行をロックしてから読む */
export async function findSame(
  tx: Tx,
  noteId: string,
  content: SuggestionContent,
): Promise<Suggestion[]> {
  // 関係の案は、相手が公開し直されただけなら同じ案とみなす。本文の案にはこの場所がないので、そのまま比べる
  const revision = sql`'{relation,target,revision}'`;
  const sameContent = sql`${noteSuggestions.content} #- ${revision} = ${JSON.stringify(content)}::jsonb #- ${revision}`;
  return (await select(tx, and(eq(noteSuggestions.noteId, noteId), sameContent))).map(toSuggestion);
}

/** ノートの開いている案のすべて。ノートの行をロックしてから読む */
export async function findOpen(tx: Tx, noteId: string): Promise<Suggestion[]> {
  const open = and(eq(noteSuggestions.noteId, noteId), eq(noteSuggestions.status, 'open'));
  return (await select(tx, open)).map(toSuggestion);
}

/** 案を 1 件足し、イベントを記録する。ノートの行をロックしてから呼ぶ */
export async function insertSuggestion(
  tx: Tx,
  noteId: string,
  { sender, ...suggestion }: NewSuggestion & Pick<Suggestion, 'content'>,
): Promise<void> {
  await tx.insert(noteSuggestions).values({ ...suggestion, ...senderColumns(sender), noteId });
  await recordChange(tx, noteId, suggestion.id);
}

/** 下書きへの修正提案の保存。修正提案のモジュールが持つテーブル（note_suggestions）を読み書きし、ノートをロックして、出したトークンか人を読む */
export class PostgresSuggestionRepository implements SuggestionRepository {
  constructor(private readonly db: Db) {}

  async create<R extends { kind: string }>(
    noteId: string,
    content: SuggestionContent,
    decide: (note: NoteForSuggestion | null, existing: ExistingSuggestions) => NewSuggestion | R,
  ): Promise<Suggestion | R> {
    return this.db.transaction(async (tx) => {
      const note = isUuid(noteId) ? await lockNoteForSuggestion(tx, noteId) : null;
      const decided = decide(note, {
        same: note ? await findSame(tx, noteId, content) : [],
        open: note ? await findOpen(tx, noteId) : [],
      });
      if ('kind' in decided) return decided;
      await insertSuggestion(tx, noteId, { ...decided, content });
      return readSuggestion(tx, noteId, decided.id);
    });
  }

  async close<R extends { kind: string }>(
    noteId: string,
    id: string,
    decide: (
      note: NoteForSuggestion | null,
      suggestion: Suggestion | null,
    ) => SuggestionClosing | R,
  ): Promise<Suggestion | R> {
    return this.db.transaction(async (tx) => {
      const note = isUuid(noteId) ? await lockNoteForSuggestion(tx, noteId) : null;
      const [found] = note && isUuid(id) ? await select(tx, inNote(noteId, id)) : [];
      const decided = decide(note, found ? toSuggestion(found) : null);
      if ('kind' in decided) return decided;
      const { outcome, by, at, reply } = decided;
      const [closed] = await tx
        .update(noteSuggestions)
        .set({ status: outcome, closedBy: by, closedAt: at, reply })
        .where(and(inNote(noteId, id), eq(noteSuggestions.status, 'open')))
        .returning({ id: noteSuggestions.id });
      if (closed) await recordChange(tx, noteId, closed.id);
      return readSuggestion(tx, noteId, id);
    });
  }

  async find(noteId: string, id: string): Promise<Suggestion | null> {
    if (!isUuid(noteId) || !isUuid(id)) return null;
    const [found] = await select(this.db, inNote(noteId, id));
    return found ? toSuggestion(found) : null;
  }

  async findStatuses(ids: string[]): Promise<Pick<Suggestion, 'id' | 'status'>[]> {
    const found = ids.filter(isUuid);
    if (found.length === 0) return [];
    return this.db
      .select({ id: noteSuggestions.id, status: noteSuggestions.status })
      .from(noteSuggestions)
      .where(inArray(noteSuggestions.id, found));
  }

  async listOpen(noteId: string, sender: SuggestionSender | null): Promise<Suggestion[]> {
    if (!isUuid(noteId)) return [];
    const rows = await select(
      this.db,
      and(from(noteId, sender), eq(noteSuggestions.status, 'open')),
    ).orderBy(asc(noteSuggestions.createdAt), asc(noteSuggestions.id));
    return rows.map(toSuggestion);
  }

  async countOpenTexts(noteId: string, sender: SuggestionSender | null): Promise<number> {
    if (!isUuid(noteId)) return 0;
    return this.db.$count(
      noteSuggestions,
      and(
        from(noteId, sender),
        eq(noteSuggestions.status, 'open'),
        sql`${noteSuggestions.content} ->> 'kind' <> 'relation'`,
      ),
    );
  }

  async countOpenByPeerReview(noteId: string): Promise<Map<string, number>> {
    if (!isUuid(noteId)) return new Map();
    const { peerReviewId } = noteSuggestions;
    const rows = await this.db
      .select({ reviewId: sql<string>`${peerReviewId}`, open: count() })
      .from(noteSuggestions)
      .where(and(from(noteId, null), eq(noteSuggestions.status, 'open'), isNotNull(peerReviewId)))
      .groupBy(peerReviewId);
    return new Map(rows.map(({ reviewId, open }) => [reviewId, open]));
  }

  async listClosed(
    noteId: string,
    sender: SuggestionSender | null,
    limit: number,
  ): Promise<Suggestion[]> {
    if (!isUuid(noteId)) return [];
    const rows = await select(
      this.db,
      and(from(noteId, sender), ne(noteSuggestions.status, 'open')),
    )
      .orderBy(desc(noteSuggestions.closedAt), desc(noteSuggestions.id))
      .limit(limit);
    return rows.map(toSuggestion);
  }

  async removeAll(noteId: string): Promise<void> {
    if (!isUuid(noteId)) return;
    await this.db.delete(noteSuggestions).where(eq(noteSuggestions.noteId, noteId));
  }
}

const inNote = (noteId: string, id: string) =>
  and(eq(noteSuggestions.id, id), eq(noteSuggestions.noteId, noteId));

const from = (noteId: string, sender: SuggestionSender | null) =>
  and(eq(noteSuggestions.noteId, noteId), sender === null ? undefined : sentBy(sender));

function sentBy(sender: SuggestionSender): SQL | undefined {
  switch (sender.kind) {
    case 'token':
      return and(eq(noteSuggestions.tokenId, sender.tokenId), isNull(noteSuggestions.peerReviewId));
    case 'reader':
      return eq(noteSuggestions.readerId, sender.userId);
    case 'review':
      return and(
        eq(noteSuggestions.reviewerId, sender.userId),
        eq(noteSuggestions.reviewAgent, sender.agent),
      );
    case 'peer':
      return eq(noteSuggestions.peerReviewId, sender.reviewId);
  }
}

function senderColumns(
  sender: NewSuggestion['sender'],
): Partial<typeof noteSuggestions.$inferInsert> {
  switch (sender.kind) {
    case 'token':
      return { tokenId: sender.tokenId, baseVersion: sender.baseVersion };
    case 'peer': {
      const { reviewId: peerReviewId, baseVersion, tokenId } = sender;
      return { peerReviewId, baseVersion, tokenId };
    }
    case 'reader':
      return { readerId: sender.userId, revision: sender.revision };
    case 'review':
      return {
        reviewerId: sender.userId,
        reviewAgent: sender.agent,
        baseVersion: sender.baseVersion,
      };
  }
}

/** 書いた案を、同じトランザクションで読む */
export async function readSuggestion(tx: Tx, noteId: string, id: string): Promise<Suggestion> {
  const [row] = await select(tx, inNote(noteId, id));
  if (row === undefined) throw new Error(`書いた修正提案 ${id} を読めない`);
  return toSuggestion(row);
}
