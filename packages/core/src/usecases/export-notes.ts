import type { PublicNote, Viewer } from '../domain/note.js';
import type { AuditLogRepository, Clock, NoteRepository } from '../ports/index.js';

/** 一度に DB から読むノートの数。本文ごとメモリーに載るのは、この 1 ページ分だけ */
export const EXPORT_PAGE_SIZE = 100;

/**
 * すべての公開ノートを、番号の小さい順に返す。だれが頼んでも同じで、頼んだ人の非公開ノートと下書きも含めない
 * （書き出したファイルは人に渡せるので、公開ノートだけにする）。受け取る側が進めるたびに読み、ページの間は DB の接続を持たない。
 * だれがまとめて持ち出したかを追えるよう、返す前に監査ログに残す（途中でやめても残る）
 */
export async function exportPublicNotes(
  deps: {
    notes: Pick<NoteRepository, 'listPublicAfter'>;
    auditLogs: Pick<AuditLogRepository, 'add'>;
    clock: Clock;
  },
  viewer: Viewer,
): Promise<AsyncGenerator<PublicNote, void, undefined>> {
  await deps.auditLogs.add({
    actorId: viewer.userId,
    action: 'notes.exported',
    targetId: null,
    detail: null,
    at: deps.clock.now(),
  });
  return publicNotes(deps);
}

async function* publicNotes(deps: {
  notes: Pick<NoteRepository, 'listPublicAfter'>;
}): AsyncGenerator<PublicNote, void, undefined> {
  // 番号は 1 から振る
  let after = 0;
  for (;;) {
    const page = await deps.notes.listPublicAfter(after, EXPORT_PAGE_SIZE);
    yield* page;
    const last = page.at(-1);
    if (last === undefined || page.length < EXPORT_PAGE_SIZE) return;
    after = last.number;
  }
}
