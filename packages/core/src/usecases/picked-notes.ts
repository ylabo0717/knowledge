import type { NoteSummary, Viewer } from '../domain/note.js';
import type { NoteRepository, User, UserRepository } from '../ports/index.js';

/** 「まず読んでほしいノート」の操作が使う接続口。ノートの見出しは、ノートのモジュールの公開している口で読む */
export interface PickedNoteDeps {
  users: UserRepository;
  notes: NoteRepository;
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
 * 自分の公開したノートでないものが混ざれば、何も変えずに null
 */
export async function pickNotes(
  deps: PickedNoteDeps,
  viewer: Viewer,
  noteIds: string[],
): Promise<NoteSummary[] | null> {
  const found = noteIds.length === 0 ? [] : await deps.notes.findSummaries(noteIds, viewer.userId);
  const own = inOrder(
    noteIds,
    found.filter((note) => note.published && note.owner.id === viewer.userId),
  );
  if (own.length !== noteIds.length) return null;
  const saved = await deps.users.updateProfile(viewer.userId, { pickedNoteIds: noteIds });
  return saved && inOrder(saved.pickedNoteIds, own);
}

/** ids の順に並べる。notes にない ID は飛ばす */
const inOrder = (ids: readonly string[], notes: readonly NoteSummary[]): NoteSummary[] =>
  ids.flatMap((id) => notes.find((note) => note.id === id) ?? []);
