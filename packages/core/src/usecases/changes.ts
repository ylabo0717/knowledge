import type { NoteSummary, Viewer } from '../domain/note.js';
import type { NoteChange, NoteRepository } from '../ports/index.js';

/**
 * 外部連携に返す変更（GET /changes）。いまの状態で読む人に並ぶノートなら upsert で一覧と同じ形を添え、
 * 並ばなくなったノート（非公開にした、ゴミ箱に移した、完全に消した）なら remove
 */
export type ChangeEntry =
  | { noteId: string; at: Date; type: 'upsert'; note: NoteSummary }
  | { noteId: string; at: Date; type: 'remove' };

export interface ChangesPage {
  changes: ChangeEntry[];
  /** 読んだ最後の変更の位置。次はここより後ろから読む。何も読まなければ渡された位置のまま */
  last: number | null;
  /** 続きがまだあるか */
  hasMore: boolean;
}

/**
 * afterSeq より後ろの変更を limit 件読み、viewer から見た変更にする。読む人の権限は、変えたときでなくいまの状態で決める。
 * いま並ぶノートは、最後の変更だけを返す（前の行も返すと、読めなかったころの変更の回数と日時を知らせてしまう）。
 * 公開と「この情報は古い」の切り替えの行は、いま並ばないなら返さない（非公開のまま公開したノートや、ほかの人の非公開のノート・
 * 下書きに印を付けたことを、読めない人に知らせない）。
 * 公開範囲の変更とゴミ箱の行は、いま並ばなければ remove にする（前に受け取ったノートを外部が消せるように）。はじめから読めなかったノートの ID も
 * 見えることがあるが、受け取った写しを消せることを優先する。
 * afterSeq がいちばん新しい変更より先なら null。DB をバックアップの中身に戻すと連番も戻るので、続きがないと答えると、
 * そのあとの変更を知らせずに取りこぼす
 */
export async function listChanges(
  deps: { notes: NoteRepository },
  viewer: Viewer,
  afterSeq: number | null,
  limit: number,
): Promise<ChangesPage | null> {
  const rows = await deps.notes.listChanges(afterSeq, limit + 1);
  if (rows.length === 0 && afterSeq !== null && afterSeq > (await deps.notes.latestChangeSeq())) {
    return null;
  }
  const page = rows.slice(0, limit);
  const listed = new Map(
    (await deps.notes.findSummaries([...new Set(page.map((r) => r.noteId))], viewer.userId)).map(
      (note) => [note.id, note],
    ),
  );
  // 並ぶかを見たあとに読む。先に読むと、その間に公開ノートにしたとき、読めなかったころの変更を最後の変更と取り違える
  const latest = await deps.notes.latestChangeSeqs([...listed.keys()]);
  return {
    changes: page.flatMap((row) =>
      entryOf(row, listed.get(row.noteId), row.seq === latest.get(row.noteId)),
    ),
    last: page.at(-1)?.seq ?? afterSeq,
    hasMore: rows.length > limit,
  };
}

function entryOf(row: NoteChange, note: NoteSummary | undefined, latest: boolean): ChangeEntry[] {
  if (note !== undefined && note.published) {
    if (!latest) return [];
    return [{ noteId: row.noteId, at: row.at, type: 'upsert', note }];
  }
  switch (row.kind) {
    case 'publish':
    case 'status':
      return [];
    case 'visibility':
    case 'delete':
      return [{ noteId: row.noteId, at: row.at, type: 'remove' }];
  }
}
