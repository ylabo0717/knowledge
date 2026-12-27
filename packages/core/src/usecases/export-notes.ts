import type { NoteDraft, PublicNote, Viewer } from '../domain/note.js';
import type { AuditLogRepository, Clock, NoteRepository } from '../ports/index.js';
import { isAdmin } from './admin.js';

interface ExportAudit {
  auditLogs: Pick<AuditLogRepository, 'add'>;
  clock: Clock;
}

function recordExport(deps: ExportAudit, viewer: Viewer, detail: 'own' | null) {
  return deps.auditLogs.add({
    actorId: viewer.userId,
    action: 'notes.exported',
    targetId: null,
    detail,
    at: deps.clock.now(),
  });
}

/** 一度に DB から読むノートの数。本文ごとメモリーに載るのは、この 1 ページ分だけ */
export const EXPORT_PAGE_SIZE = 100;

/** 管理者に、すべての公開ノートの公開中の版だけを番号順に返す。途中でやめても記録が残るように、返す前に監査ログに書く */
export async function exportPublicNotes(
  deps: ExportAudit & { notes: Pick<NoteRepository, 'listPublicAfter'> },
  viewer: Viewer,
): Promise<AsyncGenerator<PublicNote, void, undefined> | null> {
  if (!isAdmin(viewer)) return null;
  await recordExport(deps, viewer, null);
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

/** 本人の最新の下書きを書き出す。選んだ中に持ち主が違うものや消えたものがあれば、応答を始める前に断る */
export async function exportOwnNotes(
  deps: ExportAudit & { notes: Pick<NoteRepository, 'findSummaries' | 'listOwnDraftsAfter'> },
  viewer: Viewer,
  selection: 'all' | string[],
): Promise<AsyncGenerator<NoteDraft, void, undefined> | null> {
  if (viewer.kind !== 'session') return null;
  const ids = selection === 'all' ? undefined : [...new Set(selection)];
  if (ids) {
    if (!ids.length) return null;
    const notes = await deps.notes.findSummaries(ids, viewer.userId);
    if (notes.length !== ids.length || notes.some((note) => note.owner.id !== viewer.userId))
      return null;
  }
  await recordExport(deps, viewer, 'own');
  return ownNotes(deps.notes, viewer.userId, ids);
}

async function* ownNotes(
  notes: Pick<NoteRepository, 'listOwnDraftsAfter'>,
  ownerId: string,
  ids?: string[],
): AsyncGenerator<NoteDraft, void, undefined> {
  let after: string | null = null;
  let count = 0;
  for (;;) {
    const page: NoteDraft[] = await notes.listOwnDraftsAfter(ownerId, after, EXPORT_PAGE_SIZE, ids);
    yield* page;
    count += page.length;
    const last = page.at(-1);
    if (last === undefined || page.length < EXPORT_PAGE_SIZE) break;
    after = last.id;
  }
  if (ids && count !== ids.length) throw new Error('選んだノートを書き出せなくなった');
}
