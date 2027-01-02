import { type Db, schema } from '@knowledge/db';
import { and, eq, exists, isNull, type SQL, type SQLWrapper, sql } from 'drizzle-orm';

const { noteSuggestions } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** ノート noteId に、下書きを見て出された案（読者が公開中の版を見て出した案のほか）があるか */
export const draftSuggested = (tx: Tx, noteId: SQLWrapper) =>
  exists(
    tx
      .select({ id: noteSuggestions.id })
      .from(noteSuggestions)
      .where(and(eq(noteSuggestions.noteId, noteId), isNull(noteSuggestions.readerId))),
  );

/** 下書きを見て出された案は下書きの文を含むので、下書きと一緒に移す。moved は from_id から to_id への対応 */
export async function moveDraftSuggestions(tx: Tx, moved: SQL): Promise<void> {
  await tx.execute(sql`
    update ${noteSuggestions} s set note_id = moved.to_id
    from ${moved} where s.note_id = moved.from_id and s.reader_id is null`);
}
