import type { NoteUpdate } from '@knowledge/core';
import { type Db, schema } from '@knowledge/db';
import { and, eq } from 'drizzle-orm';
import { isUuid } from '../ids/uuidv7.js';
import { outboxRow } from '../outbox/postgres.js';

const { noteSuggestions, outboxEvents } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * ノートの更新で下書きに入れる修正提案を、同じトランザクションで applied に閉じる。もう開いていなければ何も書かず false。
 * 案の書き込みはどれも、先にノートの行をロックする（同じ順に取るので、待ち合いにならない）
 */
export async function closeApplied(
  tx: Tx,
  noteId: string,
  { applies, at, version }: Pick<NoteUpdate, 'applies' | 'at' | 'version'>,
): Promise<boolean> {
  if (applies === undefined) return true;
  const { suggestionId: id, by } = applies;
  if (!isUuid(id)) return false;
  const closed = await tx
    .update(noteSuggestions)
    .set({ status: 'applied', closedBy: by, closedAt: at, appliedVersion: version })
    .where(
      and(
        eq(noteSuggestions.id, id),
        eq(noteSuggestions.noteId, noteId),
        eq(noteSuggestions.status, 'open'),
      ),
    )
    .returning({ id: noteSuggestions.id, readerId: noteSuggestions.readerId });
  for (const { id, readerId } of closed) {
    if (readerId !== null) await recordChange(tx, noteId, id);
  }
  return closed.length > 0;
}

/** 読者の修正提案が届いたか決まったイベントを、提案の書き込みと同じトランザクションで記録する */
export const recordChange = (tx: Tx, noteId: string, suggestionId: string) =>
  tx.insert(outboxEvents).values(outboxRow({ type: 'suggestion.changed', noteId, suggestionId }));
