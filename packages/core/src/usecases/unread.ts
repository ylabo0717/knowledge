import type { SessionViewer, Viewer } from '../domain/note.js';
import type {
  NoteRepository,
  NoteViewRepository,
  UnreadFilter,
  UserRepository,
} from '../ports/index.js';
import { type FollowDeps, listMuted } from './follows.js';

export interface UnreadDeps {
  notes: Pick<NoteRepository, 'listIds'>;
  views: Pick<NoteViewRepository, 'readNoteIds' | 'markAllRead' | 'undoReadAll'>;
  users: Pick<UserRepository, 'startedAt'>;
  follows: FollowDeps['follows'];
}

/** 未読の数を数える上限。これより多ければ、画面は「99+」と出す */
const UNREAD_COUNT_LIMIT = 100;

/** トップの「未読」と同じ絞り込みのうち、画面が選べるもの */
export interface UnreadScope {
  excludeAiGenerated: boolean;
}

/** viewer にとっての未読の決まり。使い始める前に公開したきりのノートは、初めて開いた日に未読が並びきらないよう含めない。あとから読めるようになったものは、古くても含める */
export async function unreadFilter(
  deps: Pick<UnreadDeps, 'views' | 'users'>,
  viewer: Viewer,
): Promise<UnreadFilter> {
  const [readNoteIds, startedAt] = await Promise.all([
    deps.views.readNoteIds(viewer.userId),
    deps.users.startedAt(viewer.userId),
  ]);
  return { readNoteIds, since: startedAt };
}

/** トップの「未読」に並ぶノートの ID。sharedUntil を付けると、その時刻のあとに公開したか読める人が増えたものを除く */
async function unreadIds(
  deps: UnreadDeps,
  viewer: SessionViewer,
  { excludeAiGenerated }: UnreadScope,
  range: { sharedUntil?: Date; limit?: number },
): Promise<string[]> {
  const [unread, muted] = await Promise.all([unreadFilter(deps, viewer), listMuted(deps, viewer)]);
  return deps.notes.listIds({
    readableBy: viewer.userId,
    publishedOnly: true,
    unread,
    muted,
    excludeAiGenerated,
    ...range,
  });
}

/** 未読の数（GET /me/unread-count）。UNREAD_COUNT_LIMIT で止める */
export async function countUnread(
  deps: UnreadDeps,
  viewer: SessionViewer,
  scope: UnreadScope,
): Promise<number> {
  return (await unreadIds(deps, viewer, scope, { limit: UNREAD_COUNT_LIMIT })).length;
}

/**
 * 未読をまとめて既読にし（PUT /me/read-batches/{batchId}）、この batchId で既読にした数を返す。
 * openedAt は画面が一覧を開いた日時で、そのあとに公開されたか読めるようになったノートは、一覧に出ていないので未読のまま残す。
 * 応答が届かずに同じ batchId で送り直しても、初めに既読にした分を含めて数える
 */
export async function markAllRead(
  deps: UnreadDeps,
  viewer: SessionViewer,
  { batchId, openedAt, ...scope }: UnreadScope & { batchId: string; openedAt: Date },
): Promise<number> {
  const noteIds = await unreadIds(deps, viewer, scope, { sharedUntil: openedAt });
  return deps.views.markAllRead(viewer.userId, noteIds, batchId);
}

/** batchId でまとめて既読にしたノートを未読に戻す（DELETE /me/read-batches/{batchId}）。そのあとに画面で読んだノートは既読のまま残す */
export async function undoReadAll(
  deps: Pick<UnreadDeps, 'views'>,
  viewer: SessionViewer,
  batchId: string,
): Promise<void> {
  await deps.views.undoReadAll(viewer.userId, batchId);
}
