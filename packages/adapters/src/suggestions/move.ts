import { type Db, schema } from '@knowledge/db';
import { type SQL, sql } from 'drizzle-orm';

const { apiTokens, notes, noteSuggestions } = schema;

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** 下書きを見て出された案は下書きの文を含むので、下書きと一緒に移す。moved は from_id から to_id への対応 */
export async function moveDraftSuggestions(tx: Tx, moved: SQL): Promise<void> {
  await tx.execute(sql`
    update ${noteSuggestions} s set note_id = moved.to_id
    from ${moved} where moved.changed and s.note_id = moved.from_id and s.reader_id is null`);
}

/**
 * 下書きが公開中の版と同じノートを引き継ぐとき、新しい持ち主に見せない案を消す。指す下書きがもうないので、移す先もない。
 * 残すのは、読者の案と、共同編集者の側が出して開いている、いまの本文に向けた案だけ。
 * 前の持ち主の側の案と、いまの本文にない文を引く案は、見せていない文を含みうる
 */
export async function dropUnseenSuggestions(
  tx: Tx,
  noteIds: string[],
  fromId: string,
): Promise<void> {
  await tx.execute(sql`
    delete from ${noteSuggestions} s using ${notes} n
    where n.id = any(${sql.param(noteIds)}::uuid[]) and s.note_id = n.id and s.reader_id is null
      and (
        s.status <> 'open' or s.reviewer_id = ${fromId}
        or exists (select from ${apiTokens} t where t.id = s.token_id and t.user_id = ${fromId})
        or strpos(n.body, coalesce(s.content ->> 'original', '')) = 0
      )`);
}
