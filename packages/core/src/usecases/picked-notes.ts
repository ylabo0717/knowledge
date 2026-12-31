import type { NoteSummary, Viewer } from '../domain/note.js';
import type { NoteRepository, User, UserRepository } from '../ports/index.js';

/** 「まず読んでほしいノート」の操作が使う接続口。ノートの見出しは、ノートのモジュールの公開している口で読む */
export interface PickedNoteDeps {
  users: Pick<UserRepository, 'findById' | 'updateProfile'>;
  notes: Pick<NoteRepository, 'findSummaries'>;
}

/**
 * user が選んだ「まず読んでほしいノート」（GET /users/{handle} の pickedNotes）。選んだ順に、いまの見出しで返す。
 * viewer の一覧（listNotes）に並ばないノート（非公開にされた他人のノート、ゴミ箱のノート）は除く。無効になった人は空
 */
export async function listPickedNotes(
  deps: Pick<PickedNoteDeps, 'notes'>,
  viewer: Viewer,
  user: Pick<User, 'disabled' | 'pickedNoteIds'>,
): Promise<NoteSummary[]> {
  if (user.disabled || user.pickedNoteIds.length === 0) return [];
  return inOrder(
    user.pickedNoteIds,
    await deps.notes.findSummaries(user.pickedNoteIds, viewer.userId),
  );
}

/**
 * 自分の「まず読んでほしいノート」を noteIds に選び直し（PUT /me/picked-notes）、選んだノートを返す。
 * 確認した並び base から変わっていても、末尾に1件加えるだけなら max 件まで別画面の追加と合わせる。
 * 両立しないか再試行が尽きれば何も変えずに conflict、自分の公開したノートでないものが混ざれば null
 */
export async function pickNotes(
  deps: PickedNoteDeps,
  viewer: Viewer,
  noteIds: string[],
  base: string[],
  max: number,
): Promise<NoteSummary[] | null | 'conflict'> {
  // 同時に追加した人が先に保存したら、上限まで追加を合わせ直す。
  for (let attempt = 0; attempt < max; attempt++) {
    const user = await deps.users.findById(viewer.userId);
    if (!user) return null;
    const ids = [...new Set([...noteIds, ...user.pickedNoteIds])];
    const found = ids.length === 0 ? [] : await deps.notes.findSummaries(ids, viewer.userId);
    const own = found.filter((note) => note.published && note.owner.id === viewer.userId);
    if (inOrder(noteIds, own).length !== noteIds.length) return null;
    const current = inOrder(user.pickedNoteIds, found).map((note) => note.id);
    const next = combinePicks(base, current, noteIds, max);
    if (next === null) return 'conflict';
    const picked = inOrder(next, own);
    if (picked.length !== next.length) return 'conflict';
    const saved = await deps.users.updateProfile(viewer.userId, {
      pickedNoteIds: next,
      basePickedNoteIds: user.pickedNoteIds,
    });
    if (saved) return picked;
  }
  return 'conflict';
}

function combinePicks(
  base: string[],
  current: string[],
  requested: string[],
  max: number,
): string[] | null {
  const startsWithBase = (ids: string[]) => base.every((id, i) => ids[i] === id);
  if (current.length === base.length && startsWithBase(current)) return requested;
  if (current.length === requested.length && current.every((id, i) => requested[i] === id))
    return current;
  if (
    !startsWithBase(current) ||
    !startsWithBase(requested) ||
    requested.length !== base.length + 1
  )
    return null;
  const added = requested.slice(base.length);
  if (added.some((id) => current.includes(id))) return current;
  return current.length < max ? [...current, ...added] : null;
}

/** ids の順に並べる。notes にない ID は飛ばす */
const inOrder = (ids: readonly string[], notes: readonly NoteSummary[]): NoteSummary[] =>
  ids.flatMap((id) => notes.find((note) => note.id === id) ?? []);
