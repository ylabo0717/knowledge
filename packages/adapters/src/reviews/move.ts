import { type Db, schema } from '@knowledge/db';
import { eq, exists, type SQL, type SQLWrapper, sql } from 'drizzle-orm';

const { noteReviews } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** ノート noteId に、頼んだレビューがあるか */
export const reviewRequested = (tx: Tx, noteId: SQLWrapper) =>
  exists(tx.select({ id: noteReviews.id }).from(noteReviews).where(eq(noteReviews.noteId, noteId)));

/** 頼んだときの下書きへの指摘があとから届くので、レビューも下書きと一緒に移す。moved は from_id から to_id への対応 */
export async function moveReviews(tx: Tx, moved: SQL): Promise<void> {
  await tx.execute(sql`
    update ${noteReviews} r set note_id = moved.to_id from ${moved} where r.note_id = moved.from_id`);
}
