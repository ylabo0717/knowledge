import type { LikeState } from '../domain/like.js';
import type { Viewer } from '../domain/note.js';
import type { Clock, LikeRepository, NoteRepository } from '../ports/index.js';
import { getNote } from './notes.js';

/** いいねの操作が使う接続口。ノートを読めるかは、ノートのモジュールの公開している口（NoteRepository）で確かめる */
export interface LikeDeps {
  likes: LikeRepository;
  notes: NoteRepository;
  clock: Clock;
}

export type SetLikeResult = { kind: 'ok'; likes: LikeState } | { kind: 'not_found' };

/**
 * いいねを付ける（liked が true）か取り消す（false）（PUT / DELETE /notes/{id}/like）。何度送っても同じ結果になる。
 * 自分のノートにも付けられる。読めないノート（getNote が null）は not_found
 */
export async function setLike(
  deps: LikeDeps,
  viewer: Viewer,
  id: string,
  liked: boolean,
): Promise<SetLikeResult> {
  const note = await getNote(deps, viewer, id);
  if (note === null) return { kind: 'not_found' };
  if (liked) {
    await deps.likes.add({ noteId: note.id, userId: viewer.userId, at: deps.clock.now() });
  } else {
    await deps.likes.remove(note.id, viewer.userId);
  }
  return { kind: 'ok', likes: await deps.likes.count(note.id, viewer.userId) };
}
