import { type Db, schema } from '@knowledge/db';
import { type SQL, sql } from 'drizzle-orm';

const { peerReviewManuscripts } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/**
 * 原稿は公開していない文を含むので、依頼ごと、下書きと一緒に移す。moved は from_id から to_id への対応。
 * 移さないとき（公開していない変更がない）は、依頼を頼んだ人が持ち主でなくなるので、だれにも見えなくなる（中核の canReadPeerReview）
 */
export async function movePeerReviews(tx: Tx, moved: SQL): Promise<void> {
  await tx.execute(sql`
    update ${peerReviewManuscripts} m set note_id = moved.to_id
    from ${moved} where moved.changed and m.note_id = moved.from_id`);
}
