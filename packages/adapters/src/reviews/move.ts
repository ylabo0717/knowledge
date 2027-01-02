import { type Db, schema } from '@knowledge/db';
import { type SQL, sql } from 'drizzle-orm';

const { noteReviews, notes } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 頼んだときの下書きへの指摘があとから届くので、レビューも下書きと一緒に移す。moved は from_id から to_id への対応 */
export async function moveReviews(tx: Tx, moved: SQL): Promise<void> {
  await tx.execute(sql`
    update ${noteReviews} r set note_id = moved.to_id
    from ${moved} where moved.changed and r.note_id = moved.from_id`);
}

/** 下書きが公開中の版と同じノートを引き継ぐとき、いまの本文と違う原稿で頼んだレビューを消す。見せていない文への指摘が、あとから新しい持ち主に届かないようにする */
export async function dropUnseenReviews(tx: Tx, noteIds: string[]): Promise<void> {
  await tx.execute(sql`
    delete from ${noteReviews} r using ${notes} n
    where n.id = any(${sql.param(noteIds)}::uuid[]) and r.note_id = n.id and r.body <> n.body`);
}
