import type { NoteDraft, PublicNote, Viewer } from '../domain/note.js';
import type { AuditLogRepository, Clock, NoteRepository } from '../ports/index.js';
import { isAdmin } from './admin.js';
import { getNote, getRevision } from './notes.js';

export async function readNoteMarkdown(
  deps: { notes: NoteRepository },
  viewer: Viewer,
  id: string,
  revision?: number,
) {
  const note = await getNote(deps, viewer, id);
  if (note === null) return null;
  if (revision === undefined || revision === note.revision) return { note, body: note.body };
  // 改訂後は、変更履歴でいまも読める版だけを返す。
  const past = await getRevision(deps, viewer, id, revision, null);
  return past === null ? null : { note, body: past.revision.body };
}

export function exportVersion(note: NoteDraft) {
  return {
    draft_version: note.version,
    published_revision: note.publishedRevision,
    publication_state:
      note.publishedRevision === null
        ? 'unpublished'
        : note.hasUnpublishedChanges
          ? 'changed'
          : 'published',
  };
}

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

/** ids が 1 件以上で、どれも userId のノートか */
async function ownsAll(
  notes: Pick<NoteRepository, 'findSummaries'>,
  userId: string,
  ids: string[],
): Promise<boolean> {
  const found = await notes.findSummaries(ids, userId);
  return ids.length > 0 && found.length === ids.length && found.every((n) => n.owner.id === userId);
}

/**
 * 書き出しに選んだ、自分のノートの下書きの題とバージョン。持ち主が違うものや消えたものがあれば null、
 * versions を渡してバージョンが違うものがあれば changed。下書きは一度に 1 ページ分だけ読む
 */
export async function findOwnSelection(
  deps: { notes: Pick<NoteRepository, 'findSummaries' | 'listOwnDraftsAfter'> },
  userId: string,
  ids: string[],
  versions?: ReadonlyMap<string, number>,
): Promise<Pick<NoteDraft, 'id' | 'title' | 'version'>[] | 'changed' | null> {
  if (!(await ownsAll(deps.notes, userId, ids))) return null;
  const selected: Pick<NoteDraft, 'id' | 'title' | 'version'>[] = [];
  try {
    for await (const { id, title, version } of ownNotes(deps.notes, userId, ids)) {
      if (versions && versions.get(id) !== version) return 'changed';
      selected.push({ id, title, version });
    }
  } catch (error) {
    if (error instanceof MissingDraft) return null;
    throw error;
  }
  return selected;
}

/** 本人の最新の下書きを書き出す。選んだ中に持ち主が違うものや消えたものがあれば、応答を始める前に断る */
export async function exportOwnNotes(
  deps: ExportAudit & { notes: Pick<NoteRepository, 'findSummaries' | 'listOwnDraftsAfter'> },
  viewer: Viewer,
  selection: 'all' | string[],
  versions?: ReadonlyMap<string, number>,
): Promise<AsyncGenerator<NoteDraft, void, undefined> | 'changed' | null> {
  if (viewer.kind !== 'session') return null;
  const ids = selection === 'all' ? undefined : [...new Set(selection)];
  if (ids && !versions && !(await ownsAll(deps.notes, viewer.userId, ids))) return null;
  if (ids && versions) {
    // ZIP の応答後には選び直しを求められない
    const selected = await findOwnSelection(deps, viewer.userId, ids, versions);
    if (selected === null || selected === 'changed') return selected;
  }
  await recordExport(deps, viewer, 'own');
  return ownNotes(deps.notes, viewer.userId, ids, versions);
}

class MissingDraft extends Error {}

async function* ownNotes(
  notes: Pick<NoteRepository, 'listOwnDraftsAfter'>,
  ownerId: string,
  ids?: string[],
  versions?: ReadonlyMap<string, number>,
): AsyncGenerator<NoteDraft, void, undefined> {
  let after: string | null = null;
  let count = 0;
  for (;;) {
    const page: NoteDraft[] = await notes.listOwnDraftsAfter(ownerId, after, EXPORT_PAGE_SIZE, ids);
    // 照合を終えてから読み出すまでの追記も混ぜない。
    for (const draft of page) {
      if (versions && versions.get(draft.id) !== draft.version)
        throw new Error('選んだノートが更新された');
      yield draft;
    }
    count += page.length;
    const last = page.at(-1);
    if (last === undefined || page.length < EXPORT_PAGE_SIZE) break;
    after = last.id;
  }
  if (ids && count !== ids.length) throw new MissingDraft('選んだノートを書き出せなくなった');
}
