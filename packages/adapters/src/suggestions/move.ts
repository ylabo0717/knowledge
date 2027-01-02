import { type Db, schema } from '@knowledge/db';
import { and, inArray, isNull, type SQL, sql } from 'drizzle-orm';

const { noteSuggestions } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 下書きを見て出された案は下書きの文を含むので、下書きと一緒に移す。moved は from_id から to_id への対応 */
export async function moveDraftSuggestions(tx: Tx, moved: SQL): Promise<void> {
  await tx.execute(sql`
    update ${noteSuggestions} s set note_id = moved.to_id
    from ${moved} where moved.changed and s.note_id = moved.from_id and s.reader_id is null`);
}

/**
 * 下書きが公開中の版と同じノートを引き継ぐとき、下書きを見て出された案を消す。指す下書きがもうないので、移す先もない。
 * 段落・理由・根拠のどこにも、あとで消した下書きの文が入りうるので、いまの本文と比べて選り分けることはしない
 */
export async function dropDraftSuggestions(tx: Tx, noteIds: string[]): Promise<void> {
  await tx
    .delete(noteSuggestions)
    .where(and(inArray(noteSuggestions.noteId, noteIds), isNull(noteSuggestions.readerId)));
}
